# "Updating Slandr" while the installer runs (0.9.18, Windows). The app has
# to quit for its files to be replaced, and its own window goes with it, so
# this stand-in takes the window's place first: the app's picture of its own
# "Updating Slandr" window (taken without the spinner), shown borderless at
# the same place and size, with the spinner drawn turning where the page had
# it. It goes when the new version has opened (which removes the note the
# old one left, splash.json's marker), and if the installer ends without that happening (Windows'
# permission prompt refused, an install that failed) it starts the app again
# so nobody is left with nothing. Copied out of the app to the temp folder
# before it runs: nothing here may hold a file in the app's folder.
param([string]$Config)
$ErrorActionPreference = 'Stop'
# What the app wrote for it (updating.js): the picture and its place, the spinner's, the colors, what to watch
# UTF-8 both ways: Windows PowerShell reads a file without a byte-order mark as the system's ANSI code page, and a
# profile path with an accented letter would come out wrong. (This file is kept to plain ASCII for the same reason.)
$c = Get-Content -Raw -Encoding UTF8 -LiteralPath $Config | ConvertFrom-Json
$Image = $c.image; $X = [int]$c.x; $Y = [int]$c.y; $Width = [int]$c.width; $Height = [int]$c.height
$SpinX = [int]$c.spinX; $SpinY = [int]$c.spinY; $SpinSize = [int]$c.spinSize
$Accent = $c.accent; $Paper = $c.paper; $Marker = $c.marker; $Ready = $c.ready; $Installer = $c.installer; $App = $c.app; $Log = $c.log
$Admin = [bool]$c.admin; $Elevate = $c.elevate
function Say([string]$m) { if ($Log) { try { Add-Content -Encoding UTF8 -LiteralPath $Log -Value ('{0:yyyy-MM-dd HH:mm:ss} splash: {1}' -f (Get-Date), $m) } catch { } } }

try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class SlandrSplash {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
}
'@
  # Physical pixels, as the app measured them: per-monitor aware, so Windows doesn't stretch the picture
  try { [void][SlandrSplash]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { try { [void][SlandrSplash]::SetProcessDPIAware() } catch { } }

  $bytes = [IO.File]::ReadAllBytes($Image)
  $stream = New-Object IO.MemoryStream (, $bytes)
  $picture = [Drawing.Image]::FromStream($stream)

  $form = New-Object Windows.Forms.Form
  $form.FormBorderStyle = 'None'
  $form.StartPosition = 'Manual'
  $form.ShowInTaskbar = $false
  $form.TopMost = $true
  $form.Text = 'Updating Slandr'
  $form.BackColor = [Drawing.ColorTranslator]::FromHtml($Paper)
  $form.Location = New-Object Drawing.Point ($X, $Y)
  $form.ClientSize = New-Object Drawing.Size ($Width, $Height)
  $form.GetType().GetProperty('DoubleBuffered', [Reflection.BindingFlags]'NonPublic,Instance').SetValue($form, $true, $null)

  # The page's spinner: three quarters of a circle (radius 9 of 24, stroke 2), turning once a second
  $pen = New-Object Drawing.Pen ([Drawing.ColorTranslator]::FromHtml($Accent)), ([single][Math]::Max(1.5, $SpinSize * 2.0 / 24))
  $pen.StartCap = 'Round'
  $pen.EndCap = 'Round'
  $inset = $SpinSize * 3.0 / 24
  $diameter = $SpinSize - 2 * $inset
  $script:angle = 0.0
  $form.add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.DrawImage($picture, 0, 0, $Width, $Height)
    $g.SmoothingMode = 'AntiAlias'
    $g.DrawArc($pen, [single]($SpinX + $inset), [single]($SpinY + $inset), [single]$diameter, [single]$diameter, [single]$script:angle, [single]270)
  })
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $spin = New-Object Windows.Forms.Timer
  $spin.Interval = 16
  $spin.add_Tick({
    $script:angle = ($clock.ElapsedMilliseconds * 0.36) % 360
    $form.Invalidate((New-Object Drawing.Rectangle ($SpinX - 2), ($SpinY - 2), ($SpinSize + 4), ($SpinSize + 4)))
  })

  # Windows 11's rounded corners, as the app's frameless windows have them
  $form.add_HandleCreated({ $round = 2; try { [void][SlandrSplash]::DwmSetWindowAttribute($form.Handle, 33, [ref]$round, 4) } catch { } })
  $form.add_Shown({
    $spin.Start()
    if ($Ready) { try { Set-Content -Encoding UTF8 -LiteralPath $Ready -Value 'shown' } catch { } }
    Say "shown at $X,$Y ${Width}x$Height"
  })

  # Watching: the note gone means the new version is open; the installer gone without that, the app is started again.
  # Installed for everyone, Windows asks first, and while it asks only electron-updater's elevate.exe runs: that counts
  # as the installer being under way, and the waits are longer (someone may take a while to answer). The app is never
  # started while the installer runs.
  $script:seen = $false
  $script:goneAt = $null
  $installerName = [IO.Path]::GetFileNameWithoutExtension($Installer)
  $firstWait = if ($Admin) { 120 } else { 30 }
  $giveUp = if ($Admin) { 1200 } else { 300 }
  $underWay = {
    if ($installerName -and (Get-Process -Name $installerName -ErrorAction SilentlyContinue)) { return $true }
    foreach ($p in @(Get-Process -Name elevate -ErrorAction SilentlyContinue)) {
      # electron-updater's own elevate.exe (another program's is no sign of ours); a path that can't be read counts
      if (-not $p.Path -or -not $Elevate -or $p.Path -eq $Elevate) { return $true }
    }
    return $false
  }
  $watch = New-Object Windows.Forms.Timer
  $watch.Interval = 250
  $watch.add_Tick({
    $now = $clock.Elapsed.TotalSeconds
    if ($Marker -and -not (Test-Path -LiteralPath $Marker)) { Say "the new version is open after $([int]$now) s"; $form.Close(); return }
    $running = & $underWay
    if ($running) { $script:seen = $true; $script:goneAt = $null }
    elseif ($script:seen -and $null -eq $script:goneAt) { $script:goneAt = $now; Say "the installer ended after $([int]$now) s" }
    if ($running) {
      if ($now -gt 3600) { Say 'the installer is still running after an hour; leaving it be'; $form.Close() }
      return
    }
    $why = $null
    if ($null -ne $script:goneAt -and $now - $script:goneAt -gt 25) { $why = 'the installer ended and the app did not open' }
    elseif (-not $script:seen -and $now -gt $firstWait) { $why = 'no installer was seen' }
    elseif ($now -gt $giveUp) { $why = "$giveUp s went by" }
    if ($why) {
      Say "$why; starting the app again"
      if ($App -and (Test-Path -LiteralPath $App)) { try { Start-Process -FilePath $App } catch { Say "couldn't start the app: $_" } }
      $form.Close()
    }
  })
  $watch.Start()

  [Windows.Forms.Application]::Run($form)
} catch {
  Say "failed: $_"
  exit 1
}
