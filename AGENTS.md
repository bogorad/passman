# AGENTS.md

Rules for work in this repository. Start at the [knowledge catalog](knowledge.md).

## No Python

Never use Python in this project: not in code, tests, harnesses, helper
tools, web servers or one-off commands. Use Go (or `go run`), Bash,
TypeScript, or QML with JavaScript.

## ADR content

- An ADR in [docs/adr](docs/adr/README.md) states only the current decision.
- An ADR has no revision history, no dates and no notes on who decided or
  approved.
- A change to an ADR replaces its text in place.
- Hindsight keeps every version of each ADR and the decision history. Run
  `hs adr sync` after a pushed ADR change.
- Activity notes in [docs/activity](docs/activity/) keep the dated change
  record.

## Reading the vault

- Read item data from `rbw` only with `rbw get --raw -- <UUID>`. Parse the
  JSON (Go decoder in the broker, `jq` in shell).
- To list the items, use `rbw list --raw`.
- Never use `rbw get --field=...`, plain `rbw get`, or a direct read of the
  `rbw` cache file content.
- Exception: `rbw code -- <UUID>` computes the one-time code. The broker
  never computes TOTP itself.
- `rbw unlocked`, `rbw unlock`, `rbw lock` and `rbw sync` read no item data. They stay.
- Decode only the fields that the task needs. Clear the reply buffer after
  the decode. Never print or log a value.
- An empty or missing field is a clear result (for example `no-password`),
  not an error of the broker.
- Exception for editing: the edit path reads the full item with
  `rbw item get -- <UUID>` (see [vault-edit](docs/adr/vault-edit.md)).
- The system `rbw` is `rbw-ng`, pinned by the nix-config overlay.

## Writing the vault

- Write only with `rbw item edit -- <UUID>`, the item JSON on stdin. Step 2
  of [vault-edit](docs/adr/vault-edit.md) adds `rbw item create` and
  `rbw item delete -- <UUID>`.
- Never use `rbw add`, `rbw edit`, `rbw remove`, or `rbw generate` with an
  entry name. `rbw generate <length>` with no name makes a password and does
  not write; it is allowed.
- Values go on stdin only, never in argv or the environment.
- Tests write only to a fake `rbw` or to a disposable Vaultwarden container
  with a throwaway account. Never run a write against a real vault, and never
  point a test at `~/.config/rbw` or the real `rbw-agent`.

## Version numbers

The product version is `X.Y.Z` in
[extension/packaging/manifest.json](extension/packaging/manifest.json). Chrome shows it.

- A change adds 1 to Z only. Example: `0.5.0` to `0.5.1`. This applies to
  every change, also a large one.
- Y and X change only when the operator says so.
- One release that is merged and deployed together gets one Z step, not
  one for each commit.
- Change the version in the release commit.
- `dux/plugin.json` has the same version as the product. Change both
  together. `dux/tests/structure.test.cjs` checks this.
- The protocol versions `passsman/9`, `passsman-extension/2` and
  `passman-dux/7` are separate. Change them only when the wire format changes.
