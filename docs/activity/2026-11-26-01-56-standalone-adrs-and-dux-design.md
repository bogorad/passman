# Standalone ADRs and Dux Shell fill design

Date: 2026-11-26. Commit: `142844a`.

## Decision

- Passman is a separate project. It owns its decisions. All references to
  the earlier parent project are removed. A later port back is planned.
- Target: Google Chrome on the desktop only. No rooms or workspaces.
  Version 1 is fill only.
- The Chrome extension shows a button in the field and on the toolbar. Both
  show a list of matching item names: `.name` from `rbw get --raw`,
  filtered with `jq .name`. No password.
- The user picks an identity. A Dux Shell popup drops down from the Passman
  icon in the Dux bar. It shows the item name and the site. Every fill needs
  approval there, also with one match.
- The Go broker stays. It owns `rbw`, the vault PIN check, the attempt limit
  and one-use release. Dux is UI only and never holds passwords.
- Icon states: red = `rbw unlocked` non-zero (click runs `rbw unlock`);
  yellow = PIN not given; green = PIN given.
- Separate six-digit vault PIN. It expires only on suspend, hibernate or
  broker restart, not on screen lock.
- Version 1 trusts all programs of the desktop user. A dedicated systemd unit
  for Dux is to be assessed (Beads `passman-9f0`).

## Change

- Replaced five parent ADR extracts with `docs/adr/host-owns-the-vault.md`,
  `vault-states-and-pin.md` and `password-generation.md` (deferred).
- Merged the design document and plan into `DESIGN.md`. Rewrote README,
  knowledge catalog, threat model, implementation status, open decisions and
  component READMEs.
- Deleted parent history, the Firefox plan and the records audit.
- Renamed parent-project names in code and tests. No behavior change.

## Reason

The parent ADR extracts carried unrelated context and conflicted with the new
design. One small set of local ADRs gives one source of truth.

## Open

Dux plugin and Go-to-Dux socket, name-list request and Chrome chooser,
`logind` sleep watch, removal of Zenity and the room bridge, vault-PIN
verifier lifecycle. The current adapter labels items as name plus `(user)` from `rbw list
--raw`; the target label is `.name` only.
