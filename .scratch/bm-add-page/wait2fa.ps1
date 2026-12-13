# Waits for the operator to finish the 2FA challenge, then captures the resumed write.
# Runs as a background job; prints the harvested calls when the challenge clears.
param(
  [Parameter(Mandatory=$true)][string]$TargetId,
  [int]$WindowSec = 600,
  [int]$SettleMs = 9000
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
$all = Invoke-RestMethod -Uri 'http://127.0.0.1:9222/json' -TimeoutSec 10
$target = $all | Where-Object { $_.id -eq $TargetId } | Select-Object -First 1
if (-not $target) { throw "target $TargetId not found" }
$ws = [System.Net.WebSockets.ClientWebSocket]::new()
[void]$ws.ConnectAsync([Uri]$target.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()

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
    if ($m.id -eq $id) {
      if ($m.result -and $m.result.result) { return $m.result.result.value }
      return ($m.result | ConvertTo-Json -Depth 6 -Compress)
    }
    Fold-Event $m
  }
}

$jsWait = @'
(async function(){
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function twofaOpen(){
    var ds=[].slice.call(document.querySelectorAll('[role=dialog]'));
    for(var i=0;i<ds.length;i++){ if(/Two Step Verification/.test(txt(ds[i]))) return true; }
    return false;
  }
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var started=Date.now(), cleared=false;
  while(Date.now()-started < __WINDOW__*1000){
    if(!twofaOpen()){ cleared=true; break; }
    await sleep(400);
  }
  await sleep(2000);
  var ds=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var body=(document.body.innerText||'').replace(/\s+/g,' ');
  return JSON.stringify({
    cleared: cleared,
    elapsedSec: Math.round((Date.now()-started)/1000),
    dialogs: ds.length,
    tail: ds.length ? txt(ds[ds.length-1]).slice(0,300) : body.slice(-300)
  });
})()
'@

try {
  [void](Call-Cdp $ws 'Runtime.enable' @{})
  [void](Call-Cdp $ws 'Page.bringToFront' @{})
  [void](Call-Cdp $ws 'Network.enable' @{ maxTotalBufferSize = 104857600; maxResourceBufferSize = 104857600; maxPostDataSize = 262144 })
  "WAIT: " + (Run-Step $ws ($jsWait.Replace('__WINDOW__', "$WindowSec")))
  [void](Run-Step $ws ("(async function(){await new Promise(function(r){setTimeout(r," + $SettleMs + ")});return JSON.stringify({ok:1});})()"))

  $out = @()
  foreach ($rid in $script:order) {
    $p = $script:reqs[$rid]
    $post = $p.postData
    $fn = ''; $doc = ''; $vars = ''
    if ($post) {
      if ($post -match 'fb_api_req_friendly_name=([A-Za-z0-9_]+)') { $fn = $Matches[1] }
      if ($post -match 'doc_id=([0-9]+)') { $doc = $Matches[1] }
      if ($post -match '(?:^|&)variables=([^&]+)') { $vars = [System.Uri]::UnescapeDataString($Matches[1]) }
    }
    $body = $null
    try { $b = Call-Cdp $ws 'Network.getResponseBody' @{ requestId = $rid }; if ($b -and $b.result) { $body = $b.result.body } } catch { }
    if ($body -and $body.Length -gt 2200) { $body = $body.Substring(0, 2200) + '...' }
    if ($vars -and $vars.Length -gt 700) { $vars = $vars.Substring(0, 700) + '...' }
    $out += [pscustomobject]@{ i = $p.idx; friendly = $fn; doc_id = $doc; variables = $vars; body = $body }
  }
  "== CALLS: $($out.Count) =="
  $out | ConvertTo-Json -Depth 6
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
