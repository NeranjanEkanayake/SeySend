import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { verifyReview } from "../../.github/scripts/review.mjs";

const repo = process.env.SEYSEND_GITHUB_REPO || "NeranjanEkanayake/SeySend";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export function verifyFounderAttestation(attestation, expectedSha) {
  assert(attestation && typeof attestation === "object" && !Array.isArray(attestation));
  assert.equal(attestation.policy, "founder_manual");
  // Never fabricate or imply independent collaborator PR approval under Option B.
  assert.equal(attestation.independent_pr_review, false);
  assert.match(expectedSha, /^[a-f0-9]{40}$/);
  assert.equal(attestation.commit_sha, expectedSha);
  assert(typeof attestation.operator === "string" && attestation.operator.trim().length >= 2);
  assert.equal(
    attestation.risk_acceptance,
    "I accept solo-operator release risk for SeySend commit " + expectedSha,
  );
  assert.equal(attestation.tests_verified, true);
  assert(
    Array.isArray(attestation.test_evidence) &&
      attestation.test_evidence.length > 0 &&
      attestation.test_evidence.every((item) => typeof item === "string" && item.trim().length > 0),
  );
  assert.equal(attestation.backup_and_restore_planned, true);
  assert(typeof attestation.created_at === "string" && !Number.isNaN(Date.parse(attestation.created_at)));
}

export async function runReleaseReview({ policy, sha, attestationPath, reviewer }) {
  const ref = git("symbolic-ref", "HEAD");
  const head = git("rev-parse", "HEAD");
  assert.equal(ref, "refs/heads/main");
  assert.equal(head, sha);

  if (policy === "founder") {
    assert(attestationPath, "FOUNDER_ATTESTATION file path is required for Option B (founder) policy");
    const stat = lstatSync(attestationPath);
    assert(stat.isFile() && !stat.isSymbolicLink(), "Attestation must be a regular file");
    const parsed = JSON.parse(readFileSync(attestationPath, "utf8"));
    verifyFounderAttestation(parsed, sha);
    console.log(
      "Confirmed founder-operated manual release (Option B, independent_pr_review=false)",
      sha,
      "operator=" + parsed.operator.trim(),
    );
    return;
  }

  assert.equal(policy, "independent", "APPROVAL_POLICY must be 'independent' (Option A) or 'founder' (Option B)");
  await verifyReview(
    {
      repo,
      ref,
      sha: head,
      approved: sha,
      event: "local_release",
      reviewer,
    },
    async (path) =>
      JSON.parse(
        execFileSync("gh", ["api", "--hostname", "github.com", "repos/" + repo + "/" + path], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        }),
      ),
  );
  console.log("Confirmed independently reviewed main commit (Option A)", sha);
}

if (process.argv[1] && process.argv[1].endsWith("review-release.mjs")) {
  await runReleaseReview({
    policy: process.env.APPROVAL_POLICY || "independent",
    sha: process.argv[2],
    attestationPath: process.env.FOUNDER_ATTESTATION,
    reviewer: process.env.RELEASE_REVIEWER,
  });
}
