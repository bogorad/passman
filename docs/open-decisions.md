# Open decisions

The [Passman ADRs](adr/README.md) record the accepted design.

- **Vault PIN verifier.** Set with `passsman-pin set`. `rbw` must be
  unlocked. Reset is `set` again. The operator may revise this. See the
  [native README](../broker/README.md#vault-pin-helper).
- **Dux systemd unit.** Assess whether a dedicated unit should let the broker
  check the Dux peer cgroup. Beads issue `passman-9f0` tracks this work.
- **Sway popup focus.** Verify live on a real desktop that the Dux approval
  popup can receive keyboard focus for PIN entry and approval.
- **Native host installation.** Choose the native host manifest install path.
  The extension ID is fixed: the `key` in the
  [manifest](../extension/packaging/manifest.json) gives the ID
  `gnedknoeakplbcecobhfcackkajkgmfh`.
- **Explorer TOTP.** Decide if the explorer shows TOTP codes. This stays open.
  After a fill, the broker already copies the code to the clipboard (see the
  [host ADR](adr/host-owns-the-vault.md)). Notes and custom
  fields are decided. See the [vault explorer ADR](adr/vault-explorer.md).
- **Explorer editing.** Editing is not in version 1. Decide the model later.
