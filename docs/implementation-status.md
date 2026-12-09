# Passman implementation status

Source snapshot for 2026-12-09 (version 0.3.1). The [ADRs](adr/README.md) and
[design](design.md) describe the target. This page reports code paths.
Installed behavior needs separate verification. A live test harness on a test
host ran the broker with socket activation, Dux Shell 2.1.2 and Chromium with
the packaged extension. It used a synthetic `rbw` and a fake `logind` (see the
[activity note](activity/2026-12-09-00-39-dux-livetest-harness.md)). The user
service, the socket units and the relay are not installed on a real desktop
yet.

## In the code

| Component | Current behavior |
| --- | --- |
| [Detector](../extension/src/detector/) and [filler](../extension/src/fill/) | Collect bounded field observations, classify forms, prepare a fill without values, and recheck targets during a one-use fill. The filler can abstain or stop after a partial write. |
| [Frame registry and lifecycle](../extension/src/chrome/) | Track tab, frame, document, and origin. Observe DOM and route changes. Invalidate stale work. The current content adapter lacks exposure proof for cross-origin fills. |
| [Site rules and mappings](../extension/src/rules/) | Apply local rules and role language cues. Support reviewed manual mappings. The toolbar has manual field preview, confirmation, and reviewed mapping import. The mappings of a normal profile live in the broker ([`broker-mappings.ts`](../extension/src/extension/broker-mappings.ts), [`mappings.go`](../broker/mappings.go)); old Chrome storage entries move there once ([`mapping-migration.ts`](../extension/src/extension/mapping-migration.ts)). Private contexts keep session storage. |
| [Ask Jev, extension side](../extension/src/jev/) | The toolbar popup shows **Ask Jev** for a frame with no fillable group, or a fillable group with no username field. The content script builds the payload ([`payload.ts`](../extension/src/jev/payload.ts)), the worker sends `native-ask-jev`, and the page gets marks ([`jev-marks.ts`](../extension/src/extension/jev-marks.ts)). The chosen roles become rules ([`roles.ts`](../extension/src/jev/roles.ts)) for this fill. The fill sets `jevRoles` in `native-approve`. After a complete fill the worker saves the rules as mappings. Browser tests use the synthetic host. Not verified against the real service in the browser. |
| [Ask Jev, broker side](../broker/jev.go) | Go `net/http` client of `https://api.typesafe.ai/v1/systemone`: key file read for each request, 10 s timeout, strict answer check, confidence 0.8 (configurable), index and type checks, one fixed-reason log line for a failure. Tested against an `httptest` server. One live check with a synthetic payload was run by the implementer. |
| [Diagnostics](../broker/diag.go) | `diagnostics: true` in the host config makes the extension send `native-diag` events (detection summary plus every group with blockers, context flags, scores and visibility, fill outcome, page changes during a pending fill) and the broker write `diag:` journal lines for each (summary plus `diag: detect-group` per group). Codes and origins only. Off by default. |
| [Extension worker and toolbar popup](../extension/src/extension/) | The toolbar popup draws one list of names ([`matches-ui.ts`](../extension/src/extension/matches-ui.ts)) from the `native-match` reply. The in-field button is removed for now. The worker keeps the vault state from `native-state` ([`native.ts`](../extension/src/extension/native.ts)), updates the badge at once, and tells an open popup. On a one-time code group the popup is in OTP mode: it lists only `hasTotp` items as "Fill one-time code — <name>", with the item of the last login fill in the tab (kept 10 minutes) first. A pick sends `native-approve` with the item ID and the frame URL without the fragment. Every `native-match`, `native-count`, `native-approve`, and `native-release` carries that URL. Manual single-field fill uses the same pick. The popup has no generation, capture, save, or lock controls. The worker keeps the native port open in the normal instance, with a 1 s to 60 s reconnect backoff ([`reconnect.ts`](../extension/src/extension/reconnect.ts)). The incognito instance connects on demand. The worker answers the broker query `native-active-origin-query` ([`active-origin.ts`](../extension/src/extension/active-origin.ts)). |
| [Go broker](../broker/broker.go) and [native protocol](../broker/protocol.go) | Validate framed requests (`passsman/7`) and issue one-use grants bound to the plan, context, and item. `native-match` returns `{id, name, hasTotp}` triples and omits items with neither a username nor a password. `native-state` pushes each vault state change to every session. `native-count` uses the same filter. `native-approve` needs the picked `itemId`, and approves only an ID that matches the frame URL. A fill without a connected Dux fails with `dux-unavailable`. The broker never runs `rbw lock` or `rbw unlock`. It keeps PIN authorization in memory. |
| [`rbw` adapter](../broker/rbw.go), [PIN verifier adapter](../broker/pin.go), and [attempt store](../broker/attempts.go) | Read item metadata with `rbw list --raw`. Build an in-memory match index ([`matchindex.go`](../broker/matchindex.go)) in the background: `rbw list --raw` plus one `rbw get --raw -- <id>` for each Login item with URIs (at most 4 at once; a lookup waits up to 30 s, then `index-building`). The cache file content is never read, only `Lstat`. The index keeps presence flags for TOTP, username and password. Match each saved URI to the frame URL by its Bitwarden match type ([`urimatch.go`](../broker/urimatch.go)). The label is `.name`. Read the username and password of a release, and the explorer password, only with `rbw get --raw -- <id>` ([`rbwLoginDoc`](../broker/rbw.go)). An empty value gives `no-username` or `no-password`. `VaultPIN` invokes a configured verifier with the PIN on standard input. `FileAttempts` persists a retry delay that grows with each failed verification. |
| [Dux socket](../broker/dux.go) | The broker uses `passman-dux/5` on `dux.sock` for `hello`, `settings`, `refresh`, `vault`, `prompt` (with the `totp`, `jev` and `otp` flags), `prompt-result`, `cancel`, `answer`, `notice`, and the explorer and copy messages. One same-UID peer at a time: the newest connection replaces the older one. See the [wire format](../broker/README.md#dux-socket-passman-dux5). |
| [Vault explorer, broker side](../broker/explorer.go) | Serves `explorer-open`, `explorer-close`, `item-details`, `password`, `field` and `copy` on the Dux socket, and answers with `explorer-items`, `copied` or `explorer-error`. Keeps the item list of one explorer session. Asks the extension for the active-tab URL, applies the saved URI match type, and sends the URL origin as the hint. A sensitive copy runs in the broker ([`clipboard.go`](../broker/clipboard.go)). Needs no PIN. |
| [One-time code after a fill](../broker/totp.go) | The match index has a "has TOTP" flag per item (from `.data.totp` of `rbw get --raw`). The approval prompt carries it. The extension sends `native-filled` after a fill. When the item has TOTP and the password handle was written, the broker runs `rbw code -- <id>` ([`RBWBackend.Code`](../broker/rbw.go)), checks 6 to 10 digits, and puts only the code on the clipboard with `wl-copy`. Dux gets the notice `totp-copied`. A failure writes one log line and Dux shows "One-time code not copied." Go tests use a fake `rbw` and a fake clipboard. |
| [One-time code fill](../broker/approval.go) and [release](../broker/broker.go) | A `native-approve` with plan operation `otp` reads the code with `rbw code` at release. A login fill that wrote the password saves one continuation for (session, tab): 120 s, one use, same item, same PIN epoch. Then the broker approves with no Dux prompt and sends the notice `otp-continued`. Otherwise Dux gets a `prompt` with `otp: true`. An item with no TOTP gives `no-totp`. |
| [Dux plugin](../dux/README.md) | `passman-dux/5` client in QML and JavaScript: the vault icon, the approval screen with the PIN field, the prompt result, the notices, and the explorer with the site chip, the details, reveal and copy. Tests: the Node tests of `PassmanProtocol.js` and the structure, and the offscreen QML tests. |
| [Sleep watcher](../broker/sleep_linux.go) | Holds a `logind` delay inhibitor lock and expires PIN authorization on `PrepareForSleep`. PIN approval fails with `sleep-watch-unavailable` until the lock is held, and again if the watcher stops. |
| [Relay](../broker/cmd/passsman-bridge/main.go), [relay peer check](../broker/peer_linux.go), and [host composition](../broker/host.go) | `passsman-bridge` checks that its origin argument equals `extensionOrigin` in `/etc/passsman/native-bridge.json`. It connects to `$XDG_RUNTIME_DIR/passman/native.sock` and copies frames. The broker accepts a relay peer with the same UID and the configured `relayExecutable`. [`passsman-host`](../broker/cmd/passsman-host/main.go) reads `/etc/passsman/host.json` and takes the two sockets from systemd socket activation. |
| [Service and socket templates](../broker/passsman-host.service.in) | `passsman-host.service`, `passsman-native.socket`, and `passsman-dux.socket` as templates. The service has hardening (`ProtectSystem=strict` and `ReadWritePaths`). It is untested. |
| [Pending generation library](../broker/generation.go) and [store](../broker/pending.go) | Implement encrypted pending records, expiry, and save/update transitions. Only synthetic hosts exercise the flow protocol. The real host composition has no generation or save adapter. Generation stays deferred. |
| [Synthetic hosts](../broker/internal/fixturehost/host.go) | `passsman-fixture-host` and `passsman-e2e-shim` act as broker and fake Dux for browser tests. They use fixed names and fixed approval settings, and read no vault. |
| [Nix packaging](../flake.nix) | The flake builds the broker, the Dux plugin and the extension with the stable extension ID. It defines the Home Manager and NixOS modules. |

## Not in the code

- No Zenity dialogs, rooms, desktop-lock watch, or interactive fixture host
  remain. A few comments and the unused `HelperPIN` type in
  [`broker/pin.go`](../broker/pin.go) still use the old desktop-PIN wording.
  A few Go comments still name rooms.
- The `native-flow` generation and capture protocol is still in the Go and
  TypeScript contracts for synthetic tests. No v1 UI uses it.
- The `native-flow` code checks item matches with the frame origin and a `/` path,
  because flow requests carry no frame URL. The real host has no flows.
- The match index build (`rbw get --raw` for each Login item with URIs) is
  tested only with a fake `rbw`.

## Required for the target

- Install the user service and both socket units on a real desktop and test
  them. Check the `ProtectSystem=strict` and `ReadWritePaths` hardening against
  the paths that `rbw` and the verifier need. Check `native.sock` and
  `dux.sock` modes and the relay peer check.
- Pick the native host manifest install path. The extension ID is fixed by
  the `key` in the manifest. See [open decisions](open-decisions.md).
- Package the `dux/` plugin from this repository in nix-config.
- Move the live test harness into [`tests/live/`](../tests/live/README.md).
- Run the browser suite with the packaged UI in desktop Chrome. The suite in
  [`tests/chromium/native.spec.ts`](../extension/tests/chromium/native.spec.ts) uses the
  synthetic hosts and Chromium. Check popup keyboard focus on Sway.
