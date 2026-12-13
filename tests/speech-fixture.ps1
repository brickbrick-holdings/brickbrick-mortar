param([Parameter(Mandatory)][string]$Path)
$ErrorActionPreference="Stop"
Add-Type -AssemblyName System.Speech
$synth=[System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
 $format=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
 $synth.SetOutputToWaveFile($Path,$format)
 $synth.Rate=-1
 $synth.Speak('Please add a marker at the beginning of the timeline.')
} finally {$synth.Dispose()}
