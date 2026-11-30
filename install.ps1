<#
  Install the 海鸥工坊 skill pack into Magpie's Library.

  Magpie identifies a skill by its directory name. If the library already holds
  a skill with the same name, an import renames the incoming one to
  "<plugin>-<name>", which breaks every "$seagull-*" reference inside the
  upstream AGENTS.md. So this script first proves that any same-named skill
  already in the library is byte-identical to this build, moves those copies to
  a backup folder, and only then imports. Nothing is deleted outright.

  Usage:
    .\install.ps1                       # every agent this computer has, instructions, sync
    .\install.ps1 -Agents codex,claude  # only those agents
    .\install.ps1 -SkillsOnly           # skills and REA MCP only, skip the shared instructions
    .\install.ps1 -NoSync               # import only, do not write into agents
    .\install.ps1 -FromGit              # import from this repo's git origin, not the folder
    .\install.ps1 -FromGit -GitUrl <u>  # …from a specific address
    .\install.ps1 -WhatIf               # show the plan, change nothing

  -FromGit matters for updates. Magpie records the source it imported from; when
  that source is a git address, tools\check-plugin.mjs can tell an installed copy
  whether a newer build has been published, with no configuration. Importing the
  folder records a local path instead, and the check has nothing to compare.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$Agents = '',
    [switch]$SkillsOnly,
    [switch]$NoSync,
    [switch]$FromGit,
    [string]$GitUrl = '',
    [switch]$Force,
    [string]$Magpie = '',
    [string]$Source = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# $PSScriptRoot is not reliably set inside a param default on Windows PowerShell
# 5.1, so resolve it here instead.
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

function Get-MagpieHome {
    $home_ = Join-Path $env:USERPROFILE '.config\magpie'
    if (-not (Test-Path -LiteralPath (Join-Path $home_ 'library.json'))) {
        throw "Magpie's library.json is not at $home_"
    }
    return $home_
}

function Invoke-Magpie {
    param([string[]]$Arguments)
    # Windows PowerShell 5.1 turns a native program's stderr into a terminating
    # error under $ErrorActionPreference='Stop'. magpie writes advice to stderr
    # ("Claude Desktop keeps its instructions in its own settings…") while still
    # succeeding, so judge by exit code only.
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

function Get-TreeFiles {
    param([string]$Root)
    $map = @{}
    Get-ChildItem -LiteralPath $Root -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($Root.Length).TrimStart('\') -replace '\\', '/'
        $map[$rel] = $_.FullName
    }
    return $map
}

function Test-SameTree {
    param([string]$Left, [string]$Right)
    $a = Get-TreeFiles $Left
    $b = Get-TreeFiles $Right
    if ($a.Count -ne $b.Count) { return $false }
    foreach ($key in $a.Keys) {
        if (-not $b.ContainsKey($key)) { return $false }
        $x = [IO.File]::ReadAllBytes($a[$key])
        $y = [IO.File]::ReadAllBytes($b[$key])
        if ($x.Length -ne $y.Length) { return $false }
        for ($i = 0; $i -lt $x.Length; $i++) { if ($x[$i] -ne $y[$i]) { return $false } }
    }
    return $true
}

$script:MagpieExe = Resolve-Magpie -Given $Magpie
$homeDir = Get-MagpieHome
$libDir = Join-Path $homeDir 'library'
$libJson = Join-Path $homeDir 'library.json'
$skillsDir = Join-Path $libDir 'skills'
$pluginName = 'magpie-haiou-plugin'

Write-Step "magpie  $script:MagpieExe"
Write-Step "library $libDir"

if (-not (Test-Path -LiteralPath (Join-Path $Source 'upstream.json'))) {
    throw "no upstream.json in $Source — this is not the plugin folder"
}
$record = Get-Content -LiteralPath (Join-Path $Source 'upstream.json') -Raw | ConvertFrom-Json
$upstreamNames = @($record.skills.PSObject.Properties.Name)
Write-Step "build   $($record.version) | $($upstreamNames.Count) skills | $($record.counts.files) files"

$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) { throw 'node is required (the integrity check and library edits are Node scripts)' }

Write-Step 'verifying the build against upstream.json'
Push-Location $Source
try {
    & node (Join-Path $Source 'tools\verify.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'the skill tree does not match upstream.json; refusing to install' }
}
finally { Pop-Location }

# ---- same-named skills already in the library -------------------------------

$existing = Get-Content -LiteralPath $libJson -Raw | ConvertFrom-Json
$conflicts = @()
foreach ($skill in @($existing.skills)) {
    $bundle = $skill.PSObject.Properties['bundle']
    if ($bundle -and $bundle.Value) { continue }
    if ($upstreamNames -notcontains $skill.name) { continue }
    $conflicts += $skill.name
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $homeDir "backups\haiou-install-$stamp"
$stash = @()

if ($conflicts.Count -gt 0) {
    Write-Step "$($conflicts.Count) skill(s) already in the library with the same name"
    $identical = @()
    $different = @()
    foreach ($name in $conflicts) {
        $inLib = Join-Path $skillsDir $name
        # Windows PowerShell 5.1's Join-Path takes only two positional
        # arguments, so nest the calls instead of passing three.
        $inBuild = Join-Path (Join-Path $Source 'skills') $name
        if (-not (Test-Path -LiteralPath $inLib)) { $different += $name; continue }
        if (Test-SameTree $inLib $inBuild) { $identical += $name } else { $different += $name }
    }
    Write-Ok "byte-identical to this build: $($identical.Count)"
    if ($different.Count -gt 0) {
        Write-Warn2 "differs from this build: $($different.Count)"
        $different | Select-Object -First 10 | ForEach-Object { Write-Warn2 "  $_" }
        if (-not $Force) {
            throw @"
$($different.Count) skill(s) in the library have the same name but different content.
They would keep the plugin's copies from getting the plain names.
Re-run with -Force to move them into $backupRoot and continue.
"@
        }
        $identical += $different
    }
    $stash = $identical
}

if ($stash.Count -gt 0) {
    if ($PSCmdlet.ShouldProcess($backupRoot, "move $($stash.Count) same-named skills out of the library")) {
        New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
        foreach ($name in $stash) {
            $from = Join-Path $skillsDir $name
            if (Test-Path -LiteralPath $from) { Move-Item -LiteralPath $from -Destination (Join-Path $backupRoot $name) -Force }
        }
        $namesFile = Join-Path $backupRoot 'removed-from-library.json.txt'
        [IO.File]::WriteAllLines($namesFile, [string[]]$stash, (New-Object Text.UTF8Encoding($false)))
        & node (Join-Path $Source 'tools\library-edit.mjs') --lib $libJson --remove-skills $namesFile | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'could not take the same-named skills out of library.json' }
        Write-Ok "moved to $backupRoot"
    }
}

# ---- instructions ----------------------------------------------------------

$instrFile = Join-Path $libDir 'instructions.md'
if (-not $SkillsOnly) {
    if (Test-Path -LiteralPath $instrFile) {
        $instrBackup = Join-Path $homeDir "backups\instructions-$stamp.md"
        New-Item -ItemType Directory -Force -Path (Split-Path $instrBackup) | Out-Null
        if ($PSCmdlet.ShouldProcess($instrBackup, 'back up the current shared instructions')) {
            Copy-Item -LiteralPath $instrFile -Destination $instrBackup -Force
            Write-Ok "old instructions saved to $instrBackup"

            # A dated backup is only useful for "what did it look like before this
            # run". Uninstalling needs the text that was there before the plugin
            # was ever installed, which is a different thing: on a second install
            # the newest dated backup already is the plugin's own instructions.
            # So keep one snapshot of the first non-plugin text, and never
            # overwrite it.
            $original = Join-Path $homeDir 'backups\instructions-before-haiou.md'
            $existingText = [IO.File]::ReadAllText($instrFile)
            if ($existingText -notmatch '=====\s*BEGIN\s+seagull:') {
                if (-not (Test-Path -LiteralPath $original)) {
                    Copy-Item -LiteralPath $instrFile -Destination $original -Force
                    Write-Ok "the pre-plugin instructions are kept at $original"
                }
                else {
                    Write-Ok "the pre-plugin instructions are already kept at $original"
                }
            }
        }
    }
}

# ---- REA, the MCP server 海鸥工坊 installs -----------------------------------

# 海鸥's REA integration writes an `rea` MCP server into each client. When this
# computer already has one (made by 海鸥, not by an earlier run of this
# plugin), keep its runtime path and environment for the plugin's launcher and
# take the old entry out, so the plugin's own `rea` can keep that name.
$adoptFile = Join-Path $homeDir 'haiou-rea-adopt.json'
$reaExisting = $null
try {
    $shown = Invoke-Magpie @('library', 'mcp', 'show', 'rea')
    if ($shown) { $reaExisting = ($shown | Out-String | ConvertFrom-Json) }
}
catch { $reaExisting = $null }

if ($reaExisting) {
    $owner = $reaExisting.PSObject.Properties['bundle']
    if (-not $owner -or $owner.Value -ne $pluginName) {
        Write-Step 'taking over the REA MCP server this computer already has'
        $entry = @($reaExisting.args) |
            Where-Object { $_ -match 'rea-agents[\\/]scripts[\\/]rea\.mjs$' } |
            Select-Object -First 1
        $adopt = [ordered]@{ entry = $entry; command = $reaExisting.command; env = $reaExisting.env }
        if ($PSCmdlet.ShouldProcess($adoptFile, 'keep the existing REA runtime for the plugin')) {
            New-Item -ItemType Directory -Force -Path (Split-Path $adoptFile) | Out-Null
            $adopt | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $adoptFile -Encoding UTF8
            Invoke-Magpie @('library', 'mcp', 'rm', 'rea') | ForEach-Object { Write-Ok $_ }
            Write-Ok "existing REA entry saved to $adoptFile"
        }
    }
}

if ($PSCmdlet.ShouldProcess($Source, 'prepare the pinned REA runtime')) {
    Write-Step 'preparing the pinned REA runtime'
    & node (Join-Path $Source 'rea\launcher.mjs') --prepare
    if ($LASTEXITCODE -ne 0) { throw 'could not prepare the REA runtime' }
}

# ---- import ----------------------------------------------------------------

$agentArg = @()
$agentLabel = 'every agent the Library shows'
if ($Agents) {
    $agentArg = @("agents=$Agents")
    $agentLabel = $Agents
}
Write-Step "importing the plugin (agents=$agentLabel)"

$importSource = $Source
if ($FromGit) {
    $gitExe = Get-Command git -ErrorAction SilentlyContinue
    if (-not $gitExe) { throw '-FromGit needs git' }
    if ($GitUrl) { $importSource = $GitUrl }
    else {
        $origin = (& git -C $Source config --get remote.origin.url) 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $origin) {
            if ($WhatIfPreference) {
                Write-Warn2 'no git origin here; -FromGit would stop and ask for -GitUrl'
                $importSource = $Source
            }
            else {
            throw "this folder has no git origin; pass -GitUrl <address>"
            }
        }
        if ($origin) { $importSource = $origin.Trim() }
    }

    # Magpie fetches the address, not this folder, so anything uncommitted here
    # would silently not be installed.
    $dirty = @(& git -C $Source status --porcelain)
    if ($LASTEXITCODE -ne 0) { throw "git status failed in $Source" }
    if ($dirty.Count -gt 0) {
        if (-not $Force -and -not $WhatIfPreference) {
            $why = "$($dirty.Count) file(s) here are not committed, so importing $importSource"
            $why += " would install the committed build, not this folder."
            throw ($why + " Commit and push first, or re-run with -Force to import the address as it stands.")
        }
        Write-Warn2 "importing $importSource although $($dirty.Count) file(s) here are uncommitted"
    }
    Write-Ok "import source $importSource"
}

if ($PSCmdlet.ShouldProcess($importSource, "magpie library plugin import agents=$Agents")) {
    try {
        Invoke-Magpie (@('library', 'plugin', 'import', $importSource) + $agentArg) | ForEach-Object { Write-Host "   $_" }
    }
    catch {
        $why = $_.Exception.Message
        $why += "`nAn agent name that this computer does not have fails the import. "
        $why += "Run .\install.ps1 without -Agents to give it to every agent the Library shows."
        throw $why
    }
}

# ---- one heading over every skill ------------------------------------------

# Magpie draws a group of the user's flat, and only a repository's group keeps
# its parts (assets/plugins/library/client.js: `g.parts = g.mine ? null :
# partsOf(g)`). So each skill is stamped with the repository it came from
# ("from"), and the page draws one heading named after it, split into
# competition / ctf / hunt / offensive / … — its own chips hand the lot to an
# agent at once, each part's chips do the same for that part.
#
# An import writes each skill as {name, agents, bundle}, so this must run after
# every import, which is why it is here and not in the plugin's manifest.
Write-Step 'grouping the skills'
if ($PSCmdlet.ShouldProcess($libJson, "put every $pluginName skill under the repository heading")) {
    & node (Join-Path $Source 'tools\group-skills.mjs') --lib $libJson --plugin $pluginName |
        ForEach-Object { Write-Ok $_ }
    if ($LASTEXITCODE -ne 0) { throw 'could not group the skills in library.json' }
}

if (-not $WhatIfPreference) {
    $afterImport = Get-Content -LiteralPath $libJson -Raw | ConvertFrom-Json
    $reaNow = @($afterImport.mcp | Where-Object {
        $owner = $_.PSObject.Properties['bundle']
        $owner -and $owner.Value -eq $pluginName -and $_.name -eq 'rea'
    })
    if ($reaNow.Count -eq 0) {
        throw "the plugin's rea MCP server did not reach the library under the name rea; .mcp.json was not read or an existing rea entry was not taken over"
    }
    Write-Ok "REA MCP server $($reaNow[0].name) registered for $(@($reaNow[0].agents) -join ', ')"
}

if (-not $SkillsOnly) {
    Write-Step 'setting the shared instructions'
    $combined = Join-Path $Source 'instructions\combined.md'
    if ($PSCmdlet.ShouldProcess($instrFile, 'replace the shared instructions')) {
        Invoke-Magpie @('library', 'instructions', 'set', $combined) | ForEach-Object { Write-Host "   $_" }

        # The agents named on the command line, or, left out, the ones the
        # import just gave the plugin to — read back from the library, so a
        # computer without DeepSeek Harness or WorkBuddy is not asked for them.
        $targets = @()
        if ($Agents) {
            $targets = @($Agents.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        }
        else {
            $justIn = Get-Content -LiteralPath $libJson -Raw | ConvertFrom-Json
            $mine = @($justIn.plugins | Where-Object { $_.name -eq $pluginName })
            if ($mine.Count -gt 0) { $targets = @($mine[0].agents) }
        }
        # Claude Desktop keeps its instructions in its own account settings, so
        # magpie refuses to list it here. The Claude Code tab reads `claude`.
        $skippedDesktop = $targets -contains 'claude-desktop'
        $instrAgents = @($targets | Where-Object { $_ -and $_ -ne 'claude-desktop' })
        if ($skippedDesktop) {
            Write-Warn2 'claude-desktop cannot take shared instructions; it is skipped (its Code tab uses claude)'
        }
        if ($instrAgents.Count -eq 0) {
            Write-Warn2 'no agent can take the shared instructions here; the skills are still installed'
        }
        else {
            Invoke-Magpie @('library', 'instructions', 'agents', ($instrAgents -join ',')) | ForEach-Object { Write-Host "   $_" }
        }
    }
}

if (-not $NoSync) {
    Write-Step 'syncing the library into the agents'
    if ($PSCmdlet.ShouldProcess('every agent', 'magpie library sync')) {
        Invoke-Magpie @('library', 'sync') | ForEach-Object { Write-Host "   $_" }
    }
}

# ---- report ----------------------------------------------------------------

$after = Get-Content -LiteralPath $libJson -Raw | ConvertFrom-Json
$plugin = @($after.plugins | Where-Object { $_.name -eq $pluginName })
$owned = @($after.skills | Where-Object { $_.PSObject.Properties['bundle'] -and $_.bundle -eq $pluginName })
$prefixed = @($owned | Where-Object { $_.name -like "$pluginName-*" })

Write-Step 'result'
if ($plugin.Count -eq 0) { throw "the plugin is not in the library after the import" }
Write-Ok "plugin     $($plugin[0].name) $($plugin[0].version)"
Write-Ok "agents     $($plugin[0].agents -join ',')"
Write-Ok "skills     $($owned.Count) with plain names, $($prefixed.Count) prefixed"
if ($prefixed.Count -gt 0) {
    Write-Warn2 'Some skills came in prefixed, so "$seagull-*" references will not resolve to them.'
    Write-Warn2 "Run .\install.ps1 -Force again, or remove the conflicting skills and re-import."
}
if ($stash.Count -gt 0) { Write-Ok "previous copies kept in $backupRoot" }
