# One-shot capture for BM "request page access" branch.
# Keeps ONE CDP session with Network.enable + Network.getResponseBody for the whole flow.
param(
  [string]$TargetFilter = 'settings/pages',
  [string]$PageUrl      = 'https://www.facebook.com/profile.php?id=61551727109821',
  [string]$OutFile      = 'D:\项目\meta资产管理\cap2-out.json',
  [int]$SettleMs        = 9000
)
$ErrorActionPreference = 'Stop'

function Get-Targets {
  (Invoke-RestMethod -Uri 'http://127.0.0.1:9222/json' -TimeoutSec 10) |
    Where-Object { $_.type -eq 'page' -and $_.url -like "*$TargetFilter*" }
}
function New-Cdp($wsUrl) {
  $ws = [System.Net.WebSockets.ClientWebSocket]::new()
  [void]$ws.ConnectAsync([Uri]$wsUrl, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
  return $ws
}
function Send-Cdp($ws, $obj) {
  $json  = $obj | ConvertTo-Json -Depth 30 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $seg   = [System.ArraySegment[byte]]::new($bytes)
  [void]$ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true,
    [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
}
function Receive-Cdp($ws) {
  # Blocking receive. Cancellation aborts ClientWebSocket, so never time out here;
  # every step's JS is bounded and always answers.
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

$targets = Get-Targets
if (-not $targets) { throw "no page target matching '$TargetFilter'" }
$target = $targets | Select-Object -First 1
$ws = New-Cdp $target.webSocketDebuggerUrl
$script:nextId = 0
$script:posts  = @{}     # requestId -> record

function NextId { $script:nextId++; return $script:nextId }

# Fold one CDP message into $script:posts when it is a graphql POST or its completion.
function Fold-Event($m) {
  if ($m.method -eq 'Network.requestWillBeSent') {
    $u = $m.params.request.url
    if ($u -like '*/api/graphql*' -and $m.params.request.method -eq 'POST') {
      $script:posts[$m.params.requestId] = [ordered]@{
        requestId = $m.params.requestId
        url       = $u
        postData  = $m.params.request.postData
        finished  = $false
        body      = $null
      }
    }
  }
  elseif ($m.method -eq 'Network.loadingFinished') {
    $rid = $m.params.requestId
    if ($script:posts.ContainsKey($rid)) { $script:posts[$rid].finished = $true }
  }
}

# Send a command and keep draining until its response arrives. Returns the response object.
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

function Invoke-Step($ws, $name, $js) {
  $id = NextId
  Send-Cdp $ws @{ id = $id; method = 'Runtime.evaluate'; params = @{ expression = $js; returnByValue = $true; awaitPromise = $true } }
  $result = $null
  while ($true) {
    $raw = Receive-Cdp $ws
    if (-not $raw) { break }
    try { $m = $raw | ConvertFrom-Json } catch { continue }
    if ($m.id -eq $id) { $result = $m; break }
    Fold-Event $m
  }
  $val = $null
  if ($result -and $result.result -and $result.result.result) { $val = $result.result.result.value }
  return [pscustomobject]@{ step = $name; value = $val }
}

$steps = [ordered]@{}
$steps['1_open'] = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  [].slice.call(document.querySelectorAll('[role=dialog]')).forEach(function(d){
    var c=[].slice.call(d.querySelectorAll('[role=button],button,a')).filter(function(b){return vis(b)&&txt(b).indexOf('__CLOSE__')===0;})[0];
    if(c){c.click();log.push('closed');}
  });
  await sleep(1500);
  var adds=[].slice.call(document.querySelectorAll('[role=button],button,a')).filter(function(b){return vis(b)&&txt(b)==='__ADD__';});
  if(adds.length){adds[adds.length-1].click();log.push('menu_opened');}
  await sleep(2200);
  var items=[].slice.call(document.querySelectorAll('[role=menu] [role=menuitem]')).filter(function(e){return vis(e)&&txt(e).indexOf('__REQ__')===0;});
  if(items.length){items[0].click();log.push('request_item_clicked');}
  await sleep(2600);
  log.push('dialogs='+document.querySelectorAll('[role=dialog]').length);
  return JSON.stringify({log:log});
})()
'@

$steps['2_type_select'] = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  if(!dlg) return JSON.stringify({log:['no-dialog']});
  var inp=[].slice.call(dlg.querySelectorAll('input')).filter(vis)[0];
  if(!inp) return JSON.stringify({log:['no-input']});
  inp.focus();
  var setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  setter.call(inp,'__PAGEURL__');
  inp.dispatchEvent(new Event('input',{bubbles:true}));
  inp.dispatchEvent(new Event('change',{bubbles:true}));
  log.push('typed');
  await sleep(3500);
  var opts=[].slice.call(document.querySelectorAll('[role=option]')).filter(vis);
  log.push('options='+opts.length+(opts.length?(' first='+txt(opts[0]).slice(0,40)):''));
  if(opts.length){opts[0].click();log.push('option_clicked');}
  await sleep(2500);
  return JSON.stringify({log:log});
})()
'@

$steps['3_next'] = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  var nx=[].slice.call(dlg.querySelectorAll('[role=button],button')).filter(function(b){return vis(b)&&txt(b)==='__NEXT__';})[0];
  log.push('next='+!!nx);
  if(nx){nx.click();log.push('next_clicked');}
  await sleep(4000);
  var d2=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg2=d2[d2.length-1];
  log.push('switches='+dlg2.querySelectorAll('[role=switch]').length);
  return JSON.stringify({log:log,text:txt(dlg2).slice(0,300)});
})()
'@

$steps['4_perms'] = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  function clickSwitch(label){
    var s=[].slice.call(document.querySelectorAll('[role=switch]')).filter(function(x){
      return vis(x) && (x.getAttribute('aria-label')||'')===label;
    })[0];
    if(!s){log.push('missing:'+label);return;}
    if(s.getAttribute('aria-checked')==='true'||s.checked===true){log.push('already:'+label);return;}
    s.click();
    return sleep(600).then(function(){
      if(s.getAttribute('aria-checked')==='true'||s.checked===true){log.push('on:'+label);return; }
      if(s.parentElement) s.parentElement.click();
      return sleep(600).then(function(){
        log.push(((s.getAttribute('aria-checked')==='true'||s.checked===true)?'on2:':'fail:')+label);
      });
    });
  }
  await clickSwitch('__ADS__');
  await clickSwitch('__INS__');
  await sleep(800);
  var states=[].slice.call(document.querySelectorAll('[role=switch]')).filter(vis).map(function(x){
    return {l:(x.getAttribute('aria-label')||'').slice(0,20), on:(x.getAttribute('aria-checked')||String(x.checked))};
  });
  return JSON.stringify({log:log,states:states});
})()
'@

$steps['5_confirm'] = @'
(async function(){
  var log=[];
  function vis(e){return e&&e.offsetParent!==null;}
  function txt(e){return ((e&&e.innerText)||'').replace(/\s+/g,' ').trim();}
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  var d=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg=d[d.length-1];
  var ok=[].slice.call(dlg.querySelectorAll('[role=button],button')).filter(function(b){return vis(b)&&txt(b)==='__OK__';})[0];
  log.push('confirm_btn='+!!ok+(ok?(' disabled='+(ok.getAttribute('aria-disabled')||'?')):''));
  if(ok){ok.click();log.push('confirm_clicked');}
  await sleep(8000);
  var ds=[].slice.call(document.querySelectorAll('[role=dialog]'));
  var tail=ds.length?txt(ds[ds.length-1]).slice(0,500):'';
  var all=(document.body.innerText||'').replace(/\s+/g,' ');
  var twofa=/Two Step Verification|__TWOSTEP__/.test(all) || /__EMAILHINT__/.test(all);
  log.push('dialogs_after='+ds.length);
  log.push('2fa='+twofa);
  return JSON.stringify({log:log,dialogTail:tail,url:location.href,twofa:twofa});
})()
'@

$steps['6_settle'] = @'
(async function(){
  function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
  await sleep(__SETTLE__);
  return JSON.stringify({settled:true});
})()
'@

# token table (unicode escapes keep this file pure ASCII)
$tok = @{
  '__CLOSE__'   = '\u5173\u95ed'
  '__ADD__'     = '\u6dfb\u52a0'
  '__REQ__'     = '\u7533\u8bf7'
  '__NEXT__'    = '\u4e0b\u4e00\u9875'
  '__ADS__'     = '\u5e7f\u544a'
  '__INS__'     = '\u6210\u6548\u5206\u6790'
  '__OK__'      = '\u786e\u8ba4'
  '__TWOSTEP__' = '\u4e24\u6b65\u9a8c\u8bc1'
  '__EMAILHINT__' = '\u8bf7\u68c0\u67e5\u4f60\u7684\u90ae\u7bb1'
}
$report = @()

try {
  [void](Call-Cdp $ws 'Runtime.enable' @{})
  [void](Call-Cdp $ws 'Network.enable' @{ maxTotalBufferSize = 104857600; maxResourceBufferSize = 104857600; maxPostDataSize = 262144 })

  foreach ($k in $steps.Keys) {
    $js = $steps[$k]
    foreach ($t in $tok.Keys) { $js = $js.Replace($t, $tok[$t]) }
    $js = $js.Replace('__PAGEURL__', $PageUrl)
    $js = $js.Replace('__SETTLE__', "$SettleMs")
    $r = Invoke-Step $ws $k $js
    $report += [pscustomobject]@{ step = $k; value = $r.value }
    Start-Sleep -Milliseconds 400
  }

  # settle: the last step holds the session open so late writes land

  # harvest bodies
  $list = @()
  foreach ($rid in @($script:posts.Keys)) {
    $p = $script:posts[$rid]
    $body = $null
    try {
      $b = Call-Cdp $ws 'Network.getResponseBody' @{ requestId = $rid }
      if ($b -and $b.result) { $body = $b.result.body; if ($b.result.base64Encoded) { $body = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($body)) } }
    } catch { $body = $null }
    $fn = ''; $doc = ''
    if ($p.postData) {
      if ($p.postData -match 'fb_api_req_friendly_name=([A-Za-z0-9_]+)') { $fn = $Matches[1] }
      if ($p.postData -match 'doc_id=([0-9]+)') { $doc = $Matches[1] }
    }
    $list += [pscustomobject]@{
      friendly = $fn; doc_id = $doc; url = $p.url
      finished = $p.finished; postData = $p.postData; body = $body
    }
  }
  $out = [pscustomobject]@{ target = $target.url; count = @($list).Count; steps = $report; calls = $list }
  $json = $out | ConvertTo-Json -Depth 8
  [System.IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  "captured_calls=$(@($list).Count) -> $OutFile"
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
