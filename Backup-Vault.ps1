[CmdletBinding()]
param(
    [string]$VaultPath = '',
    [string]$BackupDir = ''
)

$ErrorActionPreference = 'Stop'
$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }

if ([string]::IsNullOrWhiteSpace($VaultPath)) {
    $VaultPath = Join-Path $ScriptDir 'obsivium'
}
if ([string]::IsNullOrWhiteSpace($BackupDir)) {
    $BackupDir = Join-Path (Split-Path -Parent $ScriptDir) 'OBSIVIUM-Backups'
}

$vault = Get-Item -LiteralPath $VaultPath -Force
if ($vault -isnot [System.IO.DirectoryInfo]) {
    throw "Vault path must be a directory: $VaultPath"
}

$destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupDir)
$vaultRoot = $vault.FullName.TrimEnd('\', '/')
$destinationRoot = $destination.TrimEnd('\', '/')
$vaultPrefix = $vaultRoot + [System.IO.Path]::DirectorySeparatorChar
$comparison = [System.StringComparison]::OrdinalIgnoreCase
if ($destinationRoot.Equals($vaultRoot, $comparison) -or $destinationRoot.StartsWith($vaultPrefix, $comparison)) {
    throw "Choose a backup directory outside the vault: $destination"
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Add-VaultDirectory {
    param($Archive, [string]$Directory, [string]$Prefix = '')

    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if (
            $item.Name -in '.stversions', '.smart-env', '.smart-connections', '.trash', '.env' -or
            $item.Name -like '.stfolder*' -or
            $item.Name -like '.env.*' -or
            (-not $item.PSIsContainer -and $item.Name -like '*.tmp')
        ) {
            continue
        }
        if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
            throw "Cannot back up a linked vault entry: $($item.FullName)"
        }

        $entryName = $Prefix + $item.Name
        if ($item.PSIsContainer) {
            $null = $Archive.CreateEntry("$entryName/")
            Add-VaultDirectory -Archive $Archive -Directory $item.FullName -Prefix "$entryName/"
        } else {
            $null = [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Archive, $item.FullName, $entryName)
        }
    }
}

$null = [System.IO.Directory]::CreateDirectory($destination)
$timestamp = (Get-Date).ToString('yyyyMMdd-HHmmss', [System.Globalization.CultureInfo]::InvariantCulture)
$baseName = "OBSIVIUM-backup-$timestamp"
$tempZip = Join-Path $destination ('.' + [guid]::NewGuid().ToString('N') + '.partial')
$tempChecksum = "$tempZip.sha256"

try {
    $archive = [System.IO.Compression.ZipFile]::Open($tempZip, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        Add-VaultDirectory -Archive $archive -Directory $vault.FullName
    } finally {
        $archive.Dispose()
    }

    $hash = (Get-FileHash -LiteralPath $tempZip -Algorithm SHA256).Hash
    $zipName = "$baseName.zip"
    $zipPath = Join-Path $destination $zipName
    if ((Test-Path -LiteralPath $zipPath) -or (Test-Path -LiteralPath "$zipPath.sha256")) {
        $resolved = $false
        for ($suffix = 2; $suffix -le 100; $suffix++) {
            $candidateName = "$baseName-$suffix.zip"
            $candidatePath = Join-Path $destination $candidateName
            if (-not (Test-Path -LiteralPath $candidatePath) -and -not (Test-Path -LiteralPath "$candidatePath.sha256")) {
                $zipName = $candidateName
                $zipPath = $candidatePath
                $resolved = $true
                break
            }
        }
        if (-not $resolved) {
            throw "Backup destination collision limit reached for timestamp $timestamp in $destination"
        }
    }

    [System.IO.File]::WriteAllText($tempChecksum, "$hash  $zipName`n", [System.Text.Encoding]::ASCII)
    [System.IO.File]::Move($tempZip, $zipPath)
    try {
        [System.IO.File]::Move($tempChecksum, "$zipPath.sha256")
    } catch {
        [System.IO.File]::Delete($zipPath)
        throw
    }
} finally {
    [System.IO.File]::Delete($tempZip)
    [System.IO.File]::Delete($tempChecksum)
}

Write-Output "Backup: $zipPath"
Write-Output "SHA-256: $hash"
