# Read-only: capture the full permission-task catalogue for PAGE asset type.
param(
  [string]$TargetFilter = '#cap6',
  [string]$PageUrl = 'https://www.facebook.com/profile.php?id=61551727109821',
  [int]$SettleMs = 3000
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
$ws = [System.Net.WebSockets.ClientWebSocket]::new()
[void]$ws.ConnectAsync([Uri](($targets | Select-Object -First 1).webSocketDebuggerUrl), [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()

$script:nextId = 0
$script:reqs = @{}
$script:order = New-Object System.Collections.ArrayList
function NextId { $script:nextId++; return $script:nextId }
function Fold-Event($m) {
  if ($m.method -eq 'Network.requestWillBeSent') {
    $u = $m.params.request.url
    if ($u -like '*/api/graphql*' -and $m.params.request.method -eq 'POST') {
      $rid = $m.params.requestId
      if (-not $script:reqs.ContainsKey($rid)) {
        $script:reqs[$rid] = [ordered]@{ idx = $script:order.Count; url = $u; postData = $m.params.request.postData }
        [void]$script:order.Add($rid)
      }
    }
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
    if ($m.id -eq $id) { if ($m.result -and $m.result.result) { return $m.result.result.value }; return 'err' }
    Fold-Event $m
  }
}

$jsOpen = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var adds=[].slice.call(document.querySelectorAll('[role=button],button,a')).filter(function(b){return vis(b)&&txt(b)==='__ADD__';});
  if(adds.length){adds[adds.length-1].click();log.push('menu');}
  await sleep(2200);
  var items=[].slice.call(document.querySelectorAll('[role=menu] [role=menuitem]')).filter(function(e){return vis(e)&&txt(e).indexOf('__REQ__')===0;});
  if(items.length){items[0].click();log.push('item');}
  await sleep(2600);
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  if(!dlg){log.push('no-dialog');return JSON.stringify({log:log});}
  var inp=[].slice.call(dlg.querySelectorAll('input')).filter(vis)[0];
  if(!inp){log.push('no-input');return JSON.stringify({log:log});}
  inp.focus(); inp.click(); log.push('focused');
  return JSON.stringify({log:log});
})()
'@

$jsFinish = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  await sleep(1600);
  var opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis);
  if(!opts.length){ await sleep(2500); opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis); }
  log.push('opts='+opts.length);
  if(opts.length){opts[0].click();log.push('picked');}
  await sleep(2200);
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  var nx=[].slice.call(dlg.querySelectorAll('[role=button],button')).filter(function(b){return vis(b)&&txt(b)==='__NEXT__';})[0];
  if(nx){nx.click();log.push('next');}
  await sleep(4000);
  return JSON.stringify({log:log});
})()
'@

$tok = @{ '__ADD__'='\u6dfb\u52a0'; '__REQ__'='\u7533\u8bf7'; '__NEXT__'='\u4e0b\u4e00\u9875' }
function Prep($js){ $o=$js; foreach($t in $tok.Keys){ $o=$o.Replace($t,$tok[$t]) }; return $o }

try {
  [void](Call-Cdp $ws 'Runtime.enable' @{})
  [void](Call-Cdp $ws 'Page.bringToFront' @{})
  [void](Call-Cdp $ws 'Network.enable' @{ maxTotalBufferSize = 104857600; maxResourceBufferSize = 104857600; maxPostDataSize = 262144 })
  "open  : " + (Run-Step $ws (Prep $jsOpen))
  [void](Call-Cdp $ws 'Input.insertText' @{ text = $PageUrl })
  "finish: " + (Run-Step $ws (Prep $jsFinish))
  [void](Run-Step $ws ("(async function(){await new Promise(function(r){setTimeout(r," + $SettleMs + ")});return JSON.stringify({ok:1});})()"))

  foreach ($rid in $script:order) {
    $p = $script:reqs[$rid]
    $post = $p.postData
    if (-not $post) { continue }
    $fn = ''
    if ($post -match 'fb_api_req_friendly_name=([A-Za-z0-9_]+)') { $fn = $Matches[1] }
    if ($fn -ne 'BizKitSettingsRequestPageSelectRoleStepQuery') { continue }
    $doc = ''
    if ($post -match 'doc_id=([0-9]+)') { $doc = $Matches[1] }
    $vars = ''
    if ($post -match '(?:^|&)variables=([^&]+)') { $vars = [System.Uri]::UnescapeDataString($Matches[1]) }
    $body = $null
    try { $b = Call-Cdp $ws 'Network.getResponseBody' @{ requestId = $rid }; if ($b -and $b.result) { $body = $b.result.body } } catch { }
    "friendly: $fn"
    "doc_id  : $doc"
    "vars    : $vars"
    "body    : $body"
  }
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
