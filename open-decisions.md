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
- **Explorer TOTP.** Decide if the explorer shows TOTP codes. Notes and custom
  fields are decided. See the [vault explorer ADR](docs/adr/vault-explorer.md).
- **Explorer editing.** Editing is not in version 1. Decide the model later.
