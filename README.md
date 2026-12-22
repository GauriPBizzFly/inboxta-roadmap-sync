# Roadmap sync

Keeps a GitHub Project board in step with a repository's branches and pull requests, every 10 minutes:

| In the repository | On the board |
| --- | --- |
| New branch with commits, no pull request yet | Card in **In Progress** (title from the branch name) |
| Draft pull request | **In Progress** |
| Pull request opened | **In Review** (the card is the pull request: its title and description) |
| Pull request merged | **Done**, with the merge date |
| Pull request closed without merging | Card removed |
| Branch deleted without a pull request | Its card removed |

Cards added by hand (without a Branch value) are left alone.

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
