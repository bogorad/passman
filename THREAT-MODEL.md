# Passman threat model

This model covers the desktop Chrome fill design. See the [host approval
ADR](docs/adr/host-owns-the-vault.md) and the [source status](IMPLEMENTATION-STATUS.md).

## Page and browser

Treat the page as hostile. It controls the form, labels, layout, and event
handlers. It can imitate the field button or trick the user into choosing an
identity in Chrome. A click in Chrome only starts a request. Form detection
uses bounded field metadata and empty or non-empty state.

The broker owns matching. It sends descriptions and selection IDs for the
current site only while `rbw` is unlocked. Descriptions can contain information
the user puts in them. The list has no separate username or password fields.
Keep this metadata in memory for the current site.

The Dux Shell popup is the trusted approval check. It opens from the Passman
icon outside Chrome. It shows the broker's identity description and target site.
Check both before you approve. For a distinct recipient frame origin, show both
origins and require explicit approval of the embedding. The broker cannot
inspect the browser's DOM. It depends on Chrome for browser context and the user
for the decision shown in Dux. A disconnected Dux plugin causes the broker to
refuse the fill.

After approval, the broker reads only the requested values with `rbw`. The
extension holds them for immediate delivery to one document. Keep values, the
PIN, and grants out of persistent browser storage and logs. The page can read the
values after the fill. Passman cannot retract them or guarantee that JavaScript
clears all string copies. The extension leaves form submission to the user.

## Host and PIN

Version 1 trusts all programs of the desktop user. A program of that user can
act as the Dux socket peer and approve requests. Acting as a peer gives it no
PIN from the broker. A same-user program can already read an unlocked `rbw`.
Beads issue `passman-9f0` tracks whether to run Dux in a dedicated systemd unit
so the broker can check its peer cgroup.

Dux sends the separate six-digit vault PIN to the broker when the icon is
yellow. The broker keeps a verifier and enforces a strict attempt limit.
The attempt state persists on disk through restart. A failure to read or
write that state must block verification. Keep the PIN out of native messages
from Chrome. A valid PIN still requires a separate approval for each fill.

PIN authorization expires on suspend, hibernate, or broker restart.
The broker must watch the `logind` sleep signal. A screen lock leaves PIN
authorization in place. The `rbw` agent owns its own lock state and timeout.
See the [vault states and PIN ADR](docs/adr/vault-states-and-pin.md).

## Fill guards

- The [frame registry](src/chrome/frames.ts) and
  [worker](src/extension/background.ts) check sender, tab, frame, document,
  origin, and private context. They deliver values to the prepared document.
  Navigation or disconnect cancels pending work. A fresh context needs fresh approval.
- The [broker](native/broker.go) matches canonical HTTP(S) recipient origins,
  including scheme and port. It binds release to the plan, context, and item
  revision. It consumes the grant before extraction and checks state again.
  Denial or stale authorization stops release.
- The [filler](src/fill/index.ts) rechecks target identity, role, group,
  overwrite baseline, editability, and exposure. It checks again around focus,
  writes, and events. A change can stop the fill after a partial write. A
  distinct-origin frame also requires exposure proof. The current content
  adapter abstains when it cannot supply that proof.
- Reviewed mappings store site-scoped field metadata. They do not grant
  access to an origin or bypass role and exposure checks.

## Current Chrome permissions

The [extension manifest](packaging/manifest.json) requires Chrome 106 or later
and uses split incognito contexts.

| Permission or declaration | Purpose |
| --- | --- |
| HTTP(S) host access and `all_frames` | Detect forms in permitted pages and frames, even with the vault locked. This permits broad page access. |
| `nativeMessaging` | Connect to the fixed `com.kx71.passsman` host. |
| `webNavigation` | Get current frame and document identity and invalidate old context. |
| `activeTab` | Declared for toolbar interaction. |
| `storage` | Keep reviewed mappings. Normal profiles use local storage. Private contexts use session storage. |
| Extension-page CSP | Allow local scripts only. Block objects and base URL changes. |

The package has no web-accessible resources, telemetry, remote rules,
page-world credential bridge, or clipboard fallback.
