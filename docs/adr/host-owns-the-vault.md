# Host owns the vault; Dux Shell confirms each fill

## Status

Accepted.

## Decision

Passman fills logins in Google Chrome on the desktop. It has three parts:

- **Chrome extension.** It finds login forms. The toolbar button shows a
  list of the identities that match the site. The toolbar button is the
  only Passman button. There is no button in the input field. The list
  hides items that have neither a username nor a password (for example
  passkey-only items; passkey support is for a later version). Each row
  shows the item name exactly as `rbw` returns it: the `.name` field of
  `rbw list --raw`. Passman does not add, hide or remove anything in the
  name. The list never shows a password. Before a click, the toolbar badge
  shows the number of items that match the tab (`native-count`). The broker
  sends only a number, with no names and no IDs. The badge shows `99+` above
  99, nothing for 0, and `!` when the vault is locked. Names come only after
  a click (`native-match`).
- **Host broker (Go).** It owns everything secret: `rbw`, matching, the vault
  PIN check, the attempt limit, approval and one-use release. It runs as a
  systemd user service. It listens on two local sockets: one for the
  native-messaging relay and one for the Dux plugin.
- **Native-messaging relay.** Chrome starts this small program for the
  extension. It checks the extension origin and copies bounded frames to the
  broker socket. It has no vault, PIN or matching logic.

### Matching

The broker keeps a match index in memory. For each item it holds the ID,
name, username, folder, custom field names, flags that tell if the item
has a username, a password and TOTP, and each saved URI with its Bitwarden
match type. The index never holds a password, notes, a TOTP secret, a
passkey or a custom field value.

**Vault reads.** The broker reads item data
from `rbw` only with `rbw get --raw -- <UUID>`. It never uses
`rbw get --field` or the content of the `rbw` cache file. It uses
`rbw list --raw` to list the items. Exception: the
one-time code comes from `rbw code -- <UUID>`; the broker never computes
TOTP itself.

The broker builds the index with `rbw get --raw` for each Login item that
has URIs, at most 4 calls at a time. It decodes each reply into a structure
that has no secret fields, and it clears the reply buffer after the decode.
A full build takes about 24 s for 1500 items. A lookup during a build waits
for a bounded time and then fails with a clear reason.

The broker deletes the index when `rbw` locks and on suspend or hibernate.
It builds the index again on unlock and when the size, the change time or
the identity of the `rbw` cache file changes. It never reads that file's
content.

In a lookup, the extension sends the URL of the recipient frame without the
fragment. The broker uses that URL for this one lookup only. It never logs
or keeps the URL.

A saved URI matches the frame URL by its match type:

| Type | Name | Match rule |
|---|---|---|
| `0` | Base domain | Allowed scheme (see below) and same registrable domain (Public Suffix List, `golang.org/x/net/publicsuffix`). |
| `1` | Host | Allowed scheme (see below), same host and same port. A saved URI with no port uses the default port of the frame scheme. |
| `2` | Starts with | The frame URL starts with the saved URI. |
| `3` | Exact | The frame URL is equal to the saved URI. |
| `4` | Regular expression | The saved URI is a Go `regexp` (RE2) that matches the frame URL. It ignores case, as in Bitwarden. A pattern that does not compile does not match. |
| `5` | Never | No match. |
| none | Default | The default type from the broker configuration. The default is Base domain, as in Bitwarden. |

Allowed scheme for Base domain and Host: the same scheme, or a saved `http`
URI on an `https` frame. Chrome upgrades many `http` sites to `https`, and
Bitwarden fills there too. A saved `https` URI never matches an `http`
frame, so a password does not go to an unencrypted page. A saved URI with
no scheme matches both.

Only `http` and `https` URIs can match. Other URIs, for example
`androidapp://`, do not match. Bitwarden equivalent domains are not used.

### Secret and public values

Only a fill that releases a secret needs the Dux approval. Secrets are the
saved password, the one-time code, the value of a hidden custom field, and
(later) a passkey. A username, an e-mail address, a phone number or an ID or
document number is public: a fill that writes only such a value needs no Dux
approval and no PIN.

**Identifier-only fill.** A page whose frame URL matches a saved login can
show only an identifier field first, with the password on a later step.
The extension finds such a field (see the design document). The broker
releases only the username of a matching item for it, bound to the frame
URL match, with no grant and no Dux prompt. When exactly one saved login
matches and the field is empty, the extension fills it without a click.
Otherwise the user picks the login in the toolbar list, and the pick fills
it at once. The password step that follows is a normal fill with a Dux
approval.

### Fill

The steps below apply to a fill that releases a secret.

1. The user chooses an identity in the Chrome list. Nothing is filled yet.
2. The extension sends the identity ID and the frame URL without the
   fragment to the broker. The broker approves only an ID that matches that
   URL. The fill stays bound to the frame origin and document. When the
   fill needs a username or a password that the item does not have, the
   broker stops before the popup with `no-username` or `no-password`.
3. The broker asks Dux Shell to show a popup. The popup drops down from the
   Passman vault icon in the Dux bar. It shows the item name and
   the site. It asks for the vault PIN when the icon is amber (see
   [vault-states-and-pin](vault-states-and-pin.md)). When the item has
   TOTP and the fill writes the saved password, the popup also says: "The
   one-time code goes to the clipboard."
4. The user approves or denies in the popup. Every fill that releases a
   secret needs this approval, also when only one identity matches. The
   only exception is the one-time code continuation below.
5. The broker tells Dux the result of the approval: approved, denied, wrong
   PIN, attempt delay active, or ended. Dux shows it. After the extension
   reports the fill, the broker tells Dux the fill result.
6. After approval the broker reads the values with `rbw` and sends them to the
   extension. The extension fills the form one time. A fill from the list
   replaces values that are already in the fields. The Dux popup warns
   about this. The extension does not submit the form.
7. When the item has TOTP and the extension reports that the password field
   was filled, the broker runs `rbw code -- <id>`. The broker puts only the
   current code on the clipboard with `wl-copy` and the sensitive hint, and
   the clipboard clears after the `clipboardClear` time that Dux sends to
   the broker. Dux shows a notice. Dux and Chrome do not get the code in
   this step.

### One-time code fill

The extension finds one-time code fields (see the design document). When the
frame URL matches at least one item that has TOTP, the toolbar list shows
"Fill one-time code — <item name>" for each such item. The list puts first
the item of the last login fill in this tab. The extension never fills a code
on page load. The user always starts the fill.

The broker reads the code with `rbw code -- <id>` at release time and sends it
to the extension like other fill values. It sends no TOTP secret.

**Continuation.** After an approved login fill of item X in which the
password field was written, the broker keeps one continuation for 120 s.
An OTP fill needs no Dux popup when all of these are true:

- it is the same extension session and the same tab;
- the item is X;
- the frame URL matches X by the match rule above;
- the 120 s have not ended, and the continuation was not used;
- the PIN authorization of the login fill still stands (no suspend,
  hibernate or broker restart since then).

The broker then uses the continuation one time and Dux shows a notice:
"One-time code filled for <item name>" (no full stop). In all other cases the OTP fill
needs a normal Dux approval. The popup then says "Fill one-time code".

### Dux

Dux Shell is UI only. It shows the icon, the fill popup, the Lock action and the vault
explorer. It never runs `rbw get` or `rbw unlocked`. For a fill, it returns
the user's answer and the PIN. It never receives the values that a fill
releases to Chrome, the one-time code of a fill, or any TOTP secret.
In the explorer, it may receive item metadata (name, username, URIs, folder,
flags), the notes and custom field names of an opened item, on a reveal
action one password or one custom field value, and the current one-time code
of an opened login with its period (see [vault-explorer](vault-explorer.md)).

**State.** The broker is the one source of the vault state. It checks
`rbw unlocked` and pushes the state (locked or unlocked, PIN needed or
given) to Dux and to each connected extension session when it changes.
Dux and Chrome show that state and do not check `rbw` themselves.

The Dux plugin connects to the broker's Dux socket. Each side sends its
protocol version first. On a version mismatch Dux shows a fixed error and
the broker refuses fills. A new Dux connection replaces the older one. If
no Dux plugin is connected, the broker refuses the fill at once and the
extension shows a clear message.

The source of the Dux plugin is in the Passman repository, next to the
broker and the extension, so that the three parts change and test together.
Its UI uses parts of `coldi1337/dms-bitwarden-cli` (MIT). `SOURCES.md`
records the provenance.

The browser never sees the popup or the explorer. It sees only the request
and the result.

Version 1 is fill only in Chrome, plus the read-only explorer in Dux.

## Why

- Chrome needs a host program for native messaging. Chrome starts and stops
  that program. The explorer must work when Chrome is closed, and the PIN
  state must not depend on Chrome. So the broker is a separate user service,
  and the program that Chrome starts is only a relay.
- The page is hostile. It can trick a click in the Chrome list. The Dux popup
  is outside the browser and shows the real target, so the approval there is
  the one that counts.
- Fill values go only to the one approved document. Dux holds a password only
  when the user asks to see it in the explorer. A copy runs in the broker.
- One source of state stops Dux, Chrome and the broker from showing
  different states.
- The continuation keeps one approval for a login with two steps. The
  first approval already released the password of the same item to the
  same tab.
- The user already set a match type on each URI in Bitwarden. Passman uses
  that scope, so it fills where Bitwarden fills.
- `rbw get --raw` is the only allowed item read. One read path is simple to
  audit.
- The badge shows before a click if the vault has a login for the site. A
  number gives the extension no item name.
- A full URL can hold a token in its path or query. So the broker uses it
  for one lookup only, and the approval and fill stay bound to the origin.

## Trust

Version 1 trusts all programs of the desktop user. Any such program can act
as the Dux side of the socket. It can then approve fills and use the
explorer, which can reveal passwords. The same programs can already read an
unlocked `rbw`. A dedicated systemd unit for Dux would let the broker check
the peer cgroup. Beads issue `passman-9f0` holds that assessment.

The broker accepts relay connections only from the same user and the
installed relay executable.

## Consequences

- The broker runs `rbw list --raw` for names, usernames, folders and URIs.
  That output has no password.
- The extension holds item names for the current site, never values.
- The broker sends the name list only when `rbw` is unlocked.
  When it is locked, the Chrome list shows one line: "Vault locked — click
  the Passman icon in the Dux bar".
- An item that Bitwarden marks "never match" does not match.
- With Base domain, every subdomain of the registrable domain sees the item
  name in the list. The Dux popup shows the exact host before a fill.
- Each index build reads every Login item with `rbw get --raw`, so each
  password passes through broker memory one time per build. The broker
  clears each reply after the decode.
- Custom field values are not in the index.
- Passman has no diagnostics channel. The extension sends no detection or
  fill events to the broker. The broker logs only fixed reasons for
  failures. It never logs a field value, a URL, a label, an item name or a
  key.
- For the badge, the broker gets the top-frame URL, without the fragment,
  of each page that the user visits. It uses the URL for that one count only.
  It never logs or keeps it.
- PIN authorization ends on suspend, hibernate or a restart of the broker
  service. Closing Chrome does not end it.
- Passman has no Zenity dialogs and no room-specific peer policy or
  configuration.
- Passkeys and WebAuthn are out of scope.
- The one-time code is in the clipboard until the clear time. Any program of
  the desktop user can read it there. A TOTP secret in the same vault as the
  password makes the two factors into one if the vault leaks. Bitwarden
  allows this too.
- The broker service needs `WAYLAND_DISPLAY` in its environment for
  `wl-copy`.
- A one-time code fill sends the code to the approved page. With the
  continuation, a page of the same tab that matches the item can get one
  code in 120 s with no Dux popup. The code is valid for a short time only,
  and the password of the same item was already released to that tab.
- With a Base domain match, the continuation also covers subdomains of the
  same registrable domain. Use a Host match type in Bitwarden to make it
  stricter.
- Dux runs `rbw unlock` when the user clicks the red icon, because
  `rbw` shows its own dialog. Dux runs `rbw lock` for the Lock action (see
  [vault-states-and-pin](vault-states-and-pin.md)). The broker never runs
  `rbw lock` or `rbw unlock`.

## Not in version 1

Editing in the Dux explorer is in [vault-edit](vault-edit.md).

Password generation and save (see [password-generation](password-generation.md)),
save/update of typed passwords from a page, a button in the input field,
filling a one-time code on page load, SMS or e-mail codes, Chromium, Firefox.
