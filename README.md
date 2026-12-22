# Roadmap sync

Keeps a GitHub Project board in step with a repository's branches and pull requests, every 10 minutes:

| In the repository | On the board |
| --- | --- |
| New branch with commits, no pull request yet | **In Progress**: the planned card whose ID is in the branch name, or a new card titled from the branch name |
| Draft pull request | **In Progress** |
| Pull request opened | **In Review** (the card is the pull request: its title and description) |
| Pull request merged | **Done**, with the merge date |
| Pull request closed without merging | Card removed |
| Branch deleted without a pull request | Its card removed |

## Planned work
Add a draft card in **Blocked** or **Ready** with an **ID** (e.g. `SA-112`), and optionally Priority, Phase, Estimate and Waits on. When someone pushes a branch whose name contains the ID (`feat/sa-112-super-admin-levels`), the card moves to **In Progress**. When the pull request is opened, its card takes over the ID, Priority, Phase, Estimate, Waits on and start date, and the planned card is removed. If the branch is deleted or the pull request closed without merging, the planned card goes back to **Ready**.

Draft cards with neither an ID nor a Branch value are left alone.

## Setup
- Secrets: `ROADMAP_TOKEN` (a classic token with the `repo` and `project` scopes, from an account that can read the source repository) and `SOURCE_REPO` (`owner/name`).
- The project (number 1 of this repository's owner) needs a Status field with In Progress, In Review and Done, two date fields (Started, Finished) and two text fields (Branch, Owner).
- Run it by hand from **Actions → roadmap-sync → Run workflow**.

## Locally
```
node --test
GH_TOKEN=... SOURCE_REPO=owner/name PROJECT_OWNER=... PROJECT_NUMBER=1 DRY_RUN=1 VERBOSE=1 node sync.mjs
```
The default output prints counts only, because the logs of this public repository are public.
