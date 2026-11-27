# Passman implementation status

Source snapshot for 2026-11-27. The [ADRs](docs/adr/README.md) and
[design](DESIGN.md) describe the target. This page reports code paths.
Installed behavior needs separate verification. No part of the user service,
the socket units, or the relay has been installed or run as a live service.

## In the code

| Component | Current behavior |
| --- | --- |
| [Detector](src/detector/) and [filler](src/fill/) | Collect bounded field observations, classify forms, prepare a fill without values, and recheck targets during a one-use fill. The filler can abstain or stop after a partial write. |
| [Frame registry and lifecycle](src/chrome/) | Track tab, frame, document, and origin. Observe DOM and route changes. Invalidate stale work. The current content adapter lacks exposure proof for cross-origin fills. |
| [Site rules and mappings](src/rules/) | Apply local rules and role language cues. Support reviewed manual mappings. The toolbar has manual field preview, confirmation, and reviewed mapping import. The mappings of a normal profile live in the broker ([`broker-mappings.ts`](src/extension/broker-mappings.ts), [`mappings.go`](native/mappings.go)); old Chrome storage entries move there once ([`mapping-migration.ts`](src/extension/mapping-migration.ts)). Private contexts keep session storage. |
| [Ask Jev, extension side](src/jev/) | The toolbar popup shows **Ask Jev** for a frame with no fillable group, or a fillable group with no username field. The content script builds the payload ([`payload.ts`](src/jev/payload.ts)), the worker sends `native-ask-jev`, and the page gets marks ([`jev-marks.ts`](src/extension/jev-marks.ts)). The chosen roles become rules ([`roles.ts`](src/jev/roles.ts)) for this fill. The fill sets `jevRoles` in `native-approve`. After a complete fill the worker saves the rules as mappings. Browser tests use the synthetic host. Not verified against the real service in the browser. |
| [Ask Jev, broker side](native/jev.go) | Go `net/http` client of `https://api.typesafe.ai/v1/systemone`: key file read for each request, 10 s timeout, strict answer check, confidence 0.8 (configurable), index and type checks, one fixed-reason log line for a failure. Tested against an `httptest` server. One live check with a synthetic payload was run by the implementer. |
| [Diagnostics](native/diag.go) | `diagnostics: true` in the host config makes the extension send `native-diag` events (detection summary, fill outcome, page changes during a pending fill) and the broker write one `diag:` journal line for each. Codes and origins only. Off by default. |
| [Extension worker and toolbar popup](src/extension/) | The toolbar popup draws one list of names ([`matches-ui.ts`](src/extension/matches-ui.ts)) from the `native-match` reply. The in-field button is removed for now. A pick sends `native-approve` with the item ID and the frame URL without the fragment. Every `native-match`, `native-count`, `native-approve`, and `native-release` carries that URL. Manual single-field fill uses the same pick. The popup has no generation, capture, save, or lock controls. The worker keeps the native port open in the normal instance, with a 1 s to 60 s reconnect backoff ([`reconnect.ts`](src/extension/reconnect.ts)). The incognito instance connects on demand. The worker answers the broker query `native-active-origin-query` ([`active-origin.ts`](src/extension/active-origin.ts)). |
| [Go broker](native/broker.go) and [native protocol](native/protocol.go) | Validate framed requests and issue one-use grants bound to the plan, context, and item. `native-match` returns `{id, name}` pairs and omits items with neither a username nor a password. `native-count` uses the same filter. `native-approve` needs the picked `itemId`, and approves only an ID that matches the frame URL. A fill without a connected Dux fails with `dux-unavailable`. The broker never runs `rbw lock` or `rbw unlock`. It keeps PIN authorization in memory. |
| [`rbw` adapter](native/rbw.go), [PIN verifier adapter](native/pin.go), and [attempt store](native/attempts.go) | Read item metadata with `rbw list --raw`. Build an in-memory match index ([`matchindex.go`](native/matchindex.go)) in the background: `rbw list --raw` plus one `rbw get --raw -- <id>` for each Login item with URIs (at most 4 at once; a lookup waits up to 30 s, then `index-building`). The cache file content is never read, only `Lstat`. The index keeps presence flags for TOTP, username and password. Match each saved URI to the frame URL by its Bitwarden match type ([`urimatch.go`](native/urimatch.go)). The label is `.name`. Read the username and password of a release, and the explorer password, only with `rbw get --raw -- <id>` ([`rbwLoginDoc`](native/rbw.go)). An empty value gives `no-username` or `no-password`. `VaultPIN` invokes a configured verifier with the PIN on standard input. `FileAttempts` persists a retry delay that grows with each failed verification. |
| [Dux socket](native/dux.go) | Broker side of `passman-dux/3` on `dux.sock`: `state`, `prompt` (with the `totp` and `jev` flags), `cancel`, `answer`, and the one-time code messages `clipboard-totp` and `totp-failed`. One same-UID peer at a time. See the [wire format](native/README.md#dux-socket-passman-dux3). |
| [Vault explorer, broker side](native/explorer.go) | Serves `explorer-open`, `explorer-items`, `explorer-error`, and `password` on the Dux socket. Asks the extension for the active-tab URL, applies the saved URI match type, and sends the URL origin as the Dux filter label. Needs no PIN. |
| [One-time code after a fill](native/totp.go) | The match index has a "has TOTP" flag per item (from `.data.totp` of `rbw get --raw`). The approval prompt carries it. The extension sends `native-filled` after a fill. When the item has TOTP and the password handle was written, the broker runs `rbw code -- <id>` ([`RBWBackend.Code`](native/rbw.go)), checks 6 to 10 digits, and sends only the code to Dux. Dux copies it and clears it with the explorer clipboard path. A failure writes one log line and Dux shows "One-time code not copied." Tests use a fake `rbw` and a fake Dux. Not verified live. |
| [Sleep watcher](native/sleep_linux.go) | Holds a `logind` delay inhibitor lock and expires PIN authorization on `PrepareForSleep`. PIN approval fails with `sleep-watch-unavailable` until the lock is held, and again if the watcher stops. |
| [Relay](native/cmd/passsman-bridge/main.go), [relay peer check](native/peer_linux.go), and [host composition](native/host.go) | `passsman-bridge` checks that its origin argument equals `extensionOrigin` in `/etc/passsman/native-bridge.json`. It connects to `$XDG_RUNTIME_DIR/passman/native.sock` and copies frames. The broker accepts a relay peer with the same UID and the configured `relayExecutable`. [`passsman-host`](native/cmd/passsman-host/main.go) reads `/etc/passsman/host.json` and takes the two sockets from systemd socket activation. |
| [Service and socket templates](native/passsman-host.service.in) | `passsman-host.service`, `passsman-native.socket`, and `passsman-dux.socket` as templates. The service has hardening (`ProtectSystem=strict` and `ReadWritePaths`). It is untested. |
| [Pending generation library](native/generation.go) and [store](native/pending.go) | Implement encrypted pending records, expiry, and save/update transitions. Only synthetic hosts exercise the flow protocol. The real host composition has no generation or save adapter. Generation stays deferred. |
| [Synthetic hosts](native/internal/fixturehost/host.go) | `passsman-fixture-host` and `passsman-e2e-shim` act as broker and fake Dux for browser tests. They use fixed names and fixed approval settings, and read no vault. |

## Not in the code

- No Zenity dialogs, rooms, desktop-lock watch, or interactive fixture host
  remain. A few comments and the unused `HelperPIN` type in
  [`native/pin.go`](native/pin.go) still use the old desktop-PIN wording.
- The manifest description in [`packaging/manifest.json`](packaging/manifest.json)
  and the native host template still name rooms.
- The `native-flow` generation and capture protocol is still in the Go and
  TypeScript contracts for synthetic tests. No v1 UI uses it.
- The `native-flow` code checks item matches with the frame origin and a `/` path,
  because flow requests carry no frame URL. The real host has no flows.
- The Dux plugin is still required for the live explorer. Its existing
  `passman-dux/3` explorer-items hint field carries the origin label.
- The match index fallback (`rbw get --raw` for each item) is tested only with
  a fake `rbw`. The `rbw` cache format is an internal format of `rbw` 1.15.

## Required for the target

- Write the Dux Shell plugin (the QML side): the vault icon with its
  red/yellow/green states, the approval popup below it, the explorer, and the
  client of the Dux socket.
- Install the user service and both socket units on a real desktop and test
  them. Check the `ProtectSystem=strict` and `ReadWritePaths` hardening against
  the paths that `rbw` and the verifier need. Check `native.sock` and
  `dux.sock` modes and the relay peer check.
- Pick a stable extension ID and the native host manifest install path. See
  [open decisions](open-decisions.md).
- Run the browser suite with the packaged UI in desktop Chrome. The suite in
  [`tests/chromium/native.spec.ts`](tests/chromium/native.spec.ts) uses the
  synthetic hosts and Chromium. Check popup keyboard focus on Sway.
