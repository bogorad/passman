# Wave 1: pick model, Dux socket, sleep watcher

Date: 2026-11-26. Branch: `wave1` (local, not pushed).

## Decision

- The Chrome list gets item names from a new native request
  `native-match`. The reply has `{id, name}` pairs only.
- `native-approve` must carry the `itemId` that the user picked in Chrome.
  The broker refuses an ID that is not in the matches for the frame origin
  (`item-not-found`). The host UI approves that one item. There is no
  account chooser after approval.
- The broker has the server side of the Dux socket, protocol
  `passman-dux/1`: newline JSON, same-UID peer, one active peer, `state`,
  `prompt`, `cancel`, and `answer` messages. A fill with no Dux peer fails
  at once with `dux-unavailable`.
- A `logind` watcher holds a delay inhibitor lock and calls the PIN expiry
  before sleep. A bus failure or a `logind` owner change fails closed.
- New Go dependency: `github.com/godbus/dbus/v5` v5.2.4 (BSD-2-Clause).

## Change

- Go: `native/dux.go`, `native/dux_linux.go`, `native/sleep_linux.go`,
  `native-match` and `itemId` in `protocol.go`, `broker.go`, `approval.go`.
  Item label is `.name` only.
- Fix: `cacheRevision` in `native/rbw.go` refused the real `rbw` 1.15.0 cache
  (mode `0640`). The rule now refuses group write and all other bits only.
  A live test then returned matches with ID, name, and revision.
- Fixture item IDs are accepted only with `Config.FixtureItemIDs`.
- TypeScript: contract for `native-match` and `itemId`, a shared name list in
  the in-field button and the toolbar popup, exact locked, empty, and error
  lines. Manual single-field fill uses the same pick model. Generation and
  capture controls are gone from the version 1 UI.

## Reason

The accepted ADRs need a name pick in Chrome, approval in Dux, and PIN expiry
on sleep. Sonnet workers wrote each slice in its own worktree. The
coordinator audited each diff before the merge.

## Open

- Wiring of Dux socket and sleep watcher into `host.go`. Lock model: the
  broker still locks `rbw` until the PIN; the ADR says yellow means `rbw`
  unlocked.
- Removal of Zenity and the room bridge. Dux plugin.
- Bitwarden URI match types need a `get --raw` index. ADR approval pending.
- Vault explorer in Dux (Beads `passman-na0`). ADR approval pending.
- Browser suite not run. `tests/chromium/native.spec.ts` uses old popup
  controls.
- Docs (README, DESIGN, IMPLEMENTATION-STATUS, native README) not yet updated.
