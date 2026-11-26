# Login count badge and count-gated in-field button

Date: 2026-11-26. Branch: `wave1` (local, not pushed).

## Decision

- The operator approved a passive count, like the Bitwarden badge. This
  replaces the DESIGN rule "Passive detection does no account lookup".
- New native request `native-count`. The reply is a number only, with no names
  and no IDs. Names still come only after a click (`native-match`).
- Toolbar badge per tab: the number (`99+` above 99), nothing for 0, `!` when
  the vault is locked.
- Defaults that the operator did not answer, chosen by the coordinator: the
  in-field button shows only when its frame has a count above 0, or when the
  vault is locked; the count also shows in private windows.

## Change

- Go: `native/count.go`. An origin-to-count index from `rbw list --raw`,
  built again only when the `rbw` cache revision changes, with one build at a
  time. `rbw unlocked` runs on each count. `Revoke` clears the index.
- TS: contract for `native-count`, `src/extension/badge.ts` (debounce, stale
  replies dropped), count-gated button in `content.ts` and `inline.ts`.
- Docs: DESIGN, THREAT-MODEL, native README.

## Reason

The user must see if the vault has a login for the site before a click.

## Open

- `native-match` refuses more than 64 items. The count has no such limit, so
  a site with more than 64 logins shows a number but the list fails.
- The badge is not checked in a real Chrome window by a person.
