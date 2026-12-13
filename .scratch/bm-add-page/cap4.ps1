# Read-only capture #1: profile_id -> page_internal_id resolution while typing a page URL.
# Brings the tab to front and types with Input.insertText so React's typeahead actually fires.
# Never clicks the final confirm; prints to stdout only (no files on disk).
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
$script:posts = @{}
function NextId { $script:nextId++; return $script:nextId }
function Fold-Event($m) {
  if ($m.method -eq 'Network.requestWillBeSent') {
    $u = $m.params.request.url
    if ($u -like '*/api/graphql*' -and $m.params.request.method -eq 'POST') {
      $script:posts[$m.params.requestId] = [ordered]@{ url = $u; postData = $m.params.request.postData; done = $false }
    }
  } elseif ($m.method -eq 'Network.loadingFinished') {
    $rid = $m.params.requestId
    if ($script:posts.ContainsKey($rid)) { $script:posts[$rid].done = $true }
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
  inp.focus();
  inp.click();
  log.push('focused hasFocus='+document.hasFocus());
  return JSON.stringify({log:log});
})()
'@

$jsAfterType = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  await sleep(1200);
  var opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis);
  if(!opts.length){
    await sleep(2500);
    opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis);
  }
  log.push('options='+opts.length+(opts.length?(' first='+txt(opts[0]).slice(0,40)):''));
  if(opts.length){opts[0].click();log.push('option_clicked');}
  await sleep(3000);
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  var nx=[].slice.call(dlg.querySelectorAll('[role=button]')).filter(function(b){return txt(b)==='__NEXT__';}).length;
  log.push('next='+(nx>0));
  return JSON.stringify({log:log});
})()
'@

$jsSettle = @'
(async function(){ await new Promise(function(r){setTimeout(r,__SETTLE__);}); return JSON.stringify({ok:1}); })()
'@

$tok = @{
  '__ADD__'   = '\u6dfb\u52a0'
  '__REQ__'   = '\u7533\u8bf7'
  '__NEXT__'  = '\u4e0b\u4e00\u9875'
  '__CLOSE__' = '\u5173\u95ed'
}

try {
  [void](Call-Cdp $ws 'Runtime.enable' @{})
  [void](Call-Cdp $ws 'Page.bringToFront' @{})
  [void](Call-Cdp $ws 'Network.enable' @{ maxTotalBufferSize = 104857600; maxResourceBufferSize = 104857600; maxPostDataSize = 262144 })

  $stepsOut = @()
  $js = $jsReset
  foreach ($t in $tok.Keys) { $js = $js.Replace($t, $tok[$t]) }
  $stepsOut += 'reset: ' + (Run-Step $ws $js)

  $ins = Call-Cdp $ws 'Input.insertText' @{ text = $PageUrl }
  $stepsOut += 'insertText: ' + (($ins | ConvertTo-Json -Depth 5 -Compress))

  $js = $jsAfterType
  foreach ($t in $tok.Keys) { $js = $js.Replace($t, $tok[$t]) }
  $stepsOut += 'afterType: ' + (Run-Step $ws $js)

  $js = $jsSettle.Replace('__SETTLE__', "$SettleMs")
  $stepsOut += 'settle: ' + (Run-Step $ws $js)

  $rows = @()
  foreach ($rid in @($script:posts.Keys)) {
    $p = $script:posts[$rid]
    $body = $null
    try {
      $b = Call-Cdp $ws 'Network.getResponseBody' @{ requestId = $rid }
      if ($b -and $b.result) { $body = $b.result.body }
    } catch { }
    $post = $p.postData
    $fn = ''; $doc = ''; $vars = ''
    if ($post) {
      if ($post -match 'fb_api_req_friendly_name=([A-Za-z0-9_]+)') { $fn = $Matches[1] }
      if ($post -match 'doc_id=([0-9]+)') { $doc = $Matches[1] }
      if ($post -match '(?:^|&)variables=([^&]+)') { $vars = [System.Uri]::UnescapeDataString($Matches[1]) }
    }
    if ($body -and $body.Length -gt 1800) { $body = $body.Substring(0, 1800) + '...' }
    $rows += [pscustomobject]@{ friendly = $fn; doc_id = $doc; variables = $vars; body = $body }
  }

  "== STEPS =="
  $stepsOut | ForEach-Object { $_ }
  "== CALLS: $($rows.Count) =="
  $rows | ConvertTo-Json -Depth 6
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
