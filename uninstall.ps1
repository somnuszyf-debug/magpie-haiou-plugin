<#
  Take the 海鸥工坊 pack back out of Magpie's Library.

  Magpie has no `library plugin rm`, so this removes the plugin entry and its
  skills from library.json, then deletes the folders. Everything goes to a
  backup folder first; nothing is deleted outright.

  Usage:
    .\uninstall.ps1                 # remove the plugin, its skills, restore instructions
    .\uninstall.ps1 -KeepInstructions
    .\uninstall.ps1 -NoSync
    .\uninstall.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$KeepInstructions,
    [switch]$NoSync,
    [string]$Magpie = '',
    [string]$Source = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $Source) {
    $Source = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
}
$Source = (Resolve-Path -LiteralPath $Source).Path

function Write-Step($text) { Write-Host "== $text" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "   $text" -ForegroundColor Green }
function Write-Warn2($text) { Write-Host "   $text" -ForegroundColor Yellow }

function Resolve-Magpie {
    param([string]$Given)
    if ($Given) {
        if (-not (Test-Path -LiteralPath $Given)) { throw "magpie not found: $Given" }
        return (Resolve-Path -LiteralPath $Given).Path
    }
    foreach ($candidate in @(
            'D:\devtool\magpie\magpie.com',
            (Join-Path $env:LOCALAPPDATA 'Programs\magpie\magpie.com'),
            (Join-Path $env:ProgramFiles 'magpie\magpie.com')
        )) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return (Resolve-Path -LiteralPath $candidate).Path }
    }
    $onPath = Get-Command magpie -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
    throw 'magpie CLI not found. Pass -Magpie <path to magpie.com>.'
}

function Invoke-Magpie {
    param([string[]]$Arguments)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $script:MagpieExe @Arguments 2>&1
    }
    finally { $ErrorActionPreference = $previous }
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        $out | ForEach-Object { Write-Host "   $_" -ForegroundColor DarkGray }
        throw "magpie $($Arguments -join ' ') failed with exit code $code"
    }
    return $out
}

$script:MagpieExe = Resolve-Magpie -Given $Magpie
$homeDir = Join-Path $env:USERPROFILE '.config\magpie'
$libDir = Join-Path $homeDir 'library'
$libJson = Join-Path $homeDir 'library.json'
$skillsDir = Join-Path $libDir 'skills'
$instrFile = Join-Path $libDir 'instructions.md'
$pluginName = 'magpie-haiou-plugin'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $homeDir "backups\haiou-uninstall-$stamp"

Write-Step "magpie  $script:MagpieExe"

$record = Get-Content -LiteralPath $libJson -Raw | ConvertFrom-Json
$plugin = @($record.plugins | Where-Object { $_.name -eq $pluginName })
if ($plugin.Count -eq 0) {
    Write-Warn2 "no plugin called $pluginName in the library; nothing to remove"
    return
}
$owned = @($record.skills | Where-Object { $_.PSObject.Properties['bundle'] -and $_.bundle -eq $pluginName })
$ownedMcp = @()
if ($record.PSObject.Properties['mcp']) {
    $ownedMcp = @($record.mcp | Where-Object { $_.PSObject.Properties['bundle'] -and $_.bundle -eq $pluginName })
}
Write-Step "removing $($plugin[0].name) $($plugin[0].version) · $($owned.Count) skills · $($ownedMcp.Count) MCP"

if (-not $PSCmdlet.ShouldProcess($backupRoot, 'move the plugin and its skills into a backup')) {
    Write-Warn2 'dry run: nothing changed'
    return
}

New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $backupRoot 'skills') | Out-Null
Copy-Item -LiteralPath $libJson -Destination (Join-Path $backupRoot 'library.json') -Force
$adoptFile = Join-Path $homeDir 'haiou-rea-adopt.json'
if (Test-Path -LiteralPath $adoptFile) {
    Copy-Item -LiteralPath $adoptFile -Destination (Join-Path $backupRoot 'haiou-rea-adopt.json') -Force
}

$moved = 0
foreach ($skill in $owned) {
    $from = Join-Path $skillsDir $skill.name
    if (Test-Path -LiteralPath $from) {
        Move-Item -LiteralPath $from -Destination (Join-Path $backupRoot "skills\$($skill.name)") -Force
        $moved++
    }
}
# Windows PowerShell 5.1's Join-Path takes only two positional arguments, so
# these are nested rather than given three.
$pluginDir = Join-Path (Join-Path $libDir 'plugins') $pluginName
if (Test-Path -LiteralPath $pluginDir) {
    Move-Item -LiteralPath $pluginDir -Destination (Join-Path $backupRoot 'plugin') -Force
}
$dataDir = Join-Path (Join-Path $libDir 'plugin-data') $pluginName
if (Test-Path -LiteralPath $dataDir) {
    Move-Item -LiteralPath $dataDir -Destination (Join-Path $backupRoot 'plugin-data') -Force
}
Write-Ok "moved $moved skill folders into $backupRoot"

& node (Join-Path $Source 'tools\library-edit.mjs') --lib $libJson --remove-plugin $pluginName | Out-Null
if ($LASTEXITCODE -ne 0) {
    # Put the folders back: leaving them moved with the index unchanged leaves
    # every agent's link dangling, which is worse than a half-run script.
    Write-Warn2 'could not remove the plugin from library.json; putting the folders back'
    if (Test-Path -LiteralPath (Join-Path $backupRoot 'plugin')) {
        Move-Item -LiteralPath (Join-Path $backupRoot 'plugin') -Destination $pluginDir -Force
    }
    if (Test-Path -LiteralPath (Join-Path $backupRoot 'plugin-data')) {
        Move-Item -LiteralPath (Join-Path $backupRoot 'plugin-data') -Destination $dataDir -Force
    }
    foreach ($skill in $owned) {
        $kept = Join-Path (Join-Path $backupRoot 'skills') $skill.name
        if (Test-Path -LiteralPath $kept) {
            Move-Item -LiteralPath $kept -Destination (Join-Path $skillsDir $skill.name) -Force
        }
    }
    throw 'could not remove the plugin from library.json; the library was put back as it was'
}

if (-not $KeepInstructions) {
    $backupsDir = Join-Path $homeDir 'backups'
    $candidate = $null
    if (Test-Path -LiteralPath $backupsDir) {
        # install.ps1 keeps the text that was there before the plugin was ever
        # installed. The dated backups are not a fallback here: they are written
        # by install.ps1, so on a second install the newest one is the plugin's
        # own instructions and restoring it would change nothing.
        $prePlugin = Join-Path $backupsDir 'instructions-before-haiou.md'
        if (Test-Path -LiteralPath $prePlugin) {
            $candidate = Get-Item -LiteralPath $prePlugin
        }
        else {
            # No pre-plugin snapshot: the first dated backup that is not the
            # plugin's own text is the closest thing to "how it was".
            $candidate = Get-ChildItem -LiteralPath $backupsDir -File -Filter 'instructions-*.md' -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -ne 'instructions-before-haiou.md' } |
                Sort-Object Name |
                Where-Object { [IO.File]::ReadAllText($_.FullName) -notmatch '=====\s*BEGIN\s+seagull:' } |
                Select-Object -First 1
        }
    }
    if ($candidate) {
        Write-Step "restoring the shared instructions from $($candidate.FullName)"
        if ($PSCmdlet.ShouldProcess($candidate.FullName, 'restore the shared instructions')) {
            Invoke-Magpie @('library', 'instructions', 'set', $candidate.FullName) | ForEach-Object { Write-Host "   $_" }
        }
    }
    else {
        # Every backup this plugin wrote already contains its own text, so there
        # is no earlier state to restore. Leaving the plugin's instructions in
        # place after uninstalling would keep its persona on every agent, which
        # is the one thing an uninstall must not do.
        Write-Step 'no pre-plugin instructions snapshot; clearing the shared instructions'
        $empty = Join-Path $backupRoot 'instructions.empty.md'
        if ($PSCmdlet.ShouldProcess($instrFile, 'clear the shared instructions')) {
            New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
            [IO.File]::WriteAllText($empty, '')
            Invoke-Magpie @('library', 'instructions', 'set', $empty) | ForEach-Object { Write-Host "   $_" }
            Write-Ok 'the shared instructions are empty again'
            Write-Warn2 'if you had your own instructions before, put them back with:'
            Write-Warn2 '  magpie library instructions set <your file>'
        }
    }
}

if (-not $NoSync) {
    Write-Step 'syncing the library into the agents'
    Invoke-Magpie @('library', 'sync') | ForEach-Object { Write-Host "   $_" }
}

Write-Step 'result'
$after = Get-Content -LiteralPath $libJson -Raw | ConvertFrom-Json
# magpie drops a key entirely when it becomes empty, so read these defensively.
$pluginCount = if ($after.PSObject.Properties['plugins']) { @($after.plugins).Count } else { 0 }
$skillCount = if ($after.PSObject.Properties['skills']) { @($after.skills).Count } else { 0 }
$mcpCount = if ($after.PSObject.Properties['mcp']) { @($after.mcp).Count } else { 0 }
Write-Ok "plugins $pluginCount · skills $skillCount · MCP $mcpCount"
Write-Ok "everything removed is in $backupRoot"
