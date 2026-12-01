param(
  [ValidateSet('Runtime','Inspect','ValidatePath')][string]$Mode = 'Runtime',
  [string]$Target = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Mode -eq 'Inspect' -or $Mode -eq 'ValidatePath') {
  $reparsePaths = @()
  $current = [IO.Path]::GetFullPath($Target)
  while ($current) {
    if (Test-Path -LiteralPath $current) {
      $entry = Get-Item -LiteralPath $current -Force
      if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { $reparsePaths += $current }
    }
    $parent = [IO.Path]::GetDirectoryName($current)
    if ($parent -eq $current) { break }
    $current = $parent
  }
  if ($Mode -eq 'ValidatePath') {
    @{ reparsePaths = @($reparsePaths) } | ConvertTo-Json -Compress
    exit 0
  }
  $item = Get-Item -LiteralPath $Target -Force
  $signature = Get-AuthenticodeSignature -LiteralPath $Target
  [ordered]@{
    signatureValid = ($signature.Status -eq 'Valid')
    signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
    fileVersion = $item.VersionInfo.FileVersion
    reparse = (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
    reparsePaths = @($reparsePaths)
  } | ConvertTo-Json -Compress
  exit 0
}
$now = Get-Date
$items = @(Get-CimInstance Win32_Process -Filter "Name='orca.exe' OR Name='codex.exe' OR Name='claude.exe'")
$appPath = [IO.Path]::Combine($env:LOCALAPPDATA, 'Programs', 'orca', 'Orca.exe')
$orcaItems = @($items | Where-Object { $_.ExecutablePath -ieq $appPath })
$orcaIds = @($orcaItems | ForEach-Object { $_.ProcessId })
$main = $orcaItems | Where-Object { $_.ParentProcessId -notin $orcaIds } | Sort-Object CreationDate -Descending | Select-Object -First 1
[ordered]@{
  now = $now.ToUniversalTime().ToString('o')
  localDay = $now.ToString('yyyy-MM-dd')
  localHour = $now.Hour
  timezone = [TimeZoneInfo]::Local.Id
  orcaStartedDay = if ($main) { $main.CreationDate.ToLocalTime().ToString('yyyy-MM-dd') } else { $null }
  orcaPid = if ($main) { $main.ProcessId } else { $null }
  elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  processes = @($items | Where-Object { $_.Name -ine 'orca.exe' } | ForEach-Object {
    [ordered]@{ name = $_.Name; pid = $_.ProcessId; parentPid = $_.ParentProcessId; path = $_.ExecutablePath }
  })
} | ConvertTo-Json -Depth 5 -Compress
