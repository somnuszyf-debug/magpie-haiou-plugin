<#
  Rebuild the plugin from the newest upstream 海鸥工坊 release and install it.

  "Is there a new version?" is answered by hashing the two payloads inside the
  newest executable (payload.pkg and specialist-skills.tar.xz). A README edit
  or a duplicate upload does not look like a release; a real skill change does.

  Usage:
    .\update.ps1                 # check, rebuild, verify, install
    .\update.ps1 -CheckOnly      # exit 10 when a new build exists, 0 when not
    .\update.ps1 -CheckInstalled # is the copy in Magpie's library behind this repo?
    .\update.ps1 -FromExe <path> # use a release you downloaded yourself
    .\update.ps1 -NoInstall      # rebuild and verify, do not touch the library
    .\update.ps1 -FromGit        # install from this repo's git origin (needed for check-plugin)
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$CheckInstalled,
    [switch]$NoInstall,
    [switch]$Force,
    [switch]$FromGit,
    [string]$GitUrl = '',
    [string]$FromExe = '',
    [string]$Agents = 'claude,claude-desktop,codex,dsh,workbuddy',
    [string]$Magpie = '',
    [string]$Source = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Write-Step($text) { Write-Host "== $text" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "   $text" -ForegroundColor Green }
function Write-Warn2($text) { Write-Host "   $text" -ForegroundColor Yellow }

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'node is required' }
$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git) { throw 'git is required to read the upstream repository' }

Push-Location $Source
try {
    if ($CheckOnly) {
        Write-Step 'checking upstream'
        & node 'tools\check-upstream.mjs'
        $code = $LASTEXITCODE
        if ($code -eq 0) { Write-Ok 'already current' }
        elseif ($code -eq 10) { Write-Warn2 'a newer build is available' }
        else { throw "check-upstream failed with exit code $code" }
        if ($CheckInstalled) {
            Write-Step 'checking the copy in the library'
            & node 'tools\check-plugin.mjs'
            if ($LASTEXITCODE -eq 10) { $code = 10 }
            elseif ($LASTEXITCODE -eq 1) { throw 'check-plugin failed' }
        }
        exit $code
    }

    if ($CheckInstalled) {
        Write-Step 'checking the copy in the library'
        & node 'tools\check-plugin.mjs'
        exit $LASTEXITCODE
    }

    if ($FromExe) {
        if (-not (Test-Path -LiteralPath $FromExe)) { throw "no such file: $FromExe" }
        $resolved = (Resolve-Path -LiteralPath $FromExe).Path
        Write-Step "building from $resolved"
        & node 'tools\build.mjs' --exe $resolved
        if ($LASTEXITCODE -ne 0) { throw 'build failed' }
    }
    else {
        Write-Step 'checking upstream'
        & node 'tools\check-upstream.mjs'
        $code = $LASTEXITCODE
        if ($code -eq 1) { throw 'check-upstream failed' }
        if ($code -eq 0 -and -not $Force) {
            Write-Ok 'already current; pass -Force to rebuild anyway'
            exit 0
        }

        Write-Step 'fetching the newest release executable'
        $json = & node 'tools\fetch-upstream.mjs'
        if ($LASTEXITCODE -ne 0) { throw 'fetch-upstream failed' }
        $info = ($json | Select-Object -Last 1) | ConvertFrom-Json
        Write-Ok "$($info.exe) · $($info.bytes) bytes · $($info.sha256.Substring(0, 12))…"

        Write-Step "building from commit $($info.commit.Substring(0, 8))"
        & node 'tools\build.mjs' --from-release --commit $info.commit
        if ($LASTEXITCODE -ne 0) { throw 'build failed' }
    }

    Write-Step 'verifying the rebuilt tree against the executable'
    $exeForVerify = if ($FromExe) { (Resolve-Path -LiteralPath $FromExe).Path } else {
        $cache = if ($env:HAIOU_RELEASE_DIR) { $env:HAIOU_RELEASE_DIR } else { Join-Path $env:LOCALAPPDATA 'haiou-magpie\upstream' }
        (Get-ChildItem -LiteralPath $cache -Filter '*.exe' | Sort-Object Length -Descending | Select-Object -First 1).FullName
    }
    & node 'tools\verify.mjs' --exe $exeForVerify
    if ($LASTEXITCODE -ne 0) { throw 'the rebuilt tree does not match the executable' }

    if ($NoInstall) {
        Write-Step 'done (not installed: -NoInstall)'
        Write-Ok 'run .\install.ps1 to put it in the library'
        exit 0
    }

    Write-Step 'installing'
    $installArgs = @('-Agents', $Agents)
    if ($Force) { $installArgs += '-Force' }
    if ($FromGit) { $installArgs += '-FromGit' }
    if ($GitUrl) { $installArgs += @('-GitUrl', $GitUrl) }
    if ($Magpie) { $installArgs += @('-Magpie', $Magpie) }
    & (Join-Path $Source 'install.ps1') @installArgs
    if ($LASTEXITCODE -ne 0) { throw 'install failed' }

    # install.ps1 stamps every skill with its repository after the import, so
    # the page keeps one heading over all of them; said here so an update that
    # only reinstalled is not mistaken for one that left the groups behind.
    Write-Step 'groups'
    Write-Ok 'every skill is under the repository heading (install.ps1 re-stamps it after each import)'
}
finally { Pop-Location }
