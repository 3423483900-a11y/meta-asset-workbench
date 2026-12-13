$MaskedEmail = '{masked_email}'
if ($env:FJ2FA_EMAIL) { $MaskedEmail = $env:FJ2FA_EMAIL }
$Seconds = 180
if ($env:FJ2FA_SECONDS) { $Seconds = [int]$env:FJ2FA_SECONDS }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
try { [System.Media.SystemSounds]::Exclamation.Play() } catch {}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Meta 需要邮箱验证码'
$form.TopMost = $true
$form.FormBorderStyle = 'FixedToolWindow'
$form.StartPosition = 'Manual'
$form.ShowInTaskbar = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(24, 24, 28)
$form.Width = 430
$form.Height = 200
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Left = $area.Right - $form.Width - 24
$form.Top = $area.Bottom - $form.Height - 24

$title = New-Object System.Windows.Forms.Label
$title.Text = '认领/申请主页 → 触发二次验证'
$title.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 13, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::White
$title.AutoSize = $true
$title.Left = 18
$title.Top = 16
$form.Controls.Add($title)

$body = New-Object System.Windows.Forms.Label
$body.Text = "验证码已发到 $MaskedEmail`n把 6 位码发到聊天里，我立刻填进去继续。"
$body.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$body.ForeColor = [System.Drawing.Color]::Gainsboro
$body.Width = 392
$body.Height = 70
$body.Left = 18
$body.Top = 54
$form.Controls.Add($body)

$ok = New-Object System.Windows.Forms.Button
$ok.Text = '知道了'
$ok.Left = 300
$ok.Top = 128
$ok.Width = 100
$ok.Height = 30
$ok.Add_Click({ $form.Close() })
$form.Controls.Add($ok)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(5, $Seconds) * 1000
$timer.Add_Tick({ $form.Close() })
$timer.Start()

[void]$form.ShowDialog()
