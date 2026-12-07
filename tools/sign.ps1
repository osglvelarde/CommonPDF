<#
.SYNOPSIS
  Authenticode-signs the Remediate plug-in and installer with signtool.

.EXAMPLE
  # Certificate in the user's store (recommended):
  .\tools\sign.ps1 -Thumbprint 0123ABCD... -Files dist\Remediate-Setup-0.2.0.exe

  # Certificate in a .pfx file:
  .\tools\sign.ps1 -Pfx C:\certs\team.pfx -Files build\plugin\x64\Remediate.api,build\plugin\x86\Remediate.api

.NOTES
  Sign the .api files before building the installer, then sign the installer.
  Acrobat loads unsigned plug-ins only when Preferences > General > "Use only
  certified plug-ins" is off; signing with your own certificate does not make a
  plug-in "certified" (that requires Adobe's program), but it lets Windows and
  antivirus tools verify who built it.
#>
param(
  [string]$Thumbprint,
  [string]$Pfx,
  [string]$Password,
  [string]$Timestamp = "http://timestamp.digicert.com",
  [Parameter(Mandatory = $true)][string[]]$Files
)

$ErrorActionPreference = "Stop"
$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
if (-not $signtool) {
  $kit = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
  if (-not $kit) { throw "signtool.exe not found. Install the Windows SDK (Signing Tools for Desktop Apps)." }
  $signtool = $kit.FullName
} else { $signtool = $signtool.Source }

$signArgs = @("sign", "/fd", "sha256", "/tr", $Timestamp, "/td", "sha256", "/d", "Remediate for Acrobat")
if ($Thumbprint) { $signArgs += @("/sha1", $Thumbprint) }
elseif ($Pfx) { $signArgs += @("/f", $Pfx); if ($Password) { $signArgs += @("/p", $Password) } }
else { $signArgs += "/a" }

foreach ($f in $Files) {
  if (-not (Test-Path $f)) { throw "File not found: $f" }
  & $signtool @args $f
  if ($LASTEXITCODE -ne 0) { throw "signtool failed for $f" }
  & $signtool verify /pa /q $f
  if ($LASTEXITCODE -ne 0) { throw "Signature check failed for $f" }
  Write-Host "Signed $f"
}
