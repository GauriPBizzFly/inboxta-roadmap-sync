// Reads the source repository's branches and pull requests and brings the GitHub Project up to date.
// Env: GH_TOKEN (classic token: repo + project), SOURCE_REPO (owner/name), PROJECT_OWNER, PROJECT_NUMBER.
// DRY_RUN=1 changes nothing. VERBOSE=1 prints each change (titles stay out of the default output,
// because this repository's Action logs are public).
import { plan } from "./lib.mjs";

const { GH_TOKEN, SOURCE_REPO, PROJECT_OWNER, PROJECT_NUMBER, DRY_RUN, VERBOSE } = process.env;
if (!GH_TOKEN || !SOURCE_REPO || !PROJECT_OWNER || !PROJECT_NUMBER) {
  console.error("Missing GH_TOKEN, SOURCE_REPO, PROJECT_OWNER or PROJECT_NUMBER.");
  process.exit(1);
}
const [repoOwner, repoName] = SOURCE_REPO.split("/");

async function gql(query, variables = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { authorization: `bearer ${GH_TOKEN}`, "content-type": "application/json", "user-agent": "roadmap-sync" },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.errors) return body.data;
    const message = body.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`;
    if (attempt >= 3 || (res.status < 500 && res.status !== 403 && res.status !== 429)) throw new Error(message);
    await new Promise((r) => setTimeout(r, attempt * 5000));
  }
}

async function readProject() {
  const items = [];
  let project, after = null;
  do {
    const data = await gql(
      `query($login:String!,$num:Int!,$after:String){user(login:$login){projectV2(number:$num){id
        fields(first:50){nodes{... on ProjectV2FieldCommon{id name dataType} ... on ProjectV2SingleSelectField{options{id name}}}}
        items(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{id
          content{__typename ... on PullRequest{number} ... on DraftIssue{id}}
          fieldValues(first:20){nodes{__typename
            ... on ProjectV2ItemFieldTextValue{text field{... on ProjectV2FieldCommon{name}}}
            ... on ProjectV2ItemFieldDateValue{date field{... on ProjectV2FieldCommon{name}}}
            ... on ProjectV2ItemFieldSingleSelectValue{name field{... on ProjectV2FieldCommon{name}}}}}}}}}}`,
      { login: PROJECT_OWNER, num: Number(PROJECT_NUMBER), after },
    );
    project = data.user.projectV2;
    for (const n of project.items.nodes) {
      const fields = {};
      for (const v of n.fieldValues.nodes) {
        const name = v.field?.name;
        if (name) fields[name] = v.text ?? v.date ?? v.name;
      }
      const t = n.content?.__typename;
      items.push({
        id: n.id,
        kind: t === "PullRequest" ? "pr" : t === "DraftIssue" ? "draft" : "other",
        prNumber: n.content?.number,
        fields,
      });
    }
    after = project.items.pageInfo.hasNextPage ? project.items.pageInfo.endCursor : null;
  } while (after);
  const fields = Object.fromEntries(project.fields.nodes.filter((f) => f.name).map((f) => [f.name, f]));
  return { id: project.id, fields, items };
}

async function readSource() {
  const head = await gql(
    `query($o:String!,$n:String!){repository(owner:$o,name:$n){defaultBranchRef{name}
      pullRequests(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
        id number title state merged isDraft headRefName createdAt mergedAt author{login}}}}}`,
    { o: repoOwner, n: repoName },
  );
  const defaultBranch = head.repository.defaultBranchRef.name;
  const prs = head.repository.pullRequests.nodes.map((p) => ({ ...p, author: p.author?.login }));
  const branches = [];
  let after = null;
  do {
    const data = await gql(
      `query($o:String!,$n:String!,$base:String!,$after:String){repository(owner:$o,name:$n){
        refs(refPrefix:"refs/heads/",first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{name
          compare(headRef:$base){behindBy}
          associatedPullRequests(first:1){totalCount}
          target{... on Commit{author{user{login} name}}}}}}}`,
      { o: repoOwner, n: repoName, base: defaultBranch, after },
    );
    const refs = data.repository.refs;
    for (const r of refs.nodes) {
      branches.push({
        name: r.name,
        // compare(base = this branch, head = default branch): behindBy = commits on the branch that the default branch lacks.
        ahead: r.compare?.behindBy ?? 0,
        prCount: r.associatedPullRequests.totalCount,
        author: r.target?.author?.user?.login || r.target?.author?.name,
      });
    }
    after = refs.pageInfo.hasNextPage ? refs.pageInfo.endCursor : null;
  } while (after);
  return { defaultBranch, prs, branches };
}

function fieldValue(field, value) {
  if (field.options) {
    const opt = field.options.find((o) => o.name === value);
    if (!opt) throw new Error(`Status option "${value}" is missing on the project`);
    return { singleSelectOptionId: opt.id };
  }
  return field.dataType === "DATE" ? { date: value } : { text: value };
}

async function setFields(project, itemId, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const field = project.fields[name];
    if (!field) throw new Error(`Field "${name}" is missing on the project`);
    await gql(
      `mutation($p:ID!,$i:ID!,$f:ID!,$v:ProjectV2FieldValue!){updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:$v}){clientMutationId}}`,
      { p: project.id, i: itemId, f: field.id, v: fieldValue(field, value) },
    );
  }
}

async function apply(project, op) {
  if (op.op === "set") return setFields(project, op.itemId, op.fields);
  if (op.op === "clear") {
    for (const name of op.fields) {
      await gql(`mutation($p:ID!,$i:ID!,$f:ID!){clearProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f}){clientMutationId}}`,
        { p: project.id, i: op.itemId, f: project.fields[name].id });
    }
    return;
  }
  if (op.op === "delete") {
    return gql(`mutation($p:ID!,$i:ID!){deleteProjectV2Item(input:{projectId:$p,itemId:$i}){deletedItemId}}`, { p: project.id, i: op.itemId });
  }
  if (op.op === "addPr") {
    const d = await gql(`mutation($p:ID!,$c:ID!){addProjectV2ItemById(input:{projectId:$p,contentId:$c}){item{id}}}`, { p: project.id, c: op.contentId });
    return setFields(project, d.addProjectV2ItemById.item.id, op.fields);
  }
  if (op.op === "addDraft") {
    const d = await gql(
      `mutation($p:ID!,$t:String!,$b:String){addProjectV2DraftIssue(input:{projectId:$p,title:$t,body:$b}){projectItem{id}}}`,
      { p: project.id, t: op.title, b: op.body },
    );
    return setFields(project, d.addProjectV2DraftIssue.projectItem.id, op.fields);
  }
  throw new Error(`Unknown operation ${op.op}`);
}

const [project, source] = await Promise.all([readProject(), readSource()]);
const ops = plan(project, source, new Date().toISOString());
const count = (kind) => ops.filter((o) => o.op === kind).length;
console.log(
  `${project.items.length} cards, ${source.branches.length} branches, ${source.prs.length} recent pull requests -> ` +
    `${count("addPr")} PR cards added, ${count("addDraft")} branch cards added, ${count("set")} updated, ${count("delete")} removed, ${count("clear")} reset` +
    (DRY_RUN ? " (dry run)" : ""),
);
for (const op of ops) {
  if (VERBOSE) console.log(JSON.stringify(op));
  if (!DRY_RUN) await apply(project, op);
}
