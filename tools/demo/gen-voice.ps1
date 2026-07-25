# Generates the demo narration WAVs (16 kHz mono s16le) via Windows TTS.
# These files stand in for the microphone via Chrome's
# --use-file-for-fake-audio-capture flag: whatever they say, Kalam types.
Add-Type -AssemblyName System.Speech

$outDir = $PSScriptRoot
# 48 kHz: Chrome's fake mic plays the file at the device's native rate, so a
# 16 kHz file would be pitch-shifted into gibberish.
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
  48000,
  [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
  [System.Speech.AudioFormat.AudioChannel]::Mono
)

$lines = @(
  @{ file = "voice-hero.wav";    text = "This entire sentence is being transcribed locally on my computer. No cloud, no account, and my voice never leaves this machine." },
  @{ file = "voice-offline.wav"; text = "The internet is disconnected right now, and Kalam keeps transcribing perfectly, because everything runs on this device." }
)

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = 0
foreach ($l in $lines) {
  $path = Join-Path $outDir $l.file
  $synth.SetOutputToWaveFile($path, $fmt)
  $synth.Speak($l.text)
  $synth.SetOutputToNull()
  $info = Get-Item $path
  Write-Host "$($l.file): $([math]::Round($info.Length/1KB)) KB"
}
$synth.Dispose()
