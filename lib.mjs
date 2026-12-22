// Pure rules of the roadmap sync: given the project's cards and the source repository's
// branches and pull requests, work out what has to change. No network here (see sync.mjs).
//
//   branch with new commits and no pull request -> draft card, "In Progress"
//   draft pull request                          -> "In Progress"
//   open pull request                           -> "In Review"
//   merged pull request                         -> "Done"
//   pull request closed without merging        -> card removed
//   branch deleted (or merged) without a PR     -> its draft card removed
// Draft cards without a Branch value were added by hand: the sync never touches them.

export const STATUS = { progress: "In Progress", review: "In Review", done: "Done" };

/** Pull requests merged before this day are history: the sync does not add them. */
export const START_DATE = "2026-12-15";

/** YYYY-MM-DD in India time. */
export function istDate(iso) {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export function ownerName(login) {
  return login ? login.replace(/BizzFly$/i, "") : "";
}

/** "feat/smart-sections-3-pane" -> "feat: smart sections 3 pane" */
export function branchTitle(name) {
  const m = name.match(/^([^/]+)\/(.+)$/);
  const words = (m ? m[2] : name).replace(/[-_/]+/g, " ").trim();
  return m ? `${m[1]}: ${words}` : words;
}

export function prStatus(pr) {
  if (pr.merged) return STATUS.done;
  if (pr.state === "CLOSED") return null;
  return pr.isDraft ? STATUS.progress : STATUS.review;
}

/**
 * @param {{items: Array<{id: string, kind: "pr"|"draft"|"other", prNumber?: number, fields: Record<string,string>}>}} project
 * @param {{prs: Array<object>, branches: Array<{name: string, ahead: number, prCount: number, author?: string}>, defaultBranch: string}} source
 * @param {string} now ISO time of this run
 * @returns {Array<object>} operations, in the order they must run
 */
export function plan(project, source, now) {
  const ops = [];
  const today = istDate(now);
  const prItems = new Map();
  const drafts = new Map(); // branch -> draft card made by the sync
  for (const item of project.items) {
    if (item.kind === "pr") prItems.set(item.prNumber, item);
    else if (item.kind === "draft" && item.fields.Branch) drafts.set(item.fields.Branch, item);
  }
  const removedDrafts = new Set();
  const removeDraft = (branch) => {
    const d = drafts.get(branch);
    if (d && !removedDrafts.has(d.id)) {
      removedDrafts.add(d.id);
      ops.push({ op: "delete", itemId: d.id, why: "draft replaced or branch gone" });
    }
  };

  // Pull requests (the most recently updated ones; older ones have not changed).
  const prBranches = new Set();
  for (const pr of source.prs) {
    prBranches.add(pr.headRefName);
    const status = prStatus(pr);
    const item = prItems.get(pr.number);
    if (status === null) {
      if (item) ops.push({ op: "delete", itemId: item.id, why: `#${pr.number} closed` });
      removeDraft(pr.headRefName);
      continue;
    }
    const want = {
      Status: status,
      Branch: pr.headRefName,
      Owner: ownerName(pr.author),
    };
    if (pr.merged && pr.mergedAt) want.Finished = istDate(pr.mergedAt);
    const draft = drafts.get(pr.headRefName);
    if (item) {
      if (!item.fields.Started) want.Started = draft?.fields.Started || istDate(pr.createdAt);
      const changed = diff(item.fields, want);
      if (Object.keys(changed).length) ops.push({ op: "set", itemId: item.id, fields: changed, why: `#${pr.number}` });
    } else {
      const isNew = pr.state === "OPEN" || (pr.merged && pr.mergedAt && istDate(pr.mergedAt) >= START_DATE);
      if (!isNew) continue;
      want.Started = draft?.fields.Started || istDate(pr.createdAt);
      ops.push({ op: "addPr", contentId: pr.id, fields: want, why: `#${pr.number}` });
    }
    removeDraft(pr.headRefName);
  }

  // Branches with work that is not on the default branch yet and no pull request.
  const working = new Set();
  for (const b of source.branches) {
    if (b.name === source.defaultBranch || b.ahead <= 0 || b.prCount > 0 || prBranches.has(b.name)) continue;
    working.add(b.name);
    if (drafts.has(b.name)) continue;
    ops.push({
      op: "addDraft",
      title: branchTitle(b.name),
      body: `Branch \`${b.name}\`. The card takes the pull request's title and description once one is opened.`,
      fields: { Status: STATUS.progress, Started: today, Branch: b.name, Owner: ownerName(b.author) },
      why: b.name,
    });
  }
  for (const branch of drafts.keys()) if (!working.has(branch)) removeDraft(branch);
  return ops;
}

function diff(have, want) {
  const out = {};
  for (const [k, v] of Object.entries(want)) if (v && have[k] !== v) out[k] = v;
  return out;
}
