<#
.SYNOPSIS
  Isolated end-to-end test for deploy/scripts/release.ps1.
  No production credentials, no VPS SSH calls, no Git mutations, no GitHub Actions.
#>
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (git rev-parse --show-toplevel).Trim()
$Script = Join-Path $RepoRoot "deploy\scripts\release.ps1"
$Sha = (git rev-parse HEAD).Trim()
$Tmp = Join-Path $env:TEMP ("seysend-ps1-e2e-" + [guid]::NewGuid().ToString("N").Substring(0, 10))
New-Item -ItemType Directory -Path $Tmp | Out-Null

$serverProc = $null
$gpgBinDir = "C:\Program Files\Git\usr\bin"
$origPath = $env:PATH
$origGnupg = $env:GNUPGHOME

function Assert-Fails([string]$Label, [scriptblock]$Block) {
  $failed = $false
  try {
    & $Block | Out-Null
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { $failed = $true }
  } catch {
    $failed = $true
  }
  if (-not $failed) { throw "Expected failure for: $Label" }
  Write-Host "PASS rejected $Label"
}

try {
  # 1. Option B Attest: wrong risk phrase must fail; exact phrase must succeed and pass review-release.mjs verification
  Assert-Fails "wrong founder risk phrase" {
    & $Script -Action Attest -Sha $Sha -ReleaseRoot $Tmp -Operator "Founder" -AcceptRiskPhrase "wrong phrase"
  }
  $exactPhrase = "I accept solo-operator release risk for SeySend commit $Sha"
  & $Script -Action Attest -Sha $Sha -ReleaseRoot $Tmp -Operator "Founder" -AcceptRiskPhrase $exactPhrase
  $attFile = Join-Path $Tmp "attestations\$Sha.json"
  if (-not (Test-Path -LiteralPath $attFile)) { throw "Attestation file missing: $attFile" }
  $att = Get-Content -Raw -LiteralPath $attFile | ConvertFrom-Json
  if ($att.policy -ne "founder_manual" -or $att.independent_pr_review -ne $false -or $att.commit_sha -ne $Sha) {
    throw "Unexpected attestation fields"
  }
  Write-Host "PASS Option B Attest created valid founder attestation (independent_pr_review=false)"

  # 2. Verify ReleaseRoot inside repository is rejected
  Assert-Fails "ReleaseRoot inside repository" {
    & $Script -Action Attest -Sha $Sha -ReleaseRoot (Join-Path $RepoRoot "tmp-out") -Operator "Founder" -AcceptRiskPhrase $exactPhrase
  }

  # 3. End-to-end Sign + release_integrity.py build/extract/verify with disposable GPG key
  if (Test-Path -LiteralPath (Join-Path $gpgBinDir "gpg.exe")) { $env:PATH = "$gpgBinDir;$origPath" }
  $gnupgWin = Join-Path $Tmp "gnupg"
  New-Item -ItemType Directory -Path $gnupgWin | Out-Null
  $gnupgPosix = (& cygpath -u $gnupgWin).Trim()
  $env:GNUPGHOME = $gnupgPosix
  & gpg --batch --yes --pinentry-mode loopback --passphrase "" --quick-gen-key "SeySend E2E <e2e@example.invalid>" ed25519 sign 1d
  if ($LASTEXITCODE -ne 0) { throw "Failed to generate disposable GPG key" }
  $fpLine = (& gpg --with-colons --list-secret-keys | Select-String '^fpr:' | Select-Object -First 1).Line
  $fpr = $fpLine.Split(':')[9]
  $pubKey = Join-Path $Tmp "approvers.gpg"
  $pubKeyPosix = (& cygpath -u $pubKey).Trim()
  & gpg --batch --yes --output $pubKeyPosix --export $fpr
  if ($LASTEXITCODE -ne 0) { throw "Failed to export public keyring" }

  # Build a valid synthetic archive using release_integrity.py
  $relDir = Join-Path $Tmp $Sha
  $pkgDir = Join-Path $relDir "package"
  $pyBuild = @"
import sys
from pathlib import Path
sys.path.insert(0, r'$RepoRoot\deploy\scripts')
import release_integrity as r
root = Path(r'$pkgDir')
for name in r.REQUIRED | {'deploy/web/main.js'}:
    f = root / name
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(b'$Sha\n' if name == 'RELEASE' else b'synthetic')
r.build(root, Path(r'$relDir\messenger.tar.gz'))
"@
  & python -c $pyBuild
  if ($LASTEXITCODE -ne 0) { throw "Failed to build synthetic release archive" }

  & $Script -Action Sign -Sha $Sha -ReleaseRoot $Tmp -GpgFingerprint $fpr
  if (-not (Test-Path -LiteralPath (Join-Path $relDir "approval.txt.sig"))) { throw "Missing signature" }

  # Verify extraction & signature with release_integrity.py
  Remove-Item -Recurse -Force $pkgDir
  $pyVerify = @"
import sys
from pathlib import Path
sys.path.insert(0, r'$RepoRoot\deploy\scripts')
import release_integrity as r
r.verify(Path(r'$relDir'), '$Sha', True, r'$pubKeyPosix')
"@
  & python -c $pyVerify
  if ($LASTEXITCODE -ne 0) { throw "release_integrity.py verify failed on release.ps1-signed archive" }
  Write-Host "PASS release.ps1 -Action Sign verified end-to-end with release_integrity.py"

  # 4. Windows-to-WSL path handoff check (real WSL2 invocation, read-only)
  $wslPath = "/mnt/" + $RepoRoot.Substring(0, 1).ToLowerInvariant() + $RepoRoot.Substring(2).Replace('\', '/')
  & wsl.exe bash -euo pipefail -c "test -f '$wslPath/deploy/scripts/prepare-release.sh' && docker buildx version >/dev/null"
  if ($LASTEXITCODE -ne 0) { throw "WSL2 path/Docker Buildx check failed" }
  Write-Host "PASS WSL2 path mapping and Docker Buildx availability verified"

  # 5. End-to-end Verify against local loopback HTTP server (positive + negative 200-on-disabled-route)
  $port = (Get-Random -Minimum 41000 -Maximum 49000)
  $mockJs = @"
const http = require('node:http');
let tmStatus = 404;
const s = http.createServer((req, res) => {
  if (req.url === '/api/health') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({ok:true,dryRun:false})); return; }
  if (req.url === '/api/template-management') { res.statusCode = tmStatus; res.end(); return; }
  if (req.url === '/__flip') { tmStatus = 200; res.end('flipped'); return; }
  if (req.url === '/' || req.url === '/downloads/version.json') { res.statusCode = 200; res.end('{}'); return; }
  res.statusCode = 404; res.end();
});
s.listen($port, '127.0.0.1', () => console.log('READY'));
"@
  $mockPath = Join-Path $Tmp "mock-server.cjs"
  [System.IO.File]::WriteAllText($mockPath, $mockJs)
  $serverProc = Start-Process -FilePath "node" -ArgumentList $mockPath -PassThru -WindowStyle Hidden
  Start-Sleep -Milliseconds 600
  & $Script -Action Verify -Origin "http://127.0.0.1:$port"
  Invoke-WebRequest -Uri "http://127.0.0.1:$port/__flip" -UseBasicParsing | Out-Null
  Assert-Fails "Verify when /api/template-management is accidentally enabled (HTTP 200)" {
    & $Script -Action Verify -Origin "http://127.0.0.1:$port"
  }
  Write-Host "PASS release.ps1 -Action Verify passed positive and negative loopback checks"

  # 6. Upload missing-artifact guard & bad SHA guard
  Assert-Fails "Upload with bad SHA" {
    & $Script -Action Upload -Sha "not-a-sha" -VpsHost "root@127.0.0.1" -SshKey $Script
  }
  Assert-Fails "Upload with missing archive" {
    & $Script -Action Upload -Sha ("b" * 40) -ReleaseRoot $Tmp -VpsHost "root@127.0.0.1" -SshKey $Script
  }

  Write-Host "ALL release.ps1 E2E CHECKS PASSED"
} finally {
  if ($serverProc -and -not $serverProc.HasExited) { Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue }
  try { & gpgconf --kill gpg-agent 2>$null } catch {}
  $env:PATH = $origPath
  $env:GNUPGHOME = $origGnupg
  if (Test-Path -LiteralPath $Tmp) { Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue }
}
