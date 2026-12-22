import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, branchTitle, istDate, ownerName, prStatus } from "./lib.mjs";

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
