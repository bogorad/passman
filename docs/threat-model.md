# Passman threat model

This model covers the desktop Chrome fill design. See the [host approval
ADR](adr/host-owns-the-vault.md) and the [source status](implementation-status.md).

## Page and browser

Treat the page as hostile. It controls the form, labels, layout, and event
handlers. It can trick the user into choosing an identity in Chrome. A click
in Chrome only starts a request. Form detection
uses bounded field metadata and empty or non-empty state.

The broker owns matching. It sends item names and selection IDs for the
current site only while `rbw` is unlocked. A name shows whatever the user put
in it, for example a username. The list never shows a password.
Keep this metadata in memory for the current site.

Before any click, the extension asks the broker for a count of matching
items for each tab's top frame URL, without the fragment. So the broker sees every
top URL that the user visits, also in private windows. A URL can hold a token in
its path or query. The broker uses it for one request only. It does not log or
store it, and it puts it in no error. The approval and the fill stay bound to the
origin and the document. A page can learn that the user has a saved login for its own origin.
Bitwarden shows the same information. With a Base domain match
type, every subdomain of the registrable domain also sees the item name in the
list. The Dux popup shows the exact host before a fill.

The broker can ask the extension for the URL of the active tab, without its
fragment, as a filter hint for the Dux explorer. The extension sends the URL
and a focus time only. It stores no URL, and it answers `null` for private
windows. The broker applies the saved URI match type, then sends the URL origin
as the Dux filter label. The hint grants nothing.

The Dux Shell popup is the trusted approval check. It opens from the Passman
icon outside Chrome. It shows the item name and target site.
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

## Ask Jev: data that leaves the machine

The toolbar popup has an **Ask Jev** button for a frame that the rules read
badly. A click is the only trigger. Nothing calls Jev on its own. See the
[ADR](adr/ask-jev.md).

On a click, the labels and names of the visible, editable inputs of that frame
(at most 32) go to the broker, and from the broker to Jev (TypeSafe,
`api.typesafe.ai`) over HTTPS. For each input: its index, `type`, `name`, `id`,
`autocomplete`, placeholder, ARIA label, label text and flags, and the container
title and the text of the submit control. Field values, the URL, the site name,
item names and all vault data are not sent. Jev and its operator see these
labels. A page can put anything into its labels, so a label can be a secret or
can name the site. Do not click Ask Jev on a page where its labels are secret.
The research input said not to send labels to an outside service. The ADR accepts
this risk for requests that the user starts.

- The broker holds the API key. It reads the key file for each request, from a
  path in the root-owned host config. The key goes to no log, no error and no
  reply, and never to Chrome. A same-user program can read the key file: version 1
  trusts all programs of the desktop user. The broker service needs network access
  to `api.typesafe.ai` and read access to the key file.
- The page controls the label text and can try to steer the answer. The effect is
  limited: the broker accepts a choice only with a confidence of 0.8 or more and an
  index that it sent. A password choice must be `type=password`. A search, captcha,
  hidden or disabled input never gets a role. The content script checks the page
  again and keeps a role only when its selector finds exactly that element. Then
  the user picks a login and approves it in Dux Shell, which shows the exact site
  and "Field roles from Jev." The worst case is a wrong field on the approved page.
- The "sign-in form" probability is shown. It is not a check.
- The request has a 10 s timeout and is never repeated. One request runs at a
  time. A failure writes one log line with a fixed reason and no payload.
- Saved mappings hold selectors, a fingerprint and roles. They hold no value. A
  mapping grants no access to an account and does not bypass the role and
  exposure checks. The broker keeps them in a private file in its state directory
  (mode 0600, atomic write, bounded size). A same-user program can edit that file.
  A wrong mapping can only change which field of a page gets a value that the user
  approved in Dux Shell.

## Host and PIN

Version 1 trusts all programs of the desktop user. A program of that user can
act as the Dux socket peer and approve requests. The broker checks only that
the Dux socket peer has its UID. Acting as a peer gives it no PIN from the
broker, but it can supply a PIN guess. It can also use the vault explorer,
which needs no PIN and returns any password on request while `rbw` is
unlocked. A same-user program can already read an unlocked `rbw`.
Beads issue `passman-9f0` tracks whether to run Dux in a dedicated systemd unit
so the broker can check its peer cgroup. Version 1 accepts this risk. See the
[vault explorer ADR](adr/vault-explorer.md).

Chrome starts the relay, `passsman-bridge`. The relay checks the extension
origin argument. The broker accepts a relay connection only from its own UID
and the configured relay executable. A program of the same user that runs
that executable passes the check and can send browser requests. It still
cannot give a PIN or an approval through that socket, because browser
requests carry none and only Dux approves.

After a fill of an item with TOTP, the broker runs `rbw code -- <id>` and puts
the current one-time code on the clipboard with `wl-copy --sensitive`. It
clears the code after the `clipboardClear` time that Dux sends. Dux gets only
a notice, never the code. The broker does this only when the extension reports
that the password field was written. In this step the code never goes to
Chrome, and Passman fills no page field with it. Risks that remain:

- The code stays in the clipboard until the clear time. A program of the
  desktop user can read it there, and a clipboard manager may keep it if it
  does not skip values that are marked sensitive.
- A TOTP secret in the same vault as the password makes the two factors into
  one if the vault leaks. Bitwarden allows this too.
- The extension is trusted to report the fill result. A wrong report can only
  cause a code copy or no code copy for an approved item. It cannot select an
  item or a value.
- The broker never keeps the TOTP secret in the match index. The index holds
  only a flag from `rbw get --raw` (the `totp` field is null or not; the
  decoder has no field for the value).
- A failure to read or copy the code is not hidden. The broker writes one log
  line (no code, no item name, no ID) and Dux shows "One-time code not
  copied." There is no silent retry.

A one-time code fill is a separate user action. The user picks "Fill one-time
code" in the toolbar list. The broker reads the code with `rbw code` at
release time and sends it to the approved page like other fill values. It
never sends the TOTP secret. Risks that remain:

- After an approved login fill, one code fill of the same item in the same
  tab within 120 s needs no Dux popup. A page of that tab that matches the
  item can get one code in that time. The password of the same item already
  went to that tab, and the code is valid for a short time only.
- With a Base domain match, this continuation also covers the subdomains of
  the registrable domain. A Host match type in Bitwarden makes it stricter.
- Suspend, hibernate or a broker restart ends the continuation, because it
  needs the same PIN authorization.

In the explorer, a sensitive Copy (password, notes, custom field value) also
runs in the broker with `wl-copy --sensitive` and the same clear time. The
value does not enter Dux. A plain Copy (name, username, URI, folder) runs in
Dux with no clear time.

The explorer also shows the current one-time code. Dux sends `totp` and the
broker runs `rbw code -- <id>`. The reply holds the code, its period and the
seconds left, so the code enters Dux and the Dux window. The broker reads the
period from `data.totp` with `rbw get --raw` and drops the secret at once. The
code is valid for one short period. A process that can read the Dux window can
see the code.

The user can run Sync from Dux. Dux sends `sync`; the broker runs `rbw sync`
with a bounded timeout, drops the match index and builds it again. Sync changes
the vault through `rbw`, so the broker trusts `rbw` and the remote server for
new items and URIs. A failed sync gives `sync-failed` and a locked vault gives
`vault-locked`. The old index is gone, so the next lookup waits for a fresh
build.

The user can edit a Login or Secure Note from Dux. Dux sends `edit-open`; the
broker runs `rbw item get -- <id>` and keeps the full item JSON, password and
TOTP included, in broker memory for that edit session only. The form Dux gets
never holds the password or a hidden field value. A typed password travels
once, on stdin, in `edit-save` through `dux.sock`; the broker holds it as the
new password and writes with `rbw item edit`, the JSON on stdin with the base
revision date. The broker never puts a value in argv or env and clears the
buffers. An edit needs the same approval and PIN rule as a fill. If the item
changed elsewhere, `rbw item edit` fails with `conflict` and the broker keeps
the form. `local_state` means the server took the write, so the broker reports
`saved-with-warning` and never retries. The raw item copy is dropped on cancel,
lock, sleep, disconnect and a new `explorer-open`.

## Vault reads

The broker reads item data from `rbw` only with `rbw get --raw -- <UUID>` and
`rbw list --raw`. It never runs `rbw get --field` or a plain `rbw get`, and it
never reads the content of the `rbw` cache file. Only `rbw code -- <UUID>` is
also allowed, for the one-time code.

- Each reply of `rbw get --raw` holds the password, the TOTP secret, notes and
  history. The broker decodes it into a structure with only the fields it
  needs (username and password for a release; the password, the notes, the
  custom field names or one field value for the explorer; flags and match
  types for the index) and overwrites the reply buffer after the decode. The
  decoded value that must be released is the only copy that stays, and the
  caller clears it. It never logs a value.
- The match index build runs `rbw get --raw` for every Login item with URIs.
  Each password passes through broker memory once for each index build (about
  1,470 items, at most 4 at once, in the background). The index keeps only
  presence flags. Go strings cannot be cleared, so the decoded value of a
  release stays in memory until the garbage collector frees it. The broker
  process is trusted with this, as with the PIN-approved release itself.
- An empty or null username or password is a clear result (`no-username`,
  `no-password`), not a broker error. The code shows no value.

Both sockets are mode `0600` in a `0700` directory under `%t/passman/`. The
service runs with `NoNewPrivileges` and `ProtectSystem=strict`. This hardening
is not tested on a live system yet.

Dux sends the separate six-digit vault PIN to the broker when the icon is
yellow. The broker keeps a verifier and enforces a strict attempt limit.
The attempt state persists on disk through restart. A failure to read or
write that state must block verification. Keep the PIN out of native messages
from Chrome. A valid PIN still requires a separate approval for each fill.

PIN authorization is in broker memory. It expires on suspend, hibernate, or
broker restart. The broker holds a `logind` delay inhibitor lock and watches
the sleep signal. It refuses PIN approval until it holds that lock. A screen
lock leaves PIN authorization in place. The `rbw` agent owns its own lock state and timeout.
See the [vault states and PIN ADR](adr/vault-states-and-pin.md).

## Fill guards

- The [frame registry](../extension/src/chrome/frames.ts) and
  [worker](../extension/src/extension/background.ts) check sender, tab, frame, document,
  origin, and private context. They deliver values to the prepared document.
  Navigation or disconnect cancels pending work. A fresh context needs fresh approval.
- The [broker](../broker/broker.go) matches the frame URL against each saved URI by
  its Bitwarden match type (Base domain, Host, Starts with, Exact, regular
  expression, Never). Both schemes must be `http` or `https`. For Base domain and Host, the schemes
  must be the same, or the saved URI is `http` and the frame is `https`. A
  downgrade never matches. It approves only
  an ID that matches the URL for the frame origin. It binds release to the plan, context, and item
  revision. It consumes the grant before extraction and checks state again.
  Denial or stale authorization stops release.
- The [filler](../extension/src/fill/index.ts) rechecks target identity, role, group,
  overwrite baseline, editability, and exposure. It checks again around focus,
  writes, and events. A change can stop the fill after a partial write. A
  distinct-origin frame also requires exposure proof. The current content
  adapter abstains when it cannot supply that proof.
- Class and style changes do not cancel a fill. The live exposure checks
  before each focus and write reject a target that such a change hides, clips,
  or covers.
- The identifier-only path releases the username with no approval. A page on a
  matching URL in the same tab can get the username. A phishing page on a
  matching URL is the same risk as before. This path releases no password and
  no one-time code; the username comes from the `rbw list --raw` metadata, so
  the release never reads the vault. The popup fills an identifier on a pick.
  Auto-fill is stricter: it needs real login evidence (a login or identity
  word, a `username`/`email`/`webauthn` autocomplete token, or a password
  field), not the lone-identifier and saved-match rule alone. It writes only
  the empty identifier field, at most once for each document, only in the top
  frame or a same-origin frame, and never in a private window. It never writes
  a non-empty field and never fills a password. A newsletter, subscribe,
  search, coupon, promo, contact or comment box is never auto-filled, in any
  supported language.
- Reviewed mappings store site-scoped field metadata. They do not grant
  access to an origin or bypass role and exposure checks.

## Current Chrome permissions

The [extension manifest](../extension/packaging/manifest.json) requires Chrome 106 or later
and uses split incognito contexts.

| Permission or declaration | Purpose |
| --- | --- |
| HTTP(S) host access and `all_frames` | Detect forms in permitted pages and frames, even with the vault locked. This permits broad page access. |
| `nativeMessaging` | Connect to the fixed `com.kx71.passsman` host. |
| `webNavigation` | Get current frame and document identity and invalidate old context. |
| `activeTab` | Declared for toolbar interaction. |
| `storage` | Private contexts keep reviewed mappings in session storage. Normal profiles keep them in the broker. Local storage is read only to move old mappings to the broker, once. |
| Extension-page CSP | Allow local scripts only. Block objects and base URL changes. |

The package has no web-accessible resources, telemetry, remote rules,
page-world credential bridge, or clipboard fallback.
