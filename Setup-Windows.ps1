[CmdletBinding()]
param(
    [string]$VaultPath = '',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
try {
    [Console]::InputEncoding  = $utf8NoBom
    [Console]::OutputEncoding = $utf8NoBom
    $OutputEncoding           = $utf8NoBom
} catch {
    # Ignore if host stream encoding is read-only
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrWhiteSpace($VaultPath)) {
    $VaultPath = Join-Path $ScriptDir 'obsivium'
}

$VaultPath = $VaultPath.TrimEnd('\', '/')
if ([string]::IsNullOrWhiteSpace($VaultPath)) {
    Write-Host 'Error: Invalid vault path.' -ForegroundColor Red
    exit 1
}

$obsidianDir = Join-Path $VaultPath '.obsidian'
if (-not (Test-Path -LiteralPath $obsidianDir -PathType Container)) {
    Write-Host ("Error: .obsidian folder was not found at: {0}" -f $obsidianDir) -ForegroundColor Red
    Write-Host 'Make sure the obsivium folder sits next to this script or pass -VaultPath.' -ForegroundColor Yellow
    exit 1
}

$obsidianDir = (Get-Item -LiteralPath $obsidianDir -Force).FullName
$pluginsRoot = Join-Path $obsidianDir 'plugins'
if (-not (Test-Path -LiteralPath $pluginsRoot -PathType Container)) {
    New-Item -ItemType Directory -Path $pluginsRoot -Force | Out-Null
}

function Assert-NonEmptyLeaf {
    param([string]$Path, [string]$Label)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or ((Get-Item -LiteralPath $Path).Length -le 0)) {
        throw ("{0} is missing or empty: {1}" -f $Label, $Path)
    }
}

function Read-PluginManifest {
    param([string]$Path, [string]$PluginId)

    Assert-NonEmptyLeaf -Path $Path -Label 'manifest.json'
    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    $manifest = ConvertFrom-Json -InputObject $raw
    if (-not $raw.TrimStart().StartsWith('{') -or $manifest.id -isnot [string] -or $manifest.id -cne $PluginId) {
        throw ("Expected plugin id '{0}' was not found in manifest.json." -f $PluginId)
    }

    return $manifest
}

function Install-StagedPluginFiles {
    param(
        [string]$StageDir,
        [string]$TargetDir,
        [string]$BackupDir,
        [string[]]$FileNames,
        [string]$PluginId
    )

    foreach ($fileName in $FileNames) {
        Assert-NonEmptyLeaf -Path (Join-Path $StageDir $fileName) -Label ("Staged {0}" -f $fileName)
    }

    $targetDirExisted = Test-Path -LiteralPath $TargetDir -PathType Container
    if (-not $targetDirExisted) {
        New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
    }
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null

    $backups = @{}
    foreach ($fileName in $FileNames) {
        $destFile = Join-Path $TargetDir $fileName
        if (Test-Path -LiteralPath $destFile -PathType Leaf) {
            $backupFile = Join-Path $BackupDir $fileName
            [System.IO.File]::Copy($destFile, $backupFile, $true)
            $backups[$fileName] = $backupFile
        } else {
            $backups[$fileName] = $null
        }
    }

    $tempFiles = @{}
    $swappedFiles = New-Object 'System.Collections.Generic.List[string]'
    $retainBackup = $false
    try {
        foreach ($fileName in $FileNames) {
            $stageFile = Join-Path $StageDir $fileName
            $tmpDest = Join-Path $TargetDir ('.' + $fileName + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
            [System.IO.File]::Copy($stageFile, $tmpDest, $true)
            Assert-NonEmptyLeaf -Path $tmpDest -Label ("Temporary {0}" -f $fileName)
            $tempFiles[$fileName] = $tmpDest
        }

        foreach ($fileName in $FileNames) {
            $tmpDest = $tempFiles[$fileName]
            $destFile = Join-Path $TargetDir $fileName
            if (Test-Path -LiteralPath $destFile -PathType Leaf) {
                [System.IO.File]::Replace($tmpDest, $destFile, [NullString]::Value)
            } else {
                [System.IO.File]::Move($tmpDest, $destFile)
            }
            $swappedFiles.Add($fileName) | Out-Null
            $tempFiles.Remove($fileName)
        }

        foreach ($fileName in $FileNames) {
            Assert-NonEmptyLeaf -Path (Join-Path $TargetDir $fileName) -Label ("Installed {0}" -f $fileName)
        }
        $null = Read-PluginManifest -Path (Join-Path $TargetDir 'manifest.json') -PluginId $PluginId
    } catch {
        $originalError = $_
        $rollbackFailures = New-Object 'System.Collections.Generic.List[string]'
        if ($swappedFiles.Count -gt 0) {
            for ($i = $swappedFiles.Count - 1; $i -ge 0; $i--) {
                $fileName = $swappedFiles[$i]
                $destFile = Join-Path $TargetDir $fileName
                $backupFile = $backups[$fileName]
                try {
                    if ($null -ne $backupFile -and (Test-Path -LiteralPath $backupFile -PathType Leaf)) {
                        [System.IO.File]::Copy($backupFile, $destFile, $true)
                    } elseif (Test-Path -LiteralPath $destFile -PathType Leaf) {
                        [System.IO.File]::Delete($destFile)
                    }
                } catch {
                    $retainBackup = $true
                    $rollbackFailures.Add(("{0} ({1})" -f $destFile, $_.Exception.Message)) | Out-Null
                    Write-Host ("Error: Failed to roll back {0}: {1}" -f $destFile, $_.Exception.Message) -ForegroundColor Red
                }
            }
        }
        if ($rollbackFailures.Count -gt 0) {
            $retainBackup = $true
            throw ("Failed to install {0} ({1}); rollback failed for: {2}. Backup directory retained at: {3}" -f $PluginId, $originalError.Exception.Message, ($rollbackFailures -join '; '), $BackupDir)
        }
        if (-not $targetDirExisted -and (Test-Path -LiteralPath $TargetDir -PathType Container)) {
            $remaining = @(Get-ChildItem -LiteralPath $TargetDir -Force -ErrorAction SilentlyContinue)
            if ($remaining.Count -eq 0) {
                Remove-Item -LiteralPath $TargetDir -Force -ErrorAction SilentlyContinue
            }
        }
        throw
    } finally {
        foreach ($tmpPath in @($tempFiles.Values)) {
            if ($tmpPath -and (Test-Path -LiteralPath $tmpPath -PathType Leaf)) {
                Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
            }
        }
        if (-not $retainBackup -and (Test-Path -LiteralPath $BackupDir -PathType Container)) {
            Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

$pluginsToInstall = @(
    @{ Id = 'omnisearch'; Repo = 'scambier/obsidian-omnisearch'; DisplayName = 'Omnisearch' },
    @{ Id = 'text-extractor'; Repo = 'scambier/obsidian-text-extractor'; DisplayName = 'Text Extractor' }
)

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("obsivium-setup-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null

$readyPluginIds = New-Object 'System.Collections.Generic.List[string]'
$installedPlugins = New-Object 'System.Collections.Generic.List[object]'
$failedPlugins    = New-Object 'System.Collections.Generic.List[object]'
$retainedBackupDirs = New-Object 'System.Collections.Generic.List[string]'
$communityPluginsError = $false

Write-Host 'Starting OBSIVIUM Windows setup...' -ForegroundColor Cyan

try {
    foreach ($pluginSpec in $pluginsToInstall) {
        $repo = $pluginSpec.Repo
        $displayName = $pluginSpec.DisplayName
        $pluginId = $pluginSpec.Id
        $targetPluginDir = Join-Path $pluginsRoot $pluginId
        $targetManifest = Join-Path $targetPluginDir 'manifest.json'
        $targetMain = Join-Path $targetPluginDir 'main.js'
        $backupDir = $null

        try {
            if (-not $Force -and
                (Test-Path -LiteralPath $targetManifest -PathType Leaf) -and
                (Test-Path -LiteralPath $targetMain -PathType Leaf) -and
                (Get-Item -LiteralPath $targetMain).Length -gt 0) {
                $localManifest = $null
                try {
                    $localManifest = Read-PluginManifest -Path $targetManifest -PluginId $pluginId
                } catch {
                    Write-Host ("Invalid manifest.json for {0}; re-downloading." -f $displayName) -ForegroundColor Yellow
                }

                if ($null -ne $localManifest) {
                    $readyPluginIds.Add($pluginId)
                    Write-Host ("Already installed: {0} ({1})" -f $displayName, $pluginId) -ForegroundColor Green
                    continue
                }
            }

            $stageDir = Join-Path $tempRoot $pluginId
            $backupDir = Join-Path $tempRoot ($pluginId + '-backup')
            New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
            $baseUrl = "https://github.com/$repo/releases/latest/download"
            $stageManifest = Join-Path $stageDir 'manifest.json'
            $stageMain     = Join-Path $stageDir 'main.js'
            $stageStyles   = Join-Path $stageDir 'styles.css'

            Write-Host ("Downloading {0} ({1})..." -f $displayName, $repo)
            Invoke-WebRequest -Uri "$baseUrl/manifest.json" -OutFile $stageManifest -UseBasicParsing -TimeoutSec 60
            $manifest = Read-PluginManifest -Path $stageManifest -PluginId $pluginId

            $pluginVersion = if ($manifest.version) { [string]$manifest.version } else { 'unknown' }
            $pluginName    = if ($manifest.name) { [string]$manifest.name } else { $displayName }

            Invoke-WebRequest -Uri "$baseUrl/main.js" -OutFile $stageMain -UseBasicParsing -TimeoutSec 120
            Assert-NonEmptyLeaf -Path $stageMain -Label 'Downloaded main.js'

            $expectedFiles = New-Object 'System.Collections.Generic.List[string]'
            $expectedFiles.Add('manifest.json') | Out-Null
            $expectedFiles.Add('main.js') | Out-Null

            try {
                Invoke-WebRequest -Uri "$baseUrl/styles.css" -OutFile $stageStyles -UseBasicParsing -TimeoutSec 60
                Assert-NonEmptyLeaf -Path $stageStyles -Label 'Downloaded styles.css'
                $expectedFiles.Add('styles.css') | Out-Null
            } catch {
                $statusCode = $null
                if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
                    $statusCode = [int]$_.Exception.Response.StatusCode
                }
                if ($statusCode -eq 404) {
                    if (Test-Path -LiteralPath $stageStyles) {
                        Remove-Item -LiteralPath $stageStyles -Force -ErrorAction SilentlyContinue
                    }
                } else {
                    throw
                }
            }

            Install-StagedPluginFiles -StageDir $stageDir -TargetDir $targetPluginDir -BackupDir $backupDir -FileNames @($expectedFiles.ToArray()) -PluginId $pluginId

            $readyPluginIds.Add($pluginId)
            $installedPlugins.Add([PSCustomObject]@{
                Id      = $pluginId
                Name    = $pluginName
                Version = $pluginVersion
                Repo    = $repo
            }) | Out-Null

            Write-Host ("Installed: {0} ({1}) v{2}" -f $pluginName, $pluginId, $pluginVersion) -ForegroundColor Green
        } catch {
            $errMsg = $_.Exception.Message
            if ($backupDir -and (Test-Path -LiteralPath $backupDir -PathType Container)) {
                $fullBackupDir = (Get-Item -LiteralPath $backupDir -Force).FullName
                if (-not $retainedBackupDirs.Contains($fullBackupDir)) {
                    $retainedBackupDirs.Add($fullBackupDir) | Out-Null
                }
            }
            Write-Host ("Error downloading or installing {0} ({1}): {2}" -f $displayName, $repo, $errMsg) -ForegroundColor Red
            $failedPlugins.Add([PSCustomObject]@{
                Name  = $displayName
                Repo  = $repo
                Error = $errMsg
            }) | Out-Null
        }
    }

    # Update community-plugins.json atomically and idempotently (UTF-8 without BOM), preserving existing entries
    $communityPluginsPath = Join-Path $obsidianDir 'community-plugins.json'
    $fileExisted = Test-Path -LiteralPath $communityPluginsPath -PathType Leaf
    if ($readyPluginIds.Count -gt 0 -or $fileExisted) {
        $enabledIds = New-Object 'System.Collections.Generic.List[string]'
        $tempCommunityPlugins = $null

        try {
            $hadBom = $false
            if ($fileExisted) {
                $rawBytes = [System.IO.File]::ReadAllBytes($communityPluginsPath)
                if ($rawBytes.Length -eq 0) {
                    throw 'community-plugins.json is empty; refusing to overwrite existing plugin configuration.'
                }
                $hadBom = ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF)
                $rawJson = [System.Text.Encoding]::UTF8.GetString($rawBytes).TrimStart([char]0xFEFF)

                if ([string]::IsNullOrWhiteSpace($rawJson)) {
                    throw 'community-plugins.json is empty; refusing to overwrite existing plugin configuration.'
                }

                $parsed = ConvertFrom-Json -InputObject $rawJson
                if ($null -eq $parsed -or $parsed -isnot [System.Array]) {
                    throw 'community-plugins.json is not a valid JSON array; refusing to overwrite.'
                }
                foreach ($entry in $parsed) {
                    if ($entry -isnot [string] -or [string]::IsNullOrWhiteSpace($entry)) {
                        throw 'community-plugins.json contains an invalid or empty plugin entry; refusing to overwrite.'
                    }
                    if (-not $enabledIds.Contains($entry)) {
                        $enabledIds.Add($entry) | Out-Null
                    }
                }
            }

            $listChanged = -not $fileExisted
            foreach ($pluginId in $readyPluginIds) {
                if (-not $enabledIds.Contains($pluginId)) {
                    $enabledIds.Add($pluginId) | Out-Null
                    $listChanged = $true
                }
            }

            if ($listChanged -or $hadBom) {
                $jsonOutput = (ConvertTo-Json -InputObject @($enabledIds.ToArray())) -replace "`r`n", "`n"
                $tempCommunityPlugins = Join-Path $obsidianDir ('.community-plugins.json.' + [guid]::NewGuid().ToString('N') + '.tmp')
                [System.IO.File]::WriteAllText($tempCommunityPlugins, $jsonOutput + "`n", $utf8NoBom)
                if ($fileExisted) {
                    [System.IO.File]::Replace($tempCommunityPlugins, $communityPluginsPath, [NullString]::Value)
                } else {
                    [System.IO.File]::Move($tempCommunityPlugins, $communityPluginsPath)
                }
                $tempCommunityPlugins = $null
            }
        } catch {
            $communityPluginsError = $true
            Write-Host ("Error updating community-plugins.json (left unchanged): {0}" -f $_.Exception.Message) -ForegroundColor Red
        } finally {
            if ($tempCommunityPlugins -and (Test-Path -LiteralPath $tempCommunityPlugins -PathType Leaf)) {
                Remove-Item -LiteralPath $tempCommunityPlugins -Force -ErrorAction SilentlyContinue
            }
        }
    }
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        if ($retainedBackupDirs.Count -eq 0) {
            Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
        } else {
            foreach ($entry in @(Get-ChildItem -LiteralPath $tempRoot -Force -ErrorAction SilentlyContinue)) {
                if (-not $retainedBackupDirs.Contains($entry.FullName)) {
                    Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }
}

$stignorePath = Join-Path $VaultPath '.stignore'
$stignoreCopied = $false
if (Test-Path -LiteralPath $stignorePath -PathType Leaf) {
    try {
        $stignoreContent = [System.IO.File]::ReadAllText($stignorePath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
        if (-not [string]::IsNullOrEmpty($stignoreContent)) {
            Set-Clipboard -Value $stignoreContent
            $stignoreCopied = $true
        }
    } catch {
        Write-Host ("Warning: Could not copy .stignore to clipboard: {0}" -f $_.Exception.Message) -ForegroundColor Yellow
    }
}

Write-Host ''
Write-Host '=================== OBSIVIUM Setup Summary ====================' -ForegroundColor Cyan

if ($installedPlugins.Count -gt 0) {
    Write-Host 'Installed / updated plugins:' -ForegroundColor Green
    foreach ($p in $installedPlugins) {
        Write-Host ("  - {0} ({1}) : v{2}" -f $p.Name, $p.Id, $p.Version)
    }
}

if ($failedPlugins.Count -gt 0) {
    Write-Host 'Failed plugins:' -ForegroundColor Red
    foreach ($f in $failedPlugins) {
        Write-Host ("  - {0} ({1})" -f $f.Name, $f.Repo)
    }
    Write-Host 'Tip: If GitHub is blocked, check your connection/VPN and re-run Start-Setup.bat.' -ForegroundColor Yellow
}

if ($retainedBackupDirs.Count -gt 0) {
    Write-Host 'Retained plugin backup directories (restore manually):' -ForegroundColor Yellow
    foreach ($dir in $retainedBackupDirs) {
        Write-Host ("  - {0}" -f $dir) -ForegroundColor Yellow
    }
}

if ($stignoreCopied) {
    Write-Host 'Copied obsivium/.stignore to clipboard (ready to paste into Syncthing-Fork on Android).' -ForegroundColor Green
}

Write-Host ''
Write-Host 'Remaining manual steps:' -ForegroundColor Cyan
Write-Host '  1. Open obsivium/ in Obsidian (Open folder as vault), start at 00 Home.md, and click Trust author and enable plugins.'
Write-Host '  2. Import web-clipper-inbox.json in Obsidian Web Clipper.'
Write-Host '  3. Place source PDFs in obsivium/90 Attachments/PDFs/ (extracts write to obsivium/50 Library/PDF Extracts/).'
Write-Host '===============================================================' -ForegroundColor Cyan

if ($failedPlugins.Count -gt 0 -or $communityPluginsError) {
    exit 1
}

exit 0
