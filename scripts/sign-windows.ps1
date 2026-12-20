param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference='Stop'
$certFile=Join-Path $env:RUNNER_TEMP ("mortar-"+[guid]::NewGuid()+".pfx")
$tool=Get-ChildItem "C:/Program Files (x86)/Windows Kits/10/bin/*/x64/signtool.exe" | Sort-Object FullName -Descending | Select-Object -First 1
if (!$tool) {throw 'Install the Windows SDK signing tools'}
try {
  [IO.File]::WriteAllBytes($certFile,[Convert]::FromBase64String($env:WINDOWS_CERT_PFX_B64))
  $cert=Import-PfxCertificate -FilePath $certFile -CertStoreLocation Cert:/CurrentUser/My -Password (ConvertTo-SecureString -String $env:WINDOWS_CERT_PASSWORD -AsPlainText -Force) | Where-Object HasPrivateKey | Select-Object -First 1
  if (!$cert) {throw "Missing Windows signing identity"}
  foreach($file in Get-ChildItem -LiteralPath $Folder -Filter '*.exe' -File) {
    & $tool.FullName sign /sha1 $cert.Thumbprint /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $file.FullName
    if($LASTEXITCODE){throw 'Authenticode signing failed'}
  }
} finally {
  if ($cert) {Remove-Item -LiteralPath ("Cert:/CurrentUser/My/"+$cert.Thumbprint) -DeleteKey}
  if(Test-Path -LiteralPath $certFile){Remove-Item -LiteralPath $certFile}
}
