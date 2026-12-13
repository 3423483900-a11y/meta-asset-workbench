# Minimal CDP client for the running Chrome (no reload).
# Usage: powershell -File cdp.ps1 -Action eval -TargetFilter 'settings/pages' -Expression 'document.title'
param(
  [string]$Action = 'eval',
  [string]$TargetFilter = 'settings/pages',
  [string]$Expression = 'document.title',
  [string]$ExpressionFile = '',
  [string]$CodeFile = '',
  [string]$Code = '',
  [string]$OutFile = '',
  [int]$WaitMs = 8000,
  [int]$RecvMs = 15000
)

$ErrorActionPreference = 'Stop'

if ($ExpressionFile) { $Expression = Get-Content -Raw -Encoding UTF8 $ExpressionFile }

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

function Receive-Cdp($ws, $timeoutMs = 15000) {
  $buf = New-Object byte[] 65536
  $ms  = New-Object System.IO.MemoryStream
  $cts = New-Object System.Threading.CancellationTokenSource
  $cts.CancelAfter($timeoutMs)
  do {
    $seg = [System.ArraySegment[byte]]::new($buf)
    $r = $ws.ReceiveAsync($seg, $cts.Token).GetAwaiter().GetResult()
    if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { return $null }
    $ms.Write($buf, 0, $r.Count)
  } while (-not $r.EndOfMessage)
  return [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
}

function Invoke-Cdp($ws, [int]$id, [string]$method, $params) {
  Send-Cdp $ws @{ id = $id; method = $method; params = $params }
  while ($true) {
    $raw = Receive-Cdp $ws
    if (-not $raw) { throw "cdp closed while waiting for $method" }
    $msg = $raw | ConvertFrom-Json
    if ($msg.id -eq $id) {
      if ($msg.error) { throw ("cdp error on $method : " + ($msg.error | ConvertTo-Json -Compress)) }
      return $msg
    }
  }
}

$targets = Get-Targets
if (-not $targets) { throw "no page target matching '$TargetFilter'" }
$target = $targets | Select-Object -First 1
$ws = New-Cdp $target.webSocketDebuggerUrl
$nextId = 0
function NextId { $script:nextId++; return $script:nextId }

try {
  Invoke-Cdp $ws (NextId) 'Runtime.enable' @{} | Out-Null

  switch ($Action) {

    'eval' {
      $r = Invoke-Cdp $ws (NextId) 'Runtime.evaluate' @{
        expression   = $Expression
        returnByValue = $true
        awaitPromise  = $true
      }
      $r | ConvertTo-Json -Depth 20 -Compress
    }

    # Fill the 2FA code box and press 继续 without reloading the page.
    'submit-code' {
      if ($Code) {
        $code = $Code
      } else {
        $code = Get-Content -LiteralPath $CodeFile -Raw
      }
      $code = ($code -replace '\s', '')
      if ($code -notmatch '^\d{4,8}$') { throw "code must be 4-8 digits" }
      $js = @"
(function(){
  var code = '$code';
  var dlgs = [].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg = dlgs.filter(function(d){ return /Two Step Verification/.test(d.innerText || ''); })[0];
  var scope = dlg || document;
  var inputs = [].slice.call(scope.querySelectorAll('input')).filter(function(i){
    return i.offsetParent !== null && !i.disabled && ['text','tel','number','password'].indexOf(i.type) >= 0;
  });
  if (!inputs.length) return 'no-input';
  var el = inputs[inputs.length - 1];
  el.focus();
  var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, code);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  var sub = scope.querySelector('input[type=submit]');
  if (sub && !sub.disabled) { sub.click(); return 'typed-and-clicked'; }
  var btns = [].slice.call(scope.querySelectorAll('div[role=button], button')).filter(function(b){
    return b.offsetParent !== null && !b.disabled;
  });
  if (btns.length) { btns[btns.length - 1].click(); return 'typed-and-clicked2'; }
  return 'typed-only';
})()
"@
      $r = Invoke-Cdp $ws (NextId) 'Runtime.evaluate' @{ expression = $js; returnByValue = $true }
      $r.result.result.value
    }

    # Record every /api/graphql POST for a short window, then dump the bodies.
    'watch-graphql' {
      Invoke-Cdp $ws (NextId) 'Network.enable' @{} | Out-Null
      $posts = @{}
      $deadline = (Get-Date).AddMilliseconds($WaitMs)
      while ((Get-Date) -lt $deadline) {
        try {
          $raw = Receive-Cdp $ws 800
        } catch { break }
        if (-not $raw) { continue }
        $m = $raw | ConvertFrom-Json
        if ($m.method -eq 'Network.requestWillBeSent') {
          $u = $m.params.request.url
          if ($u -like '*business.facebook.com/api/graphql*' -and $m.params.request.method -eq 'POST') {
            $posts[$m.params.requestId] = @{
              url  = $u
              post = $m.params.request.postData
            }
          }
        }
        if ($m.method -eq 'Network.loadingFinished' -and $posts.ContainsKey($m.params.requestId)) {
          try {
            $b = Invoke-Cdp $ws (NextId) 'Network.getResponseBody' @{ requestId = $m.params.requestId }
            $posts[$m.params.requestId].body = $b.result.body
          } catch { $posts[$m.params.requestId].body = $null }
          $posts[$m.params.requestId].done = $true
        }
      }
      $out = $posts.Values | ForEach-Object {
        $fn  = ''
        $doc = ''
        if ($_.post) {
          if ($_.post -match 'fb_api_req_friendly_name=([A-Za-z0-9_]+)') { $fn = $Matches[1] }
          if ($_.post -match 'doc_id=([0-9]+)') { $doc = $Matches[1] }
        }
        [pscustomobject]@{ friendly = $fn; doc_id = $doc; url = $_.url; post = $_.post; body = $_.body }
      }
      $out | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $OutFile -Encoding UTF8
      "captured=" + (@($out).Count) + " -> $OutFile"
    }

    # Fill the code, press 继续, and record the graphql writes that follow.
    'code-and-watch' {
      $code = ($Code -replace '\s', '')
      if ($code -notmatch '^\d{4,8}$') { throw "code must be 4-8 digits" }
      $fillJs = @"
(function(){
  var code = '$code';
  var dlgs = [].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg = dlgs.filter(function(d){ return /Two Step Verification/.test(d.innerText || ''); })[0];
  if (!dlg) return 'no-dialog';
  var inputs = [].slice.call(dlg.querySelectorAll('input')).filter(function(i){
    return i.offsetParent !== null && !i.disabled && ['text','tel','number','password'].indexOf(i.type) >= 0;
  });
  if (!inputs.length) return 'no-input';
  var el = inputs[inputs.length - 1];
  el.focus();
  var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, code);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  var sub = dlg.querySelector('input[type=submit]');
  if (sub && !sub.disabled) { sub.click(); return 'typed-and-clicked'; }
  var btns = [].slice.call(dlg.querySelectorAll('div[role=button], button')).filter(function(b){
    return b.offsetParent !== null && !b.disabled;
  });
  if (!btns.length) return 'typed-only';
  btns[btns.length - 1].click();
  return 'typed-and-clicked2';
})()
"@
      Invoke-Cdp $ws (NextId) 'Network.enable' @{} | Out-Null
      $evalId = NextId
      Send-Cdp $ws @{ id = $evalId; method = 'Runtime.evaluate'; params = @{ expression = $fillJs; returnByValue = $true } }
      $posts = @{}
      $evalOut = ''
      $deadline = (Get-Date).AddMilliseconds($WaitMs)
      while ((Get-Date) -lt $deadline) {
        try { $raw = Receive-Cdp $ws 700 } catch { break }
        if (-not $raw) { continue }
        $m = $raw | ConvertFrom-Json
        if ($m.id -eq $evalId) {
          $evalOut = $m.result.result.value
          if ($null -eq $evalOut) {
            $evalOut = 'ERR ' + (($m.result | ConvertTo-Json -Depth 8 -Compress) -replace '\s+', ' ').Substring(0, [Math]::Min(600, (($m.result | ConvertTo-Json -Depth 8 -Compress) -replace '\s+', ' ').Length))
          }
          continue
        }
        if ($m.method -eq 'Network.requestWillBeSent') {
          $u = $m.params.request.url
          if ($u -like '*graphql*' -and $m.params.request.method -eq 'POST') {
            $posts[$m.params.requestId] = @{ url = $u; post = $m.params.request.postData }
          }
        }
      }
      foreach ($k in @($posts.Keys)) {
        try {
          $b = Invoke-Cdp $ws (NextId) 'Network.getResponseBody' @{ requestId = $k }
          $posts[$k].body = $b.result.body
        } catch { $posts[$k].body = $null }
      }
      $out = @()
      foreach ($k in $posts.Keys) {
        $p = $posts[$k]
        $fn = ''; $doc = ''; $vars = ''
        if ($p.post) {
          if ($p.post -match 'fb_api_req_friendly_name=([A-Za-z0-9_]+)') { $fn = $Matches[1] }
          if ($p.post -match 'doc_id=([0-9]+)') { $doc = $Matches[1] }
          if ($p.post -match 'variables=([^&]+)') { $vars = $Matches[1] }
        }
        $body = $p.body
        if ($body -and $body.Length -gt 6000) { $body = $body.Substring(0, 6000) }
        $post = $p.post
        if ($post -and $post.Length -gt 5000) { $post = $post.Substring(0, 5000) }
        $out += [pscustomobject]@{ friendly = $fn; doc_id = $doc; variables = $vars; url = $p.url; post = $post; body = $body }
      }
      [pscustomobject]@{ eval = $evalOut; count = @($out).Count; posts = $out } | ConvertTo-Json -Depth 8
    }

    default { throw "unknown action $Action" }
  }
}
finally {
  try { $ws.Abort() } catch {}
  try { $ws.Dispose() } catch {}
}
