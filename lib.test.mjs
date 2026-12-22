import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, branchTitle, istDate, ownerName, prStatus, mentionsId } from "./lib.mjs";

const NOW = "2026-12-22T10:00:00Z";
const src = (over = {}) => ({ defaultBranch: "main", prs: [], branches: [], ...over });
const pr = (over = {}) => ({
  id: "PR_1", number: 1, state: "OPEN", merged: false, isDraft: false, headRefName: "feat/x",
  createdAt: "2026-12-20T05:00:00Z", mergedAt: null, author: "AliceBizzFly", ...over,
});

test("helpers", () => {
  assert.equal(branchTitle("feat/smart-sections-3-pane"), "feat: smart sections 3 pane");
  assert.equal(branchTitle("hotfix"), "hotfix");
  assert.equal(istDate("2026-12-21T20:00:00Z"), "2026-12-22"); // after 18:30 UTC it is the next day in India
  assert.equal(ownerName("CarolBizzFly"), "Carol");
  assert.equal(prStatus(pr({ isDraft: true })), "In Progress");
  assert.equal(prStatus(pr()), "In Review");
  assert.equal(prStatus(pr({ state: "MERGED", merged: true })), "Done");
  assert.equal(prStatus(pr({ state: "CLOSED" })), null);
});

test("a new branch with commits and no pull request becomes an In Progress card", () => {
  const ops = plan({ items: [] }, src({ branches: [{ name: "feat/x", ahead: 2, prCount: 0, author: "BobBizzFly" }] }), NOW);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].op, "addDraft");
  assert.deepEqual(ops[0].fields, { Status: "In Progress", Started: "2026-12-22", Branch: "feat/x", Owner: "Bob" });
});

test("main, branches with nothing new and branches with a pull request get no draft", () => {
  const ops = plan({ items: [] }, src({ branches: [
    { name: "main", ahead: 0, prCount: 0 },
    { name: "old", ahead: 0, prCount: 0 },
    { name: "has-pr", ahead: 3, prCount: 1 },
  ] }), NOW);
  assert.deepEqual(ops, []);
});

test("an existing draft card is not added twice", () => {
  const items = [{ id: "D1", kind: "draft", fields: { Branch: "feat/x", Status: "In Progress", Started: "2026-12-21" } }];
  const ops = plan({ items }, src({ branches: [{ name: "feat/x", ahead: 1, prCount: 0 }] }), NOW);
  assert.deepEqual(ops, []);
});

test("opening a pull request replaces the draft and keeps its start date", () => {
  const items = [{ id: "D1", kind: "draft", fields: { Branch: "feat/x", Status: "In Progress", Started: "2026-12-18" } }];
  const ops = plan({ items }, src({ prs: [pr()], branches: [{ name: "feat/x", ahead: 1, prCount: 1 }] }), NOW);
  assert.deepEqual(ops.map((o) => o.op), ["addPr", "delete"]);
  assert.deepEqual(ops[0].fields, { Status: "In Review", Branch: "feat/x", Owner: "Alice", Started: "2026-12-18" });
  assert.equal(ops[1].itemId, "D1");
});

test("a merged pull request moves to Done with its merge date, only the changed fields", () => {
  const items = [{ id: "I1", kind: "pr", prNumber: 1, fields: { Status: "In Review", Branch: "feat/x", Owner: "Alice", Started: "2026-12-20" } }];
  const ops = plan({ items }, src({ prs: [pr({ state: "MERGED", merged: true, mergedAt: "2026-12-22T06:00:00Z" })] }), NOW);
  assert.deepEqual(ops, [{ op: "set", itemId: "I1", fields: { Status: "Done", Finished: "2026-12-22" }, why: "#1" }]);
});

test("nothing to do when the card already matches", () => {
  const items = [{ id: "I1", kind: "pr", prNumber: 1, fields: { Status: "In Review", Branch: "feat/x", Owner: "Alice", Started: "2026-12-20" } }];
  assert.deepEqual(plan({ items }, src({ prs: [pr()] }), NOW), []);
});

test("a pull request closed without merging is removed", () => {
  const items = [{ id: "I1", kind: "pr", prNumber: 1, fields: { Status: "In Review" } }];
  const ops = plan({ items }, src({ prs: [pr({ state: "CLOSED" })] }), NOW);
  assert.deepEqual(ops.map((o) => [o.op, o.itemId]), [["delete", "I1"]]);
});

test("old merged pull requests are not added; recent ones are", () => {
  const old = pr({ id: "PR_9", number: 9, state: "MERGED", merged: true, mergedAt: "2026-11-30T06:00:00Z" });
  const recent = pr({ id: "PR_10", number: 10, state: "MERGED", merged: true, mergedAt: "2026-12-21T06:00:00Z" });
  const ops = plan({ items: [] }, src({ prs: [old, recent] }), NOW);
  assert.deepEqual(ops.map((o) => o.why), ["#10"]);
  assert.equal(ops[0].fields.Status, "Done");
});

test("a draft whose branch was deleted without a pull request is removed; hand-made cards stay", () => {
  const items = [
    { id: "D1", kind: "draft", fields: { Branch: "gone", Status: "In Progress" } },
    { id: "D2", kind: "draft", fields: { Status: "In Progress" } },
  ];
  const ops = plan({ items }, src(), NOW);
  assert.deepEqual(ops.map((o) => [o.op, o.itemId]), [["delete", "D1"]]);
});

test("mentionsId matches the ID as a whole token, any case", () => {
  assert.equal(mentionsId("feat/sa-112-super-admin-levels", "SA-112"), true);
  assert.equal(mentionsId("feat/SA112-levels", "SA-112"), true);
  assert.equal(mentionsId("feat/sa-1120-other", "SA-112"), false);
  assert.equal(mentionsId("feat(SA-112): super admin levels", "SA-112"), true);
  assert.equal(mentionsId("feat/p4d-00-decisions", "P4d-00"), true);
});

const plannedCard = (over = {}) => ({ id: "P1", kind: "draft", fields: { ID: "SA-112", Status: "Ready", Priority: "High", Estimate: "3 days", ...over } });

test("a branch naming a planned card's ID moves that card to In Progress instead of adding a new one", () => {
  const ops = plan({ items: [plannedCard()] }, src({ branches: [{ name: "feat/sa-112-levels", ahead: 1, prCount: 0, author: "BobBizzFly" }] }), NOW);
  assert.deepEqual(ops, [{ op: "set", itemId: "P1", fields: { Status: "In Progress", Branch: "feat/sa-112-levels", Started: "2026-12-22", Owner: "Bob" }, why: "SA-112 started on feat/sa-112-levels" }]);
});

test("a linked planned card is left alone while its branch is being worked on", () => {
  const items = [plannedCard({ Status: "In Progress", Branch: "feat/sa-112-levels", Started: "2026-12-21" })];
  assert.deepEqual(plan({ items }, src({ branches: [{ name: "feat/sa-112-levels", ahead: 3, prCount: 0 }] }), NOW), []);
});

test("the pull request card takes over the planned card's fields", () => {
  const items = [plannedCard({ Status: "In Progress", Branch: "feat/sa-112-levels", Started: "2026-12-19" })];
  const ops = plan({ items }, src({ prs: [pr({ headRefName: "feat/sa-112-levels", title: "feat(SA-112): levels" })] }), NOW);
  assert.deepEqual(ops.map((o) => o.op), ["addPr", "delete"]);
  assert.deepEqual(ops[0].fields, { Status: "In Review", Branch: "feat/sa-112-levels", Owner: "Alice", ID: "SA-112", Priority: "High", Estimate: "3 days", Started: "2026-12-19" });
  assert.equal(ops[1].itemId, "P1");
});

test("a pull request opened before the sync saw its branch still finds the planned card by its title", () => {
  const ops = plan({ items: [plannedCard()] }, src({ prs: [pr({ headRefName: "feat/levels", title: "SA-112 super admin levels" })] }), NOW);
  assert.deepEqual(ops.map((o) => o.op), ["addPr", "delete"]);
  assert.equal(ops[0].fields.ID, "SA-112");
});

test("a planned card goes back to Ready when its branch is deleted without a pull request", () => {
  const items = [plannedCard({ Status: "In Progress", Branch: "feat/sa-112-levels" })];
  const ops = plan({ items }, src(), NOW);
  assert.deepEqual(ops.map((o) => [o.op, o.itemId]), [["set", "P1"], ["clear", "P1"]]);
  assert.deepEqual(ops[0].fields, { Status: "Ready" });
  assert.deepEqual(ops[1].fields, ["Branch"]);
});

test("Blocked and Ready planned cards with no matching branch are not touched", () => {
  const items = [plannedCard(), plannedCard({ id: "P2", ID: "SA-02", Status: "Blocked" })];
  const ops = plan({ items }, src({ branches: [{ name: "feat/other", ahead: 1, prCount: 0 }] }), NOW);
  assert.deepEqual(ops.map((o) => o.op), ["addDraft"]);
});

test("an old merged pull request that mentions a planned ID does not take the planned card", () => {
  const old = pr({ id: "PR_5", number: 5, state: "MERGED", merged: true, mergedAt: "2026-12-16T06:00:00Z", headRefName: "feat/x", title: "feat(SA-112): earlier work" });
  const items = [{ id: "I5", kind: "pr", prNumber: 5, fields: { Status: "Done", Branch: "feat/x", Owner: "Alice", Started: "2026-12-16", Finished: "2026-12-16" } }, plannedCard()];
  assert.deepEqual(plan({ items }, src({ prs: [old] }), NOW), []);
});
