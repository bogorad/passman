# Open decisions

The [Passman ADRs](docs/adr/README.md) record the accepted design.

- **Vault PIN verifier.** Define how to create, change, and reset the verifier.
- **Dux systemd unit.** Assess whether a dedicated unit should let the broker
  check the Dux peer cgroup. Beads issue `passman-9f0` tracks this work.
- **Sway popup focus.** Verify live that the Dux approval popup can receive
  keyboard focus for PIN entry and approval.
- **Native host installation.** Choose a stable Chrome extension ID and the
  native host manifest install path.
- **Dux disconnected.** Decide what the Chrome identity list shows when the
  Dux plugin is disconnected. The broker already has a design rule for this
  case. It must refuse fill requests and Chrome must show a clear message.
- **Explorer fields.** Decide if the explorer shows notes, custom fields, and
  TOTP codes. See the [vault explorer ADR](docs/adr/vault-explorer.md).
- **Explorer editing.** Editing is not in version 1. Decide the model later.
