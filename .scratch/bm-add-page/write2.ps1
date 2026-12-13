# Branch-2 write attempt on an explicit target: pick perms, click confirm, capture everything.
# Prints only to stdout. Stops as soon as a 2FA challenge shows up.
param(
  [Parameter(Mandatory=$true)][string]$TargetId,
  [int]$SettleMs = 8000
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
    $t = $m.params.type
    if (($u -like '*/api/graphql*' -or $u -like '*typeahead*' -or $u -like '*ajax/bnzai*') -and $m.params.request.method -eq 'POST') {
      $rid = $m.params.requestId
      if (-not $script:reqs.ContainsKey($rid)) {
        $script:reqs[$rid] = [ordered]@{ idx = $script:order.Count; url = $u; postData = $m.params.request.postData; done = $false }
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

$jsNext = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  var nx=[].slice.call(dlg.querySelectorAll('[role=button],button')).filter(function(b){return vis(b)&&txt(b)==='__NEXT__';})[0];
  log.push('next='+!!nx);
  if(nx){nx.click();log.push('clicked');}
  await sleep(3800);
  var d2=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg2=d2[d2.length-1];
  var sw=[].slice.call(dlg2.querySelectorAll('[role=switch]')).filter(vis).map(function(s){
    return {l:(s.getAttribute('aria-label')||'').slice(0,16), on:s.getAttribute('aria-checked')};
  });
  return JSON.stringify({log:log,switches:sw});
})()
'@

$jsPerms = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  function isOn(s){ return s.getAttribute('aria-checked')==='true' || s.checked===true; }
  function pick(label){
    return [].slice.call(document.querySelectorAll('[role=switch]')).filter(function(s){
      return vis(s) && (s.getAttribute('aria-label')||'')===label;
    })[0];
  }
  async function on(label){
    var s=pick(label);
    if(!s){ log.push('missing:'+label); return; }
    if(isOn(s)){ log.push('already:'+label); return; }
    s.click();
    await sleep(700);
    if(isOn(s)){ log.push('on:'+label); return; }
    var p=s.closest('label') || s.parentElement;
    if(p){ p.click(); await sleep(700); }
    log.push((isOn(s)?'on2:':'fail:')+label);
  }
  await on('__ADS__');
  await on('__INS__');
  await sleep(600);
  var st=[].slice.call(document.querySelectorAll('[role=switch]')).filter(vis).map(function(s){
    return (s.getAttribute('aria-label')||'').slice(0,12)+'='+s.getAttribute('aria-checked');
  });
  return JSON.stringify({log:log,states:st});
})()
'@

$jsConfirm = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  var ok=[].slice.call(dlg.querySelectorAll('[role=button],button')).filter(function(b){return vis(b)&&txt(b)==='__OK__';})[0];
  log.push('confirm='+!!ok+' disabled='+(ok?ok.getAttribute('aria-disabled'):''));
  if(ok){ok.click();log.push('clicked');}
  await sleep(5000);
  var ds=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var twofa=false, tail='';
  ds.forEach(function(x){
    var t=txt(x);
    if(/Two Step Verification/.test(t)||t.indexOf('__EMAILHINT__')>=0){ twofa=true; tail=t.slice(0,300); }
  });
  var last=ds[ds.length-1];
  return JSON.stringify({log:log,twofa:twofa,twofaText:tail,dialogs:ds.length,lastText:last?txt(last).slice(0,260):''});
})()
'@

$jsSettle = @'
(async function(){ await new Promise(function(r){setTimeout(r,__SETTLE__);}); return JSON.stringify({ok:1}); })()
'@

$tok = @{
  '__NEXT__'      = '\u4e0b\u4e00\u9875'
  '__ADS__'       = '\u5e7f\u544a'
  '__INS__'       = '\u6210\u6548\u5206\u6790'
  '__OK__'        = '\u786e\u8ba4'
  '__EMAILHINT__' = '\u8bf7\u68c0\u67e5\u4f60\u7684\u90ae\u7bb1'
}
function Prep($js) { $o=$js; foreach($t in $tok.Keys){ $o=$o.Replace($t,$tok[$t]) }; return $o }

try {
  [void](Call-Cdp $ws 'Runtime.enable' @{})
  [void](Call-Cdp $ws 'Page.bringToFront' @{})
  [void](Call-Cdp $ws 'Network.enable' @{ maxTotalBufferSize = 104857600; maxResourceBufferSize = 104857600; maxPostDataSize = 262144 })

  "STEP next : " + (Run-Step $ws (Prep $jsNext))
  "STEP perms: " + (Run-Step $ws (Prep $jsPerms))
  "STEP conf : " + (Run-Step $ws (Prep $jsConfirm))
  [void](Run-Step $ws ("(async function(){await new Promise(function(r){setTimeout(r," + $SettleMs + ")});return JSON.stringify({ok:1});})()"))

  $out = @()
  foreach ($rid in $script:order) {
    $p = $script:reqs[$rid]
    $u = $p.url
    if ($u -like '*ajax/bnzai*') { continue }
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
      if (-not $fn) { if ($post -match '(?:^|&)value=([^&]*)') { $vars = 'value=' + [System.Uri]::UnescapeDataString($Matches[1]) } }
    }
    if ($body -and $body.Length -gt 1400) { $body = $body.Substring(0, 1400) + '...' }
    if ($vars -and $vars.Length -gt 900) { $vars = $vars.Substring(0, 900) + '...' }
    $out += [pscustomobject]@{ i = $p.idx; url = $u; friendly = $fn; doc_id = $doc; variables = $vars; body = $body }
  }
  "== CALLS: $($out.Count) =="
  $out | ConvertTo-Json -Depth 6
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
