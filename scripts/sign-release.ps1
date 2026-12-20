$ErrorActionPreference='Stop'
$azure=@($env:AZURE_TENANT_ID,$env:AZURE_CLIENT_ID,$env:AZURE_CLIENT_SECRET,$env:AZURE_SIGNING_ENDPOINT,$env:AZURE_SIGNING_ACCOUNT,$env:AZURE_SIGNING_PROFILE).Where({$_}).Count
if ($azure) {
  if ($azure -ne 6 -or !$env:AZURE_SIGNING_DLIB -or !(Test-Path -LiteralPath $env:AZURE_SIGNING_DLIB)) {throw 'Incomplete Azure Artifact Signing environment'}
  $arch=if($args[0] -eq 'arm64'){'arm64'}else{'x64'}
  $v=(Get-Content -Raw package.json | ConvertFrom-Json).version
  $metadata=Join-Path $env:LOCALAPPDATA 'BrickBrick/MortarRelease/azure.json'
  $config=@{Endpoint=$env:AZURE_SIGNING_ENDPOINT;CodeSigningAccountName=$env:AZURE_SIGNING_ACCOUNT;CertificateProfileName=$env:AZURE_SIGNING_PROFILE}
  [IO.File]::WriteAllText($metadata,($config|ConvertTo-Json))
  $stem="release/v$v/Mortar-$v-windows-$arch"
  foreach($file in "$stem.exe","$stem-setup.exe"){
    if($file.EndsWith('-setup.exe') -and !(Test-Path -LiteralPath $file)){continue}
    & signtool.exe sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /dlib $env:AZURE_SIGNING_DLIB /dmdf $metadata $file
    if($LASTEXITCODE){throw 'Azure signing failed'}
    $sig=Get-AuthenticodeSignature -LiteralPath $file
    if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate -or $sig.SignerCertificate.Subject -notmatch 'BrickBrick LLC'){throw 'Publisher validation failed'}
  }
}
Add-Type -AssemblyName System.Security
$keyPath=Join-Path $env:LOCALAPPDATA 'BrickBrick/MortarRelease/signing-key.dpapi'
if (!(Test-Path -LiteralPath $keyPath)){throw 'The Mortar release signing key is unavailable to this Windows user.'}
try {
  $private=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($keyPath),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Convert]::ToBase64String($private) | node scripts/sign-release.mjs @args
  if ($LASTEXITCODE -ne 0){throw 'Manifest signing failed'}
} finally {if($private){[Array]::Clear($private,0,$private.Length)}}
