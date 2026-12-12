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

function Read-PluginManifest {
    param([string]$Path, [string]$PluginId)

    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    $manifest = ConvertFrom-Json -InputObject $raw
    if (-not $raw.TrimStart().StartsWith('{') -or $manifest.id -isnot [string] -or $manifest.id -cne $PluginId) {
        throw ("Expected plugin id '{0}' was not found in manifest.json." -f $PluginId)
    }

    return $manifest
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
$communityPluginsError = $false
$legacyCleanupError = $false
$legacyPluginId = 'smart-connections'

Write-Host 'Starting OBSIVIUM Windows setup...' -ForegroundColor Cyan

try {
    $legacyFolders = @(
        (Join-Path $pluginsRoot $legacyPluginId)
        (Join-Path (Split-Path -Parent $obsidianDir) '.smart-env')
    )
    foreach ($legacyFolder in $legacyFolders) {
        try {
            if (Test-Path -LiteralPath $legacyFolder -PathType Container) {
                [System.IO.Directory]::Delete($legacyFolder, $true)
                Write-Host ("Removed legacy Smart Connections folder: {0}" -f $legacyFolder) -ForegroundColor Green
            }
        } catch {
            $legacyCleanupError = $true
            Write-Host ("Error removing legacy folder {0}: {1}" -f $legacyFolder, $_.Exception.Message) -ForegroundColor Red
        }
    }

    foreach ($pluginSpec in $pluginsToInstall) {
        $repo = $pluginSpec.Repo
        $displayName = $pluginSpec.DisplayName
        $pluginId = $pluginSpec.Id
        $targetPluginDir = Join-Path $pluginsRoot $pluginId
        $targetManifest = Join-Path $targetPluginDir 'manifest.json'
        $targetMain = Join-Path $targetPluginDir 'main.js'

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
            if (-not (Test-Path -LiteralPath $stageMain -PathType Leaf) -or ((Get-Item -LiteralPath $stageMain).Length -le 0)) {
                throw 'Downloaded main.js is missing or empty.'
            }

            $hasStyles = $false
            try {
                Invoke-WebRequest -Uri "$baseUrl/styles.css" -OutFile $stageStyles -UseBasicParsing -TimeoutSec 60
                if ((Test-Path -LiteralPath $stageStyles -PathType Leaf) -and ((Get-Item -LiteralPath $stageStyles).Length -gt 0)) {
                    $hasStyles = $true
                }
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

            if (-not (Test-Path -LiteralPath $targetPluginDir -PathType Container)) {
                New-Item -ItemType Directory -Path $targetPluginDir -Force | Out-Null
            }

            Copy-Item -LiteralPath $stageManifest -Destination $targetManifest -Force
            Copy-Item -LiteralPath $stageMain     -Destination $targetMain -Force
            if ($hasStyles) {
                Copy-Item -LiteralPath $stageStyles -Destination (Join-Path $targetPluginDir 'styles.css') -Force
            }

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
            Write-Host ("Error downloading or installing {0} ({1}): {2}" -f $displayName, $repo, $errMsg) -ForegroundColor Red
            $failedPlugins.Add([PSCustomObject]@{
                Name  = $displayName
                Repo  = $repo
                Error = $errMsg
            }) | Out-Null
        }
    }

    # Update community-plugins.json idempotently (UTF-8 without BOM), preserving entries like pdf-plus
    $communityPluginsPath = Join-Path $obsidianDir 'community-plugins.json'
    $fileExisted = Test-Path -LiteralPath $communityPluginsPath -PathType Leaf
    if ($readyPluginIds.Count -gt 0 -or $fileExisted) {
        $enabledIds = New-Object 'System.Collections.Generic.List[string]'

        try {
            $hadBom = $false
            $legacyEntryRemoved = $false
            if ($fileExisted) {
                $rawBytes = [System.IO.File]::ReadAllBytes($communityPluginsPath)
                $hadBom = ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF)
                $rawJson = [System.Text.Encoding]::UTF8.GetString($rawBytes).TrimStart([char]0xFEFF)

                if (-not [string]::IsNullOrWhiteSpace($rawJson)) {
                    $parsed = ConvertFrom-Json -InputObject ('{"enabledIds":' + $rawJson + '}')
                    if ($parsed.enabledIds -isnot [System.Array] -or @($parsed.PSObject.Properties).Count -ne 1) {
                        throw 'community-plugins.json is not a valid JSON array.'
                    }
                    foreach ($entry in $parsed.enabledIds) {
                        if ($entry -is [string] -and $entry -ceq $legacyPluginId) {
                            $legacyEntryRemoved = $true
                        } elseif ($entry -is [string] -and -not [string]::IsNullOrWhiteSpace($entry)) {
                            $enabledIds.Add($entry) | Out-Null
                        }
                    }
                }
            }

            $listChanged = -not $fileExisted -or $legacyEntryRemoved
            foreach ($pluginId in $readyPluginIds) {
                if (-not $enabledIds.Contains($pluginId)) {
                    $enabledIds.Add($pluginId) | Out-Null
                    $listChanged = $true
                }
            }

            if ($listChanged -or $hadBom) {
                $jsonOutput = (ConvertTo-Json -InputObject @($enabledIds.ToArray())) -replace "`r`n", "`n"
                [System.IO.File]::WriteAllText($communityPluginsPath, $jsonOutput + "`n", $utf8NoBom)
                if ($legacyEntryRemoved) {
                    Write-Host 'Removed legacy Smart Connections entry from community-plugins.json.' -ForegroundColor Green
                }
            }
        } catch {
            $communityPluginsError = $true
            Write-Host ("Error updating community-plugins.json (left unchanged): {0}" -f $_.Exception.Message) -ForegroundColor Red
        }
    }
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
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

if ($stignoreCopied) {
    Write-Host 'Copied obsivium/.stignore to clipboard (ready to paste into Syncthing-Fork on Android).' -ForegroundColor Green
}

Write-Host ''
Write-Host 'Remaining manual steps:' -ForegroundColor Cyan
Write-Host '  1. Open obsivium/ in Obsidian (Open folder as vault), start at 00 Home.md, and click Trust author and enable plugins.'
Write-Host '  2. Import web-clipper-inbox.json in Obsidian Web Clipper.'
Write-Host '  3. Place source PDFs in obsivium/90 Attachments/PDFs/ (extracts write to obsivium/50 Library/PDF Extracts/).'
Write-Host '===============================================================' -ForegroundColor Cyan

if ($failedPlugins.Count -gt 0 -or $communityPluginsError -or $legacyCleanupError) {
    exit 1
}

exit 0
