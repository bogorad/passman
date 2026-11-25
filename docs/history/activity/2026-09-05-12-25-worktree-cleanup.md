# Remove one unused merged worktree

The operator requested unused local and GitHub branch/worktree cleanup,
protected Arkenoi's work, and explicitly identified `passsman` as their own
work to retain.

Removed the clean worktree `tmp/paranoid-ngo-agent/update-confirmation-fleet`
and its local branch `codex/update-confirmation-fleet-20260903`. Its tip
`2a237aad890a8a6d05ffad0ba49f016fb2911c90` is an ancestor of `dev`; there were
no tracked changes, untracked files or ignored files in that worktree. Normal
Git removal and merged-branch deletion were used, without force. The commit
remains reachable through `dev` if the branch needs to be recreated.

Retained:

- `dev` and the primary checkout.
- `feat/ark-phone`, locally and on GitHub, under the Arkenoi protection rule
  even though it is merged. No personal branch is inferred disposable from age.
- `passsman`, its worktree and GitHub branch, as explicitly requested. It has
  one commit outside `dev`.
- `codex/hp-iso-refresh-20260904` and its worktree. Three commits remain outside
  `dev` and are not patch-equivalent to its history. An ignored proof log also
  remains in that worktree. The closed publication issue does not make these
  source changes safe to discard.

GitHub had only `dev`, `feat/ark-phone`, and `passsman`; none qualified for
deletion. The existing tracker log changes in the primary checkout were kept.

## Follow-up: ISO work merged

The operator then explicitly requested integration of the ISO branch. Its three
commits were merged into `dev` without conflicts. The five changed files retain
the installer naming, matching download page and existing publication evidence;
this merge did not rebuild or republish the ISO.

The ignored proof log was copied to
`tmp/paranoid-ngo-agent/retained-evidence/hp-iso-refresh-20260904/fetch-withdraw-aa169667-r4.log`
and compared byte for byte before removing the worktree. With the branch tip
now reachable from `dev`, the ISO worktree and local branch were removed using
normal Git commands. The primary checkout and `passsman` remain; the phone
branch remains protected.
