$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$keyPath=Join-Path $env:LOCALAPPDATA 'BrickBrick/MortarRelease/signing-key.dpapi'
if (!(Test-Path -LiteralPath $keyPath)){throw 'The Mortar release signing key is unavailable to this Windows user.'}
try {
  $private=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($keyPath),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Convert]::ToBase64String($private) | node scripts/sign-release.mjs @args
  if ($LASTEXITCODE -ne 0){throw 'Manifest signing failed'}
} finally {if($private){[Array]::Clear($private,0,$private.Length)}}
