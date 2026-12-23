import { verifyReview } from "./review.mjs";
const env = process.env;
await verifyReview(
  {
    repo: env.GITHUB_REPOSITORY,
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
    event: env.GITHUB_EVENT_NAME,
    approved: env.APPROVED_SHA,
    reviewer: env.RELEASE_REVIEWER,
  },
  async (path) => {
    const r = await fetch("https://api.github.com/repos/" + env.GITHUB_REPOSITORY + "/" + path, {
      headers: { Authorization: "Bearer " + env.GH_TOKEN, Accept: "application/vnd.github+json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error("Cannot verify release review");
    return r.json();
  },
);
