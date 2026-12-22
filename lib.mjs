// Pure rules of the roadmap sync: given the project's cards and the source repository's
// branches and pull requests, work out what has to change. No network here (see sync.mjs).
//
//   branch with new commits and no pull request -> "In Progress" (the planned card whose ID is in
//                                                  the branch name, or else a new card)
//   draft pull request                          -> "In Progress"
//   open pull request                           -> "In Review"
//   merged pull request                         -> "Done"
//   pull request closed without merging        -> card removed (a planned card goes back to Ready)
//   branch deleted (or merged) without a PR     -> its card removed (a planned card goes back to Ready)
// Planned cards are draft cards with an ID (e.g. "SA-112"), added by hand in Blocked or Ready.
// When the pull request is opened, its card takes over the planned card's ID, Priority, Phase,
// Estimate, Waits on and Started, and the planned card is removed.
// Draft cards with neither an ID nor a Branch are left alone.

export const STATUS = { blocked: "Blocked", ready: "Ready", progress: "In Progress", review: "In Review", done: "Done" };

/** Fields a pull request card takes over from the planned card it replaces. */
export const PLANNED_FIELDS = ["ID", "Priority", "Phase", "Estimate", "Waits on"];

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

/** True when `text` names the task ID as a whole token: "SA-112" matches "feat/sa-112-levels", not "sa-1120". */
export function mentionsId(text, id) {
  if (!text || !id) return false;
  const escaped = id.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[-_ ]/g, "[-_ ]?");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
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
  const byBranch = new Map(); // branch -> draft card linked to it (made by the sync, or a planned card)
  const planned = []; // draft cards with an ID
  for (const item of project.items) {
    if (item.kind === "pr") prItems.set(item.prNumber, item);
    if (item.kind !== "draft") continue;
    if (item.fields.ID) planned.push(item);
    if (item.fields.Branch) byBranch.set(item.fields.Branch, item);
  }
  const handled = new Set(); // draft card ids already removed or reset in this run

  /** The draft card for a branch: linked by Branch, or a planned card whose ID the branch (or PR title) names. */
  const findDraft = (branch, title) =>
    byBranch.get(branch) ||
    planned.find((p) => !handled.has(p.id) && !p.fields.Branch && p.fields.Status !== STATUS.done &&
      (mentionsId(branch, p.fields.ID) || mentionsId(title, p.fields.ID)));

  /** The work on this card stopped without a merge: a planned card goes back to Ready, a sync-made one goes. */
  const release = (card, why) => {
    if (!card || handled.has(card.id)) return;
    handled.add(card.id);
    if (card.fields.ID) {
      ops.push({ op: "set", itemId: card.id, fields: { Status: STATUS.ready }, why });
      ops.push({ op: "clear", itemId: card.id, fields: ["Branch"], why });
    } else {
      ops.push({ op: "delete", itemId: card.id, why });
    }
  };
  const remove = (card, why) => {
    if (!card || handled.has(card.id)) return;
    handled.add(card.id);
    ops.push({ op: "delete", itemId: card.id, why });
  };

  // Pull requests (the most recently updated ones; older ones have not changed).
  const prBranches = new Set();
  for (const pr of source.prs) {
    prBranches.add(pr.headRefName);
    const status = prStatus(pr);
    const item = prItems.get(pr.number);
    // Only an open pull request can pick up a planned card by its ID: old merged ones may mention IDs too.
    const draft = pr.state === "OPEN" ? findDraft(pr.headRefName, pr.title) : byBranch.get(pr.headRefName);
    if (status === null) {
      if (item) ops.push({ op: "delete", itemId: item.id, why: `#${pr.number} closed` });
      release(draft, `#${pr.number} closed`);
      continue;
    }
    const want = { Status: status, Branch: pr.headRefName, Owner: ownerName(pr.author) };
    if (pr.merged && pr.mergedAt) want.Finished = istDate(pr.mergedAt);
    const carried = {};
    if (draft) for (const f of PLANNED_FIELDS) if (draft.fields[f]) carried[f] = draft.fields[f];
    if (item) {
      for (const [f, v] of Object.entries(carried)) if (!item.fields[f]) want[f] = v;
      if (!item.fields.Started) want.Started = draft?.fields.Started || istDate(pr.createdAt);
      const changed = diff(item.fields, want);
      if (Object.keys(changed).length) ops.push({ op: "set", itemId: item.id, fields: changed, why: `#${pr.number}` });
    } else {
      const isNew = pr.state === "OPEN" || (pr.merged && pr.mergedAt && istDate(pr.mergedAt) >= START_DATE);
      if (!isNew) continue;
      Object.assign(want, carried);
      want.Started = draft?.fields.Started || istDate(pr.createdAt);
      ops.push({ op: "addPr", contentId: pr.id, fields: want, why: `#${pr.number}` });
    }
    remove(draft, `#${pr.number} took over`);
  }

  // Branches with work that is not on the default branch yet and no pull request.
  const working = new Set();
  for (const b of source.branches) {
    if (b.name === source.defaultBranch || b.ahead <= 0 || b.prCount > 0 || prBranches.has(b.name)) continue;
    working.add(b.name);
    const draft = findDraft(b.name);
    if (draft && handled.has(draft.id)) continue;
    if (draft && draft.fields.Branch === b.name) continue; // already linked
    if (draft) {
      // A planned card: its work has started.
      const fields = { Status: STATUS.progress, Branch: b.name };
      if (!draft.fields.Started) fields.Started = today;
      if (!draft.fields.Owner && b.author) fields.Owner = ownerName(b.author);
      ops.push({ op: "set", itemId: draft.id, fields, why: `${draft.fields.ID} started on ${b.name}` });
      handled.add(draft.id);
      continue;
    }
    ops.push({
      op: "addDraft",
      title: branchTitle(b.name),
      body: `Branch \`${b.name}\`. The card takes the pull request's title and description once one is opened.`,
      fields: { Status: STATUS.progress, Started: today, Branch: b.name, Owner: ownerName(b.author) },
      why: b.name,
    });
  }
  for (const [branch, card] of byBranch) if (!working.has(branch) && !prBranches.has(branch)) release(card, `${branch} gone`);
  return ops;
}

function diff(have, want) {
  const out = {};
  for (const [k, v] of Object.entries(want)) if (v && have[k] !== v) out[k] = v;
  return out;
}
