# Malware merge guard

Run without installing dependencies:

```sh
node --test scripts/security/malware-guard.test.cjs
node scripts/security/malware-guard.cjs
```

The `Malware guard` workflow runs on all pull requests and merge queues, with
read-only repository permissions, no persisted checkout credentials, and no npm
install. It checks Git-tracked files for the indicators in the Drips notice:
known markers, suspicious font and setup paths, editor automatic execution,
package launchers, and suspicious config additions. Findings fail the check.
Resolve each finding through review; do not disable the check to merge it.

## PR commenting bot

`malware-bot.yml` runs after the read-only **Malware guard** workflow completes
for a pull request. It posts a single comment as `github-actions[bot]` and
updates that comment on subsequent scans. It also
publishes a **Malware bot** commit status on the scanned PR head SHA. A finding
fails the status; incomplete scans produce an error rather than a pass.

The bot uses `workflow_run`, which loads its workflow from the default branch.
Checkout uses the repository's trusted default branch, never a PR or
upstream-run commit. This avoids the public-repository Actions
policy that blocks `pull_request_target` by default.
It fetches added/modified files as Git blobs through the API, without checking out
PR code, installing packages, or running PR scripts. It uses the automatic
`GITHUB_TOKEN`; no external service, API key or bot account is needed. Only
contents-read, PR-comment-write and commit-status-write permissions are granted.
The scan caps files at 2 MiB each and 50 MiB total, and fails closed at the
3,000-file API boundary. Removed files are skipped. Dependencies are not audited.

The bot resolves the triggering PR from GitHub's run metadata or the commit's
associated PRs when metadata is empty (including fork runs). It verifies the
current open PR's head SHA, head repository, and base repository before scanning,
and checks the head again before publishing the result. Push and merge-queue
guard runs are ignored. A failed guard run still triggers an independent scan;
the bot never trusts upstream artifacts or executes downloaded PR files.

To activate, merge the workflow and bot script together into the default branch,
then open/update a PR or rerun its **Malware guard** workflow. `workflow_run`
requires the new bot workflow to exist on the default branch. Existing startup
failures remain historical; rerunning the old bot definition does not install
this fix. Require **Malware bot** as an additional status
check in the branch ruleset once it has reported a result. Keep **Malware guard**
required for full-tree scanning. The commenting bot handles PR heads, not merge
groups: if a merge queue is enabled, use **Malware guard** as the required queue
check rather than requiring **Malware bot** on merge groups. No
`pull_request_target` policy override is needed. Missing bot runs must never be
treated as a passing status.

For an existing PR without a bot report, after deploying this workflow to the
default branch, open Actions > PR malware bot > Run workflow. Select the default
branch and enter the PR number (for example `1603`). This scans the current open
PR head and posts or updates its comment and status, without running PR code.
The manual run only recovers the bot report; rerun Malware guard separately if
its full-tree check is missing.

Run bot tests locally with:

```sh
node --test scripts/security/malware-bot.test.cjs
```

## Clean PR smoke test

Use a documentation-only PR to verify the successful scan path after the bot
workflow and script have reached the default branch.

1. Commit a harmless documentation change and open a pull request.
2. Wait for **Malware guard** to finish successfully.
3. Confirm that **PR malware bot** runs afterwards.
4. Check for a bot comment reporting **No covered malware indicators found**
   and a successful **Malware bot** status on the PR's latest commit.

A successful local scan checks the content; the PR also verifies GitHub's
workflow trigger, token permissions, comment posting, and commit-status updates.

## Required GitHub setup

After this workflow reaches the default branch and has run once, open repository
Settings > Rules > Rulesets. Create or update an active branch ruleset covering
the default branch and any release branches:

- Require a pull request before merging.
- Require status checks to pass: select **Malware guard**, sourced from GitHub
  Actions. Require branches to be up to date (or use a merge queue).
- Require code-owner approval and dismiss stale approvals on new commits.
- Require approval of the most recent reviewable push.
- Block force pushes and deletion. Keep the bypass list empty, including admins
  if the repository plan/settings support this.

CODEOWNERS assigns the workflow, scanner and ownership rules to
`@Oshioke-Salaki`; confirm this account has write access. Changes to these files
need careful review because PRs can otherwise change their own check. A workflow
file alone does not prevent merging: the active required-check rule is essential.
For organization repositories, a centrally enforced required workflow offers
stronger protection against changes to the repository's own workflow.

## Limits

This is a targeted indicator and heuristic scanner, not a malware-free guarantee.
It does not audit dependency contents, submodule contents, or detect every encoded
or novel payload. Config heuristics can flag legitimate changes for review.
Existing build workflows run separately; this check does not prevent those jobs
from executing PR code. Never give untrusted PR jobs secrets or privileged tokens.
