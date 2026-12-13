# Read-only capture #1b: same typeahead flow, but record EVERY XHR/fetch hop so the
# profile_id -> page_internal_id resolution chain is visible end to end.
param(
  [string]$TargetFilter = '#cap3',
  [string]$PageUrl = 'https://www.facebook.com/profile.php?id=61551727109821',
  [int]$SettleMs = 4000
)
$ErrorActionPreference = 'Stop'

function Receive-Cdp($ws) {
  $buf = New-Object byte[] 262144
  $ms  = New-Object System.IO.MemoryStream
  do {
    $seg = [System.ArraySegment[byte]]::new($buf)
    $r = $ws.ReceiveAsync($seg, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
    if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { return $null }
    $ms.Write($buf, 0, $r.Count)
  } while (-not $r.EndOfMessage)
  return [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
}
function Send-Cdp($ws, $obj) {
  $json  = $obj | ConvertTo-Json -Depth 30 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $seg   = [System.ArraySegment[byte]]::new($bytes)
  [void]$ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true,
    [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
}

$targets = (Invoke-RestMethod -Uri 'http://127.0.0.1:9222/json' -TimeoutSec 10) |
  Where-Object { $_.type -eq 'page' -and $_.url -like "*$TargetFilter*" }
if (-not $targets) { throw "no target" }
$target = $targets | Select-Object -First 1
$ws = [System.Net.WebSockets.ClientWebSocket]::new()
[void]$ws.ConnectAsync([Uri]$target.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()

$script:nextId = 0
$script:reqs = @{}
$script:order = New-Object System.Collections.ArrayList
function NextId { $script:nextId++; return $script:nextId }
function Fold-Event($m) {
  if ($m.method -eq 'Network.requestWillBeSent') {
    $t = $m.params.type
    if ($t -eq 'XHR' -or $t -eq 'Fetch') {
      $rid = $m.params.requestId
      if (-not $script:reqs.ContainsKey($rid)) {
        $r = [ordered]@{ idx = $script:order.Count; rid = $rid; method = $m.params.request.method; url = $m.params.request.url; postData = $m.params.request.postData; done = $false }
        $script:reqs[$rid] = $r
        [void]$script:order.Add($rid)
      }
    }
  } elseif ($m.method -eq 'Network.loadingFinished') {
    $rid = $m.params.requestId
    if ($script:reqs.ContainsKey($rid)) { $script:reqs[$rid].done = $true }
  }
}
function Call-Cdp($ws, $method, $params) {
  $id = NextId
  Send-Cdp $ws @{ id = $id; method = $method; params = $params }
  while ($true) {
    $raw = Receive-Cdp $ws
    if (-not $raw) { return $null }
    try { $m = $raw | ConvertFrom-Json } catch { continue }
    if ($m.id -eq $id) { return $m }
    Fold-Event $m
  }
}
function Run-Step($ws, $js) {
  $id = NextId
  Send-Cdp $ws @{ id = $id; method = 'Runtime.evaluate'; params = @{ expression = $js; returnByValue = $true; awaitPromise = $true } }
  while ($true) {
    $raw = Receive-Cdp $ws
    if (-not $raw) { return $null }
    try { $m = $raw | ConvertFrom-Json } catch { continue }
    if ($m.id -eq $id) {
      if ($m.result -and $m.result.result) { return $m.result.result.value }
      return ($m.result | ConvertTo-Json -Depth 6 -Compress)
    }
    Fold-Event $m
  }
}

$jsReset = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  [].slice.call(document.querySelectorAll('[role=dialog]')).forEach(function(d){
    var c=[].slice.call(d.querySelectorAll('[role=button],button,a')).filter(function(b){
      return vis(b)&&((b.getAttribute('aria-label')||'')==='__CLOSE__'||txt(b).indexOf('__CLOSE__')===0);
    })[0];
    if(c){c.click();log.push('closed');}
  });
  await sleep(1500);
  var adds=[].slice.call(document.querySelectorAll('[role=button],button,a')).filter(function(b){return vis(b)&&txt(b)==='__ADD__';});
  if(adds.length){adds[adds.length-1].click();log.push('menu_opened');}
  await sleep(2200);
  var items=[].slice.call(document.querySelectorAll('[role=menu] [role=menuitem]')).filter(function(e){return vis(e)&&txt(e).indexOf('__REQ__')===0;});
  if(items.length){items[0].click();log.push('request_item_clicked');}
  await sleep(2600);
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  if(!dlg){log.push('no-dialog');return JSON.stringify({log:log});}
  var inp=[].slice.call(dlg.querySelectorAll('input')).filter(vis)[0];
  if(!inp){log.push('no-input');return JSON.stringify({log:log});}
  inp.focus(); inp.click();
  log.push('focused');
  return JSON.stringify({log:log});
})()
'@

$jsAfterType = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  await sleep(1500);
  var opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis);
  if(!opts.length){ await sleep(2500); opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis); }
  log.push('options='+opts.length);
  if(opts.length){opts[0].click();log.push('option_clicked');}
  await sleep(3000);
  return JSON.stringify({log:log});
})()
'@

$tok = @{ '__ADD__'='\u6dfb\u52a0'; '__REQ__'='\u7533\u8bf7'; '__CLOSE__'='\u5173\u95ed' }

try {
  [void](Call-Cdp $ws 'Runtime.enable' @{})
  [void](Call-Cdp $ws 'Page.bringToFront' @{})
  [void](Call-Cdp $ws 'Network.enable' @{ maxTotalBufferSize = 104857600; maxResourceBufferSize = 104857600; maxPostDataSize = 262144 })

  $js = $jsReset; foreach ($t in $tok.Keys) { $js = $js.Replace($t, $tok[$t]) }
  "reset: " + (Run-Step $ws $js)
  [void](Call-Cdp $ws 'Input.insertText' @{ text = $PageUrl })
  $js = $jsAfterType; foreach ($t in $tok.Keys) { $js = $js.Replace($t, $tok[$t]) }
  "afterType: " + (Run-Step $ws $js)
  [void](Run-Step $ws ("(async function(){await new Promise(function(r){setTimeout(r," + $SettleMs + ")});return JSON.stringify({ok:1});})()"))

  $out = @()
  foreach ($rid in $script:order) {
    $p = $script:reqs[$rid]
    $u = $p.url
    if ($u -like '*scontent*' -or $u -like '*.png*' -or $u -like '*.jpg*') { continue }
    $body = $null
    try {
      $b = Call-Cdp $ws 'Network.getResponseBody' @{ requestId = $rid }
      if ($b -and $b.result) { $body = $b.result.body }
    } catch { }
    if ($body -and $body.Length -gt 1200) { $body = $body.Substring(0, 1200) + '...' }
    $pd = $p.postData
    if ($pd -and $pd.Length -gt 1500) { $pd = $pd.Substring(0, 1500) + '...' }
    $out += [pscustomobject]@{ i = $p.idx; m = $p.method; url = $u; post = $pd; body = $body }
  }
  "== REQUESTS: $($out.Count) =="
  $out | ConvertTo-Json -Depth 6
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
