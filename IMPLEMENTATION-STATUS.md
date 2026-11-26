# Passman implementation status

Source snapshot for 2026-11-26. The [ADRs](docs/adr/README.md) and
[design](DESIGN.md) describe the target. This page reports code paths.
Installed behavior needs separate verification.

## In the code

| Component | Current behavior |
| --- | --- |
| [Detector](src/detector/) and [filler](src/fill/) | Collect bounded field observations, classify forms, prepare a fill without values, and recheck targets during a one-use fill. The filler can abstain or stop after a partial write. |
| [Frame registry and lifecycle](src/chrome/) | Track tab, frame, document, and origin. Observe DOM and route changes. Invalidate stale work. The current content adapter lacks exposure proof for cross-origin fills. |
| [Site rules and mappings](src/rules/) | Apply local rules and role language cues. Support reviewed manual mappings. The toolbar has manual field preview, confirmation, and reviewed mapping import. |
| [Extension worker, popup, and inline button](src/extension/) | Detect forms and start approval. Prepare, approve, revalidate, release, and deliver to the selected document. The popup also has prototype generation, capture, and save controls for synthetic flows. |
| [Go broker](native/broker.go) and [native protocol](native/protocol.go) | Validate framed requests, require host approval, and issue one-use grants. The broker binds grants to the plan, context, and selected item revision. The first approval path checks the PIN before unlocking the backend. |
| [`rbw` adapter](native/rbw.go), [PIN verifier adapter](native/pin.go), and [attempt store](native/attempts.go) | Read matching item metadata and selected fields. Current host labels come from `rbw list --raw` as name plus `(user)`; the target label is `.name` from `rbw get --raw`. `VaultPIN` invokes a configured verifier with the PIN on standard input. `FileAttempts` persists a retry delay that grows with each failed verification. |
| [Pending generation library](native/generation.go) and [store](native/pending.go) | Implement encrypted pending records, expiry, and save/update transitions. Synthetic hosts exercise the flow protocol. The real host composition has no generation or save adapter. Generation stays deferred. |
| [Zenity `HostUI`](native/ui.go) | Prompts for the first PIN and approval, then uses approval dialogs and host-side account selection. Dux will replace this UI. |
| [Room bridge](native/cmd/passsman-bridge/main.go), [peer policy](native/peer_linux.go), and [host composition](native/host.go) | Relay native messages over the current room socket. Validate peer UID, executable, and cgroup. The real composition starts desktop-locked and lacks a session adapter. The target replaces this transport. |
| [Interactive fixture host](native/cmd/passsman-interactive-host/main.go) | Uses Zenity with synthetic credentials and a synthetic PIN. Native stdio supports isolated browser tests. Its optional room socket mode checks peer identity and polls desktop lock records. The target replaces the Zenity UI and this socket. |

## Required for the target

- Add a Dux UI adapter and a Dux Shell plugin. Add the vault icon, its
  red/yellow/green states, and the approval popup below it.
- Add the Go-to-Dux socket protocol for state and approval. Refuse a fill
  immediately if Dux is disconnected. Remove Zenity and the room bridge and
  replace the room-specific peer policy and packaging.
- Add a native request for matching item names and a chooser for both Chrome
  buttons. Send only names (`rbw get --raw` `.name`) and selection IDs. Bind approval to the
  selected ID and recipient origin. Remove deferred actions from the v1 UI.
- Watch the `logind` sleep signal to expire the PIN on suspend or hibernate.
  Clear PIN authorization on broker restart. Remove the desktop-lock watch in
  [`native/internal/fixturehost/socket.go`](native/internal/fixturehost/socket.go)
  and its dependency on the current lock client and supervisor records.
- Remove the desktop-PIN helper and store name guard from
  [`native/pin.go`](native/pin.go). Provide a separate vault-PIN verifier
  with creation, change, and reset.
- Finalize the stable extension ID and native host manifest location. Verify
  popup keyboard focus on Sway. See [open decisions](open-decisions.md).
