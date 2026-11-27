# AGENTS.md

Rules for work in this repository. Start at the [knowledge catalog](knowledge.md).

## Version numbers

The product version is `X.Y.Z` in
[packaging/manifest.json](packaging/manifest.json). Chrome shows it.

- A minor change adds 1 to Z. Example: `0.2.0` to `0.2.1`.
- A significant change adds 1 to Y and sets Z to 0. Example: `0.2.1` to
  `0.3.0`.
- X changes only when the operator decides it.
- Change the version in the same commit as the change that needs it.
- The protocol versions `passsman/4`, `passsman-extension/1` and
  `passman-dux/3` are separate. Change them only when the wire format changes.
