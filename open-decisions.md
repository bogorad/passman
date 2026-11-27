# Open decisions

The [Passman ADRs](docs/adr/README.md) record the accepted design.

- **Vault PIN verifier.** Set with `passsman-pin set`. `rbw` must be
  unlocked. Reset is `set` again. The operator may revise this. See the
  [native README](native/README.md#vault-pin-helper).
- **Dux systemd unit.** Assess whether a dedicated unit should let the broker
  check the Dux peer cgroup. Beads issue `passman-9f0` tracks this work.
- **Sway popup focus.** Verify live that the Dux approval popup can receive
  keyboard focus for PIN entry and approval.
- **Native host installation.** Choose a stable Chrome extension ID and the
  native host manifest install path.
- **Explorer TOTP.** Decide if the explorer shows TOTP codes. This stays open.
  After a fill, the broker already copies the code to the clipboard (see the
  [host ADR](docs/adr/host-owns-the-vault.md)). Notes and custom
  fields are decided. See the [vault explorer ADR](docs/adr/vault-explorer.md).
- **Explorer editing.** Editing is not in version 1. Decide the model later.
- **Default URI match type.** An item URI with no match type uses Base domain,
  as in Bitwarden. Set `defaultUriMatch` in `/etc/passsman/host.json` to
  change it (see the [native README](native/README.md#configuration)).
- **Explorer site hint.** The hint still compares by origin. Decide if it
  follows the match types of the saved URIs. See the
  [vault explorer ADR](docs/adr/vault-explorer.md).
- **`rbw` cache format.** The match index reads `match_type` from an internal
  `rbw` cache format. Decide if a check on each `rbw` upgrade is enough.
  When the format is not known, the broker falls back to `rbw get --raw`.
