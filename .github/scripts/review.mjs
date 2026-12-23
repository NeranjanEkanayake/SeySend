import assert from "node:assert/strict";

export async function verifyReview({ repo, ref, sha, approved, event, reviewer }, get) {
  assert(["workflow_dispatch", "local_release"].includes(event));
  assert.equal(ref, "refs/heads/main");
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(sha, approved);
  assert.match(reviewer ?? "", /^[a-z0-9-]+$/i);
  assert.equal((await get("commits/main")).sha, sha);
  const prs = await get("commits/" + sha + "/pulls?per_page=100");
  assert(prs.length < 100);
  const candidates = prs.filter(
    (p) =>
      p.merged_at && p.base.ref === "main" && p.base.repo.full_name === repo && p.merge_commit_sha === sha,
  );
  assert.equal(candidates.length, 1);
  const [pr] = candidates;
  const latest = new Map();
  for (let page = 1; ; page++) {
    assert(page <= 100);
    const reviews = await get("pulls/" + pr.number + "/reviews?per_page=100&page=" + page);
    for (const r of reviews) {
      if (r.user?.type !== "User" || r.user.id === pr.user.id) continue;
      if (
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state) &&
        (latest.get(r.user.id)?.id ?? 0) < r.id
      )
        latest.set(r.user.id, r);
    }
    if (reviews.length < 100) break;
  }
  const current = [...latest.values()];
  assert(!current.some((r) => r.state === "CHANGES_REQUESTED"));
  assert(
    current.some(
      (r) =>
        r.user.login === reviewer &&
        r.state === "APPROVED" &&
        r.commit_id === pr.head.sha &&
        ["COLLABORATOR", "MEMBER", "OWNER"].includes(r.author_association) &&
        Date.parse(r.submitted_at) <= Date.parse(pr.merged_at),
    ),
  );
}
