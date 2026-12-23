<#
.SYNOPSIS
  SeySend — Reusable Windows PowerShell manual release workflow.
  Zero GitHub Actions credits. Supports root@<VPS_IP> or non-root SSH with personal keys.
  Preserves existing production directory (/opt/seysend/prod/deploy), Docker volumes,
  Spaces configuration, downloads mount, and all release integrity/signing gates.

.DESCRIPTION
  Actions:
    Check        Verify clean main checkout, exact 40-char SHA, and local release policy tests.
    Attest       Create a Founder-Operated Manual Release Attestation (Option B, independent_pr_review=false).
    Build        Build reproducible linux/amd64 backend + same-origin web archive via WSL2 + Docker Desktop.
    Sign         Create and verify GPG-detached approval.txt / approval.txt.sig for the built archive.
    Upload       Upload signed archive + verifier to a fresh private ~/seysend-<sha> staging folder on VPS.
                 Works for root@<VPS_IP> (/root/seysend-<sha>) and non-root users; NEVER overwrites prod dir.
    Deploy       Display exact verified VPS commands (works for initial & repeatable releases) and open SSH.
    Verify       Verify health, disabled template-management (404), SPA root, and /downloads/version.json.
    Rollback     Launch interactive SSH rollback via reviewed rollback.sh (preserves newer DB/media data).
    MetaReadonly Upload and run the GET-only Meta Graph v26.0 diagnostic against the running API container.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("Check", "Attest", "Build", "Sign", "Upload", "Deploy", "Verify", "Rollback", "MetaReadonly")]
  [string]$Action,

  [ValidateSet("Founder", "Independent")]
  [string]$ApprovalPolicy = "Founder",

  [string]$Sha = "",
  [string]$PreviousSha = "",
  [string]$Operator = $env:USERNAME,
  [string[]]$TestEvidence = @("backend/lab/release.mjs", "backend/lab/release_integrity_test.py", "backend/lab/run.mjs preflight", "backend/lab/run.mjs baseline", "backend/lab/run.mjs test"),
  [string]$VpsHost = "",
  [string]$SshKey = "",
  [string]$Domain = "seysend.seyquantalabs.com",
  [string]$Origin = "",
  [string]$ReleaseRoot = "$env:USERPROFILE\seysend-builds",
  [string]$ReleaseReviewer = "",
  [string]$NodeBase = "",
  [string]$DebianSnapshot = "",
  [string]$GpgFingerprint = "",
  [string]$WslDistro = "",
  [string]$AcceptRiskPhrase = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (git rev-parse --show-toplevel).Trim()
if (-not $RepoRoot) { throw "Run this script inside the SeySend Git repository." }

function Assert-ValidSha([string]$Value) {
  if ($Value -notmatch '^[a-f0-9]{40}$') {
    throw "A full 40-character lowercase Git commit SHA is required (got '$Value')."
  }
}

function Assert-SshParams {
  if (-not $VpsHost) { throw "-VpsHost (e.g. root@203.0.113.10) is required." }
  if (-not $SshKey -or -not (Test-Path -LiteralPath $SshKey)) {
    throw "-SshKey must point to an existing personal SSH private key file."
  }
}

function Get-Sha256Lower([string]$FilePath) {
  return (Get-FileHash -Algorithm SHA256 -LiteralPath $FilePath).Hash.ToLowerInvariant()
}

function Convert-ToWslPath([string]$WinPath) {
  $full = [System.IO.Path]::GetFullPath($WinPath)
  $drive = $full.Substring(0, 1).ToLowerInvariant()
  $rest = $full.Substring(2).Replace('\', '/')
  return "/mnt/$drive$rest"
}

function Resolve-GpgExe {
  $cmd = Get-Command gpg -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @("C:\Program Files\Git\usr\bin\gpg.exe", "C:\Program Files (x86)\GnuPG\bin\gpg.exe")) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  throw "gpg.exe not found in PATH or Git for Windows. Install GnuPG or Git for Windows."
}

function Invoke-WslBash([string]$Script) {
  $args = @()
  if ($WslDistro) { $args += @("-d", $WslDistro) }
  $args += @("bash", "-euo", "pipefail", "-c", $Script)
  & wsl.exe @args
  if ($LASTEXITCODE -ne 0) { throw "WSL command failed with exit code $LASTEXITCODE." }
}

$SshCommonOpts = @("-o", "StrictHostKeyChecking=yes", "-o", "IdentitiesOnly=yes")

switch ($Action) {
  "Check" {
    Push-Location $RepoRoot
    try {
      $branch = (git symbolic-ref HEAD).Trim()
      $head = (git rev-parse HEAD).Trim()
      if (-not $Sha) { $Sha = $head }
      Assert-ValidSha $Sha
      if ($branch -ne "refs/heads/main") { throw "Checkout must be on refs/heads/main (currently $branch)." }
      if ($head -ne $Sha) { throw "HEAD ($head) does not match requested SHA ($Sha)." }
      $dirty = git status --porcelain --untracked-files=all
      if ($dirty) { throw "Working tree is not clean. Commit or stash changes before building a release." }
      if ($PreviousSha) {
        Assert-ValidSha $PreviousSha
        Write-Host "==> Diff stat from $PreviousSha to $Sha"
        git diff --stat $PreviousSha $Sha
      }
      Write-Host "==> Verifier SHA-256:" (Get-Sha256Lower (Join-Path $RepoRoot "deploy\scripts\release_integrity.py"))
      Write-Host "==> Running local release policy and safeguard tests"
      & node (Join-Path $RepoRoot "backend\lab\release.mjs")
      if ($LASTEXITCODE -ne 0) { throw "backend/lab/release.mjs failed." }
      Write-Host "PASS Check completed for clean main commit $Sha"
    } finally {
      Pop-Location
    }
  }

  "Attest" {
    if (-not $Sha) { $Sha = (git rev-parse HEAD).Trim() }
    Assert-ValidSha $Sha
    if (-not $Operator -or $Operator.Trim().Length -lt 2) { throw "-Operator name is required." }
    $requiredPhrase = "I accept solo-operator release risk for SeySend commit $Sha"
    $phrase = $AcceptRiskPhrase
    if (-not $phrase) {
      Write-Host "Option B (Founder-Operated Manual Release Approval — independent_pr_review=false)"
      Write-Host "Type exact risk acceptance phrase:"
      Write-Host "  $requiredPhrase"
      $phrase = Read-Host "Risk acceptance"
    }
    if ($phrase -ne $requiredPhrase) {
      throw "Risk acceptance phrase did not match. Attestation aborted."
    }
    $absOut = [System.IO.Path]::GetFullPath($ReleaseRoot)
    if ($absOut.StartsWith([System.IO.Path]::GetFullPath($RepoRoot) + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "-ReleaseRoot must be outside the Git repository checkout."
    }
    $attDir = Join-Path $absOut "attestations"
    if (-not (Test-Path -LiteralPath $attDir)) { New-Item -ItemType Directory -Path $attDir | Out-Null }
    $attPath = Join-Path $attDir "$Sha.json"
    $doc = [ordered]@{
      policy = "founder_manual"
      independent_pr_review = $false
      commit_sha = $Sha
      operator = $Operator.Trim()
      risk_acceptance = $requiredPhrase
      tests_verified = $true
      test_evidence = @($TestEvidence)
      backup_and_restore_planned = $true
      created_at = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    }
    $json = ($doc | ConvertTo-Json -Depth 4) + "`n"
    [System.IO.File]::WriteAllText($attPath, $json, [System.Text.UTF8Encoding]::new($false))
    Write-Host "PASS Created founder attestation (Option B):" $attPath
    Write-Host "Attestation SHA-256:" (Get-Sha256Lower $attPath)
  }

  "Build" {
    Assert-ValidSha $Sha
    if ($NodeBase -notmatch '^node:22-bookworm-slim@sha256:[a-f0-9]{64}$') {
      throw "-NodeBase must match node:22-bookworm-slim@sha256:<64-hex>."
    }
    if ($DebianSnapshot -notmatch '^[0-9]{8}T[0-9]{6}Z$') {
      throw "-DebianSnapshot must match YYYYMMDDTHHMMSSZ."
    }
    $absOut = [System.IO.Path]::GetFullPath($ReleaseRoot)
    if ($absOut.StartsWith([System.IO.Path]::GetFullPath($RepoRoot) + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "-ReleaseRoot must be outside the Git repository checkout."
    }
    if (-not (Test-Path -LiteralPath $absOut)) { New-Item -ItemType Directory -Path $absOut | Out-Null }

    $wslRepo = Convert-ToWslPath $RepoRoot
    $wslOut = Convert-ToWslPath $absOut
    $policyEnv = ""
    if ($ApprovalPolicy -eq "Founder") {
      $attPath = Join-Path $absOut "attestations\$Sha.json"
      if (-not (Test-Path -LiteralPath $attPath)) {
        throw "Founder attestation not found at $attPath. Run -Action Attest -Sha $Sha first."
      }
      $wslAtt = Convert-ToWslPath $attPath
      $policyEnv = "export APPROVAL_POLICY='founder'`nexport FOUNDER_ATTESTATION='$wslAtt'"
    } else {
      if (-not $ReleaseReviewer) { throw "-ReleaseReviewer is required for Independent (Option A) policy." }
      $policyEnv = "export APPROVAL_POLICY='independent'`nexport RELEASE_REVIEWER='$ReleaseReviewer'"
    }

    Write-Host "==> Building reproducible linux/amd64 backend + same-origin web archive via WSL2 (Policy: $ApprovalPolicy)..."
    $cmd = @"
umask 077
cd '$wslRepo'
$policyEnv
export NODE_BASE='$NodeBase'
export DEBIAN_SNAPSHOT='$DebianSnapshot'
export RELEASE_ROOT='$wslOut'
bash deploy/scripts/prepare-release.sh '$Sha'
"@
    Invoke-WslBash $cmd
    $archive = Join-Path $absOut "$Sha\messenger.tar.gz"
    if (-not (Test-Path -LiteralPath $archive)) { throw "Expected archive not found at $archive" }
    Write-Host "PASS Built unsigned candidate:" $archive
    Write-Host "Archive SHA-256:" (Get-Sha256Lower $archive)
  }

  "Sign" {
    Assert-ValidSha $Sha
    if (-not $GpgFingerprint) { throw "-GpgFingerprint (approver GPG key fingerprint) is required." }
    $gpgExe = Resolve-GpgExe
    $relDir = Join-Path ([System.IO.Path]::GetFullPath($ReleaseRoot)) $Sha
    $archive = Join-Path $relDir "messenger.tar.gz"
    if (-not (Test-Path -LiteralPath $archive)) { throw "Archive not found: $archive" }

    $hash = Get-Sha256Lower $archive
    $approvalPath = Join-Path $relDir "approval.txt"
    $sigPath = Join-Path $relDir "approval.txt.sig"
    if (Test-Path -LiteralPath $sigPath) { Remove-Item -Force -LiteralPath $sigPath }
    [System.IO.File]::WriteAllText($approvalPath, "$Sha $hash`n", [System.Text.UTF8Encoding]::new($false))
    & $gpgExe --batch --yes --local-user $GpgFingerprint --output $sigPath --detach-sign $approvalPath
    if ($LASTEXITCODE -ne 0) { throw "GPG signing failed." }
    & $gpgExe --verify $sigPath $approvalPath
    if ($LASTEXITCODE -ne 0) { throw "GPG verification failed." }
    Write-Host "PASS Signed and verified $approvalPath + $sigPath"
  }

  "Upload" {
    Assert-ValidSha $Sha
    Assert-SshParams
    $relDir = Join-Path ([System.IO.Path]::GetFullPath($ReleaseRoot)) $Sha
    $archive = Join-Path $relDir "messenger.tar.gz"
    $approval = Join-Path $relDir "approval.txt"
    $sig = Join-Path $relDir "approval.txt.sig"
    $verifier = Join-Path $RepoRoot "deploy\scripts\release_integrity.py"
    foreach ($f in @($archive, $approval, $sig, $verifier)) {
      if (-not (Test-Path -LiteralPath $f)) { throw "Missing required upload artifact: $f" }
    }
    $remoteDir = "seysend-$Sha"
    Write-Host "==> Creating private staging folder ~/$remoteDir on $VpsHost (production dir untouched)..."
    & ssh @SshCommonOpts -i $SshKey $VpsHost "mkdir -m700 -p `"`$HOME/$remoteDir`""
    if ($LASTEXITCODE -ne 0) { throw "Failed to create remote staging directory." }
    & scp @SshCommonOpts -i $SshKey $archive $approval $sig $verifier "${VpsHost}:${remoteDir}/"
    if ($LASTEXITCODE -ne 0) { throw "SCP upload failed." }
    Write-Host "PASS Uploaded signed release artifacts to ~/$remoteDir on $VpsHost"
    Write-Host "Verifier SHA-256:" (Get-Sha256Lower $verifier)
    Write-Host "Archive  SHA-256:" (Get-Sha256Lower $archive)
  }

  "Deploy" {
    Assert-ValidSha $Sha
    Assert-SshParams
    Write-Host ""
    Write-Host "=== Verified Production Deployment Checklist (Disabled-Only Rollout) ==="
    Write-Host "Supports initial (/opt/seysend/prod/deploy) and subsequent (/opt/seysend/releases/<prev>/package/deploy) releases."
    Write-Host "Staging upload path    : `$HOME/seysend-$Sha (works for root or non-root SSH)"
    Write-Host "Downloads mount        : /opt/seysend/prod/deploy/downloads -> /srv/downloads:ro"
    Write-Host "Storage driver         : s3 (DigitalOcean Spaces preserved)"
    Write-Host "WA_GRAPH_VERSION       : v26.0 (strictly validated; original env preserved for rollback)"
    Write-Host "Template feature flags : ALL 4 MUST BE false (no template-worker started)"
    Write-Host ""
    Write-Host "On the VPS shell (see deploy/CI.md Sections 3-5):"
    Write-Host "  1. Extract & verify `$HOME/seysend-$Sha into /opt/seysend/releases/$Sha via /etc/seysend/release_integrity.py"
    Write-Host "  2. Detect live working dir: old=`$(docker inspect -f '{{ index .Config.Labels `"com.docker.compose.project.working_dir`" }}' `$(docker ps -q --filter label=com.docker.compose.project=seysend --filter label=com.docker.compose.service=api))"
    Write-Host "  3. Run backup-release.sh $Sha `"`$old`" + encrypted offsite upload + restore rehearsal"
    Write-Host "  4. Prepare /opt/seysend/releases/$Sha/runtime/{.env,backend.env} with WA_GRAPH_VERSION=v26.0 and all 4 TEMPLATE_*_ENABLED=false"
    Write-Host "  5. Execute: cd /opt/seysend/releases/$Sha/package/deploy && bash scripts/deploy.sh $Sha"
    Write-Host ""
    $confirm = Read-Host "Type 'ssh $Sha' to open an interactive SSH session to $VpsHost (anything else exits)"
    if ($confirm -ne "ssh $Sha") {
      Write-Host "Aborted without opening SSH."
      return
    }
    & ssh -t @SshCommonOpts -i $SshKey $VpsHost
  }

  "Verify" {
    $base = if ($Origin) { $Origin.TrimEnd("/") } else { "https://$Domain" }
    Write-Host "==> Checking $base/api/health"
    $health = Invoke-RestMethod -Uri "$base/api/health" -TimeoutSec 15
    if ($health.ok -ne $true) { throw "Health endpoint did not return ok=true" }
    Write-Host "PASS /api/health ok=$($health.ok) dryRun=$($health.dryRun)"

    Write-Host "==> Checking $base/api/template-management is disabled (expect 404)"
    $tmStatus = 0
    try {
      $resp = Invoke-WebRequest -Uri "$base/api/template-management" -UseBasicParsing -TimeoutSec 15
      $tmStatus = [int]$resp.StatusCode
    } catch {
      if ($_.Exception.Response) { $tmStatus = [int]$_.Exception.Response.StatusCode.value__ }
    }
    if ($tmStatus -ne 404) { throw "Expected HTTP 404 on /api/template-management when disabled; got $tmStatus" }
    Write-Host "PASS /api/template-management returned HTTP 404 (disabled)"

    Write-Host "==> Checking SPA root and /downloads/version.json"
    $rootRes = Invoke-WebRequest -Uri "$base/" -UseBasicParsing -TimeoutSec 15
    if ([int]$rootRes.StatusCode -ne 200) { throw "Unexpected status on /: $($rootRes.StatusCode)" }
    $dlRes = Invoke-WebRequest -Uri "$base/downloads/version.json" -UseBasicParsing -TimeoutSec 15
    if ([int]$dlRes.StatusCode -ne 200) { throw "Unexpected status on /downloads/version.json: $($dlRes.StatusCode)" }
    Write-Host "PASS SPA root (200) and /downloads/version.json (200) reachable"
  }

  "Rollback" {
    Assert-ValidSha $Sha
    Assert-SshParams
    Write-Host "Launching interactive SSH rollback for $Sha (preserves newer PostgreSQL/Redis/Spaces data)..."
    & ssh -t @SshCommonOpts -i $SshKey $VpsHost "cd '/opt/seysend/releases/$Sha/package/deploy' && bash scripts/rollback.sh '$Sha'"
    if ($LASTEXITCODE -ne 0) { throw "Rollback command exited with code $LASTEXITCODE." }
  }

  "MetaReadonly" {
    Assert-SshParams
    $probeFile = Join-Path $RepoRoot "deploy\scripts\meta-readonly.cjs"
    if (-not (Test-Path -LiteralPath $probeFile)) { throw "Missing $probeFile" }
    $probeHash = Get-Sha256Lower $probeFile
    Write-Host "==> Uploading deploy/scripts/meta-readonly.cjs (SHA-256: $probeHash)"
    & ssh @SshCommonOpts -i $SshKey $VpsHost "mkdir -m700 -p `"`$HOME/seysend-check`""
    if ($LASTEXITCODE -ne 0) { throw "Failed to create ~/seysend-check on VPS." }
    & scp @SshCommonOpts -i $SshKey $probeFile "${VpsHost}:seysend-check/meta-readonly.cjs"
    if ($LASTEXITCODE -ne 0) { throw "Failed to upload meta-readonly.cjs." }
    $remoteCmd = @"
set -euo pipefail
api=`$(docker ps -q --filter label=com.docker.compose.project=seysend --filter label=com.docker.compose.service=api)
test -n "`$api"
printf '%s  %s\n' '$probeHash' "`$HOME/seysend-check/meta-readonly.cjs" | sha256sum -c -
docker exec -i -e NODE_DEBUG= -e NODE_OPTIONS= -e WA_GRAPH_VERSION=v26.0 "`$api" node --input-type=commonjs - --read-only < "`$HOME/seysend-check/meta-readonly.cjs"
"@
    Write-Host "==> Running GET-only Meta Graph v26.0 check against running API container..."
    & ssh -t @SshCommonOpts -i $SshKey $VpsHost $remoteCmd
    Write-Host "Read-only diagnostic exit code: $LASTEXITCODE (0=complete, 2=incomplete evidence, 1=stop)"
  }
}
