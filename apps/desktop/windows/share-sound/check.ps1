# Slandr share sound check (0.10.2): does slandr-share-sound.exe, the helper the desktop app uses on Windows 10, leave
# a program AND the programs it started out of the computer's sound? (The app's call is played by a program the app
# started, so that is what has to work.) Built on the sound probe of 2026-12-05.
#
# What it does, in about 14 seconds (the tones play for about 11; longer the first time or on a slow PC):
#   - measures the two pitches for a second with no tones playing: if other sound is already there, the check can't
#     tell the tones from it, and says UNCLEAR instead of guessing;
#   - plays two quiet tones: a high one (660 Hz) from a PowerShell that shares this console (no window of its own),
#     and a low one (440 Hz) from another such PowerShell started by a third (the "parent", which plays nothing), and
#     waits until both are playing (up to 20 seconds on a slow PC);
#   - asks the helper five times how loud each tone is in the computer's sound: leaving nothing out, leaving the
#     parent out (the low tone should go: Windows leaves out the parent's children too), leaving the low tone's own
#     program out, leaving an unrelated program out (both tones should stay), and leaving the parent out again (a
#     sound that came and went during one measurement makes the two disagree);
#   - stops the tones and measures the two pitches once more: other sound that started during the check, or controls
#     that disagree (or the two parent-out measurements, or the parent-out and own-program-out cuts), make it UNCLEAR
#     rather than a wrong answer;
#   - prints the result and writes it next to this file: slandr-share-sound-result.txt the first time, then
#     slandr-share-sound-result-2.txt, -3 and so on (a run never overwrites an earlier one's).
# It installs nothing, changes no setting, sends nothing anywhere and saves no recording. Keep the volume low.
#
# Run it from the folder it's in, with slandr-share-sound.exe beside it:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\check.ps1
# (-Amplitude 0.003 plays the tones at about -50 dBFS instead of -26; -Seconds sets each measurement's length; -Low and
# -High other frequencies, where the computer's other sound is quiet, for a check beside music or a call:
#   check.cmd -Low 15000 -High 16000, which check-high-pitch.cmd runs)
param([string]$Role = '', [int]$Freq = 0, [double]$Amplitude = 0.05, [int]$Seconds = 2, [int]$Life = 0, [string]$Out = '',
  [int]$Low = 440, [int]$High = 660, [string]$Ready = '', [int]$Main = 0)

$ErrorActionPreference = 'Stop'
$RATE = 48000
$HIGH = $High # the other program's tone (660 Hz): must stay in every capture
$LOW = $Low   # the parent's child's tone (440 Hz): must go when the parent is left out
if ($LOW % 10 -or $HIGH % 10 -or $LOW -eq $HIGH) { throw '-Low and -High: two different multiples of 10 Hz' }

# A tone that loops without a click: 0.1 s holds a whole number of cycles of any multiple of 10 Hz; 16-bit mono WAV
function New-Tone([int]$f, [double]$amp) {
  $n = $RATE / 10
  $ms = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter $ms
  $w.Write([char[]]'RIFF'); $w.Write([int](36 + $n * 2)); $w.Write([char[]]'WAVE')
  $w.Write([char[]]'fmt '); $w.Write([int]16); $w.Write([int16]1); $w.Write([int16]1)
  $w.Write([int]$RATE); $w.Write([int]($RATE * 2)); $w.Write([int16]2); $w.Write([int16]16)
  $w.Write([char[]]'data'); $w.Write([int]($n * 2))
  for ($i = 0; $i -lt $n; $i++) { $w.Write([int16][math]::Round($amp * 32767 * [math]::Sin(2 * [math]::PI * $f * $i / $RATE))) }
  $w.Flush()
  $ms.Position = 0
  return $ms
}

$self = Join-Path $PSHOME 'powershell.exe'
function Start-Role([string[]]$roleArgs) {
  Start-Process -FilePath $self -NoNewWindow -PassThru -ArgumentList (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"") + $roleArgs)
}

# The helpers' roles, each for at most $Life seconds and no longer than the check itself ($Main): a tone, which writes
# its ready file once it plays; a parent that starts the low tone and waits; one that idles
function Wait-Life {
  $until = (Get-Date).AddSeconds($Life)
  while ((Get-Date) -lt $until -and (-not $Main -or (Get-Process -Id $Main -ErrorAction SilentlyContinue))) { Start-Sleep -Milliseconds 200 }
}
if ($Role -eq 'Tone') {
  $player = New-Object System.Media.SoundPlayer (New-Tone $Freq $Amplitude)
  $player.Load(); $player.PlayLooping()
  if ($Ready) { Set-Content -Path $Ready -Value $PID -Encoding ASCII }
  Wait-Life
  $player.Stop()
  exit 0
}
if ($Role -eq 'Parent') {
  $child = Start-Role @('-Role', 'Tone', '-Freq', $Low, '-Amplitude', $Amplitude, '-Life', $Life, '-Main', $Main, '-Ready', "`"$Ready`"")
  Set-Content -Path $Out -Value $child.Id -Encoding ASCII
  $child.WaitForExit()
  exit 0
}
if ($Role -eq 'Idle') { Wait-Life; exit 0 }

$here = Split-Path -Parent $PSCommandPath
$exe = @((Join-Path $here 'slandr-share-sound.exe'), (Join-Path $here 'bin\slandr-share-sound.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
# Windows 11 still says "Windows 10" in ProductName; its builds start at 22000
$product = if ([int]$cv.CurrentBuildNumber -ge 22000) { $cv.ProductName -replace 'Windows 10', 'Windows 11' } else { $cv.ProductName }
$os = "$product $($cv.DisplayVersion) (build $($cv.CurrentBuildNumber).$($cv.UBR)), $(if ([Environment]::Is64BitOperatingSystem) { '64-bit' } else { '32-bit' }), $env:PROCESSOR_ARCHITECTURE"
$report = @("Slandr share sound check, $(Get-Date -Format 'yyyy-MM-dd HH:mm')", $os)
# A run never overwrites an earlier one's file: the second run writes slandr-share-sound-result-2.txt, and so on
$resultFile = Join-Path $here 'slandr-share-sound-result.txt'
for ($i = 2; Test-Path -LiteralPath $resultFile; $i++) { $resultFile = Join-Path $here "slandr-share-sound-result-$i.txt" }
function Finish([string[]]$lines) {
  # The verdict is only a summary (the numbers above it decide), and a sound that passes during the check can fool it;
  # a second run tells that from Windows' own answer
  if (@($lines | Where-Object { $_ -match '^RESULT: (DOES NOT WORK|PARTLY|UNCLEAR)' }).Count) {
    $lines += 'If this says DOES NOT WORK, PARTLY or UNCLEAR, please run it once more and send both files.'
  }
  $all = $report + $lines
  $all | Set-Content -Path $resultFile -Encoding UTF8
  $all | ForEach-Object { Write-Host $_ }
  Write-Host ''
  Write-Host "Saved to $resultFile"
  exit 0
}

if (-not $exe) { Finish @('', 'RESULT: NOT CHECKED. slandr-share-sound.exe is not in this folder (unzip everything into one folder).') }

# Runs the helper and returns its exit code and what it wrote (both streams), or the reason it couldn't start
function Invoke-Helper([string[]]$helperArgs) {
  $info = New-Object System.Diagnostics.ProcessStartInfo $exe
  $info.Arguments = $helperArgs -join ' '
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
  try { $p = [System.Diagnostics.Process]::Start($info) } catch { return [pscustomobject]@{ Code = $null; Out = ''; Err = $_.Exception.Message } }
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit(30000)) { try { $p.Kill() } catch { }; return [pscustomobject]@{ Code = $null; Out = ''; Err = 'no answer in 30 s' } }
  $p.WaitForExit()
  return [pscustomobject]@{ Code = $p.ExitCode; Out = $out.Result.Trim(); Err = $err.Result.Trim() }
}

# Ends a process and everything it started (the parent's tone, even one that started after the check gave up on it)
function Stop-Tree([int]$id) {
  $info = New-Object System.Diagnostics.ProcessStartInfo (Join-Path $env:SystemRoot 'System32\taskkill.exe')
  $info.Arguments = "/T /F /PID $id"
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
  try { $k = [System.Diagnostics.Process]::Start($info); $null = $k.StandardOutput.ReadToEndAsync(); $null = $k.StandardError.ReadToEndAsync(); $null = $k.WaitForExit(10000) } catch { }
}

# The two pitches with no tones from the check: { Ok, Low, High } or { Ok = $false, Raw }. Windows may hand a capture
# no sound at all while nothing plays; for this measurement that is quiet, not a failure.
function Measure-Quiet {
  $h = Invoke-Helper @('--level', "$LOW,$HIGH", '--seconds', 1)
  $j = $null
  try { $j = $h.Out | ConvertFrom-Json } catch { }
  if ($j -and $j.ok) { return [pscustomobject]@{ Ok = $true; Low = [double]$j.levels[0]; High = [double]$j.levels[1]; Note = '' } }
  if ($j -and $j.stage -eq 'capture' -and $j.hr -eq '0x00000000') { return [pscustomobject]@{ Ok = $true; Low = -200; High = -200; Note = " (no sound at all: $($j.frames) of $($j.expected) frames)" } }
  return [pscustomobject]@{ Ok = $false; Raw = "$($h.Out)$($h.Err)" }
}

$version = Invoke-Helper @('--version')
if ($null -eq $version.Code) { Finish @('', "RESULT: NOT AVAILABLE. Windows or an antivirus program stopped the helper from running: $($version.Err)") }
$report += "Helper: $($version.Out) ($exe)"
$check = Invoke-Helper @('--check')
$report += "Helper --check: exit $($check.Code), $($check.Out)$($check.Err)"
if ($check.Code -eq 75) { Finish @('', 'RESULT: NOT CHECKED. Windows'' sound wasn''t ready (see the code above); wait a minute and run it again.') }
if ($check.Code -ne 0) { Finish @('', 'RESULT: NOT AVAILABLE. This Windows refused the capture (see the code above).') }

# The computer's own sound at the two pitches, with no tones yet: a tone can only be told apart from what is already
# there if that is far quieter than the tone (40 dB)
$source = [math]::Round(20 * [math]::Log10($Amplitude), 1)
$b = Measure-Quiet
if (-not $b.Ok) { Finish @('', "RESULT: NOT AVAILABLE. The helper started but a capture failed: $($b.Raw)") }
$report += "Before the tones (nothing playing from the check): $LOW Hz $($b.Low) dB, $HIGH Hz $($b.High) dB$($b.Note)"
$elsewhere = "close it, or run again at a higher pitch, where little else plays: double-click check-high-pitch.cmd (or run check.cmd -Low 15000 -High 16000)."
if ($b.Low -ge $source - 40 -or $b.High -ge $source - 40) {
  Finish @('', "(Each tone would be played at $source dB; the sound already there must be under $($source - 40) dB.)",
    "RESULT: UNCLEAR. Other sound was playing at the test's pitch; $elsewhere")
}

Write-Host "Slandr share sound check on $os"
# Each role lives at most this long (the wait for a slow start, then the five measurements), and ends with this script
$life = 20 + 5 * ($Seconds + 1) + 3
$childFile = Join-Path $here 'slandr-share-sound-child.txt'
$readyHigh = Join-Path $here 'slandr-share-sound-ready-high.txt'
$readyLow = Join-Path $here 'slandr-share-sound-ready-low.txt'
foreach ($f in @($childFile, $readyHigh, $readyLow)) { if (Test-Path $f) { Remove-Item $f } }
$started = @()
$runs = @()
$childPid = 0
$parent = $null
$failed = $null
try {
  $started += Start-Role @('-Role', 'Tone', '-Freq', $HIGH, '-Amplitude', $Amplitude, '-Life', $life, '-Main', $PID, '-Ready', "`"$readyHigh`"")
  $parent = Start-Role @('-Role', 'Parent', '-Low', $LOW, '-Amplitude', $Amplitude, '-Life', $life, '-Main', $PID, '-Out', "`"$childFile`"", '-Ready', "`"$readyLow`"")
  $started += $parent
  $idle = Start-Role @('-Role', 'Idle', '-Life', $life, '-Main', $PID)
  $started += $idle
  # A cold PowerShell on a slow PC can take seconds to start: wait until both tones say they are playing
  $deadline = (Get-Date).AddSeconds(20)
  while (-not ((Test-Path $childFile) -and (Test-Path $readyHigh) -and (Test-Path $readyLow)) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 50 }
  for ($i = 0; $i -lt 20 -and -not $childPid -and (Test-Path $childFile); $i++) {
    try { $childPid = [int](Get-Content $childFile -Raw).Trim() } catch { Start-Sleep -Milliseconds 50 }
  }
  if (-not $childPid) { throw 'The tone programs did not start in 20 seconds (they may have been blocked).' }
  if (-not ((Test-Path $readyHigh) -and (Test-Path $readyLow))) { throw 'The tones did not start playing in 20 seconds.' }
  Start-Sleep -Milliseconds 300 # the tones reaching the computer's sound
  # The tones play on through the five measurements, each $Seconds long plus about 0.1 s to start the helper (measured
  # on Windows 11: 9.1 s in all with -Seconds 1)
  Write-Host "Playing two quiet tones for about $([math]::Round(5 * ($Seconds + 0.1) + 0.3)) seconds..."
  foreach ($run in @(
      @{ name = 'Leaving nothing out'; exclude = $null },
      @{ name = 'Leaving the parent out (the fix: its child''s low tone should go)'; exclude = $parent.Id },
      @{ name = 'Leaving the low tone''s own program out'; exclude = $childPid },
      @{ name = 'Leaving an unrelated program out (both tones should stay)'; exclude = $idle.Id },
      @{ name = 'Leaving the parent out again (it should match the first time)'; exclude = $parent.Id })) {
    $a = @('--level', "$LOW,$HIGH", '--seconds', $Seconds)
    if ($run.exclude) { $a += @('--exclude', $run.exclude) }
    $h = Invoke-Helper $a
    $json = "$($h.Out)$($h.Err)"
    $r = $null
    try { $r = $h.Out | ConvertFrom-Json } catch { }
    $runs += [pscustomobject]@{ Name = $run.name; Ok = ($r -and $r.ok); Low = $(if ($r -and $r.ok) { [double]$r.levels[0] } else { -999 }); High = $(if ($r -and $r.ok) { [double]$r.levels[1] } else { -999 }); Raw = $json }
  }
} catch {
  $failed = $_.Exception.Message
} finally {
  if ($parent) { Stop-Tree $parent.Id }
  foreach ($p in $started) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { } }
  try { if ($childPid) { Stop-Process -Id $childPid -Force -ErrorAction SilentlyContinue } } catch { }
  foreach ($f in @($childFile, $readyHigh, $readyLow)) { try { if (Test-Path $f) { Remove-Item $f } } catch { } }
}
if ($failed) { Finish @('', "RESULT: NOT CHECKED. $failed") }

# The two pitches again with the tones stopped: sound that started during the check would read as a tone that stayed
Start-Sleep -Milliseconds 300
$afterQuiet = Measure-Quiet

$lines = @('')
foreach ($r in $runs) {
  $lines += if ($r.Ok) { "$($r.Name): low tone $($r.Low) dB, high tone $($r.High) dB" } else { "$($r.Name): failed, $($r.Raw)" }
}
$lines += if ($afterQuiet.Ok) { "After the tones (nothing playing from the check): $LOW Hz $($afterQuiet.Low) dB, $HIGH Hz $($afterQuiet.High) dB$($afterQuiet.Note)" } else { "After the tones: the measurement failed, $($afterQuiet.Raw)" }
$lines += ''
$lines += "(Each tone is played at $source dB. Lower is quieter; -200 is nothing at all.)"
$all, $fix, $direct, $other, $again = $runs
if (($runs | Where-Object { -not $_.Ok }).Count -gt 0) {
  $lines += 'RESULT: NOT AVAILABLE. The helper started but a capture failed (see above).'
} elseif (-not $afterQuiet.Ok) {
  $lines += 'RESULT: UNCLEAR. The last measurement, with the tones stopped, failed (see above); run it again.'
} elseif ($afterQuiet.Low -ge $source - 40 -or $afterQuiet.High -ge $source - 40) {
  $lines += "RESULT: UNCLEAR. Other sound started at the test's pitch during the check (it was there after the tones stopped); $elsewhere"
} elseif ($all.Low -lt $source - 10 -or $all.High -lt $source - 10) {
  $lines += 'RESULT: UNCLEAR. The tones were too quiet in the computer''s sound (was the sound muted, or another output chosen?).'
} else {
  $cut = [math]::Round($all.Low - $fix.Low, 1)
  $cutAgain = [math]::Round($all.Low - $again.Low, 1)
  $cutDirect = [math]::Round($all.Low - $direct.Low, 1)
  $kept = ([math]::Abs($fix.High - $all.High) -le 3) -and ([math]::Abs($again.High - $all.High) -le 3) -and ([math]::Abs($other.Low - $all.Low) -le 3) -and ([math]::Abs($other.High - $all.High) -le 3)
  # A sound at the test's pitch that came and went inside one measurement: the two parent-out levels disagree, or the
  # parent-out cut and the own-program-out cut do (a program that plays the sound again would spoil both alike)
  $same = [math]::Abs($fix.Low - $again.Low) -le 3
  $lines += "The parent's child's tone was $cut dB quieter with the parent left out ($cutAgain dB the second time, $cutDirect dB with its own program left out)."
  if ($cut -ge 30 -and $cutAgain -ge 30 -and $cutDirect -ge 30 -and $kept) {
    $lines += 'RESULT: WORKS. This Windows leaves a program and the programs it started out of the computer''s sound, and keeps everything else.'
  } elseif (-not $kept) {
    # The tones that should have stayed changed between measurements: the sound changed, not (necessarily) Windows
    $lines += 'RESULT: UNCLEAR. The sound changed during the check (the tones that should have stayed did not match); run it again.'
  } elseif (-not $same) {
    $lines += 'RESULT: UNCLEAR. The sound changed during the check (the two measurements leaving the parent out did not match); run it again.'
  } elseif ($cut -ge 10 -and [math]::Abs($cut - $cutDirect) -le 6) {
    $lines += "RESULT: PARTLY. Windows left the parent's child out, but quieter copies of its tone still came through. Usually another program plays the computer's sound again (an audio mixer, virtual surround or a ""sonic"" app)."
  } elseif ([math]::Abs($cut) -le 3 -and [math]::Abs($cutAgain) -le 3) {
    # A real failure leaves the same stream in the capture, so both cuts are about 0; a sound at the test's pitch that
    # covered both parent-out measurements can lower them alike to a few dB, so anything between is UNCLEAR
    $lines += 'RESULT: DOES NOT WORK. Leaving the parent out did not take its child''s tone out.'
  } elseif ($cut -lt -3) {
    # Louder with the parent left out: no exclusion does that, so other sound came in at the test's pitch
    $lines += 'RESULT: UNCLEAR. Leaving the parent out made its child''s tone louder, so other sound came in during the check; run it again.'
  } elseif ($cut -lt 10) {
    $lines += 'RESULT: UNCLEAR. Leaving the parent out made its child''s tone only a little quieter (neither unchanged nor clearly gone); run it again.'
  } else {
    $lines += 'RESULT: UNCLEAR. The sound changed during the check (leaving the parent out and leaving the tone''s own program out did not agree); run it again.'
  }
}
Finish $lines
