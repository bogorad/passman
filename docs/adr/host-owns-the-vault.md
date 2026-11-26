# Host owns the vault; Dux Shell confirms each fill

## Status

Accepted 2026-11-26.

## Decision

Passman fills logins in Google Chrome on the desktop. It has two parts:

- **Chrome extension.** It finds login forms and shows a button in the field
  and on the toolbar. Both buttons show a list of the identities that match
  the site. Each row shows the item name exactly as `rbw` returns it: the
  `.name` field of `rbw get --raw <id>`. Passman does not add, hide or remove
  anything in the name. The list never shows a password.
- **Host broker (Go).** It owns everything secret: `rbw`, matching, the vault
  PIN check, the attempt limit, approval and one-use release. It is also the
  Chrome native-messaging host.

A fill works like this:

1. The user chooses an identity in the Chrome list. Nothing is filled yet.
2. The extension sends the identity ID and the page origin to the broker.
3. The broker asks Dux Shell to show a popup. The popup drops down from the
   Passman vault icon in the Dux bar. It shows the item name and
   the site. It asks for the vault PIN when the icon is yellow (see
   [vault-states-and-pin](vault-states-and-pin.md)).
4. The user approves or denies in the popup. Every fill needs this approval,
   also when only one identity matches.
5. After approval the broker reads the values with `rbw` and sends them to the
   extension. The extension fills the form one time. It does not submit it.

Dux Shell is UI only. It shows the icon and the popup and returns the user's
answer and the PIN. It never runs `rbw get` and never holds a login or
password. The broker listens on a local socket. A Dux plugin connects to it.
If no Dux plugin is connected, the broker refuses the fill at once and the
extension shows a clear message.

The browser never sees the popup. It sees only the request and the result.

Version 1 is fill only, in Chrome only.

## Why

- Chrome needs a host program for native messaging. Dux is a long-running
  shell and cannot be that program, so glue is necessary. The Go broker
  already exists with tests.
- Passwords in the Dux process would stay in a long-running JavaScript heap
  and could reach its log. Only the PIN passes through Dux.
- The page is hostile. It can trick a click in the Chrome list. The Dux popup
  is outside the browser and shows the real target, so the approval there is
  the one that counts.

## Trust

Version 1 trusts all programs of the desktop user. Any such program can act
as the Dux side of the socket. It can then approve fills, but it cannot learn
the PIN. The same programs can already read an unlocked `rbw`. A dedicated
systemd unit for Dux would let the broker check the peer cgroup. Beads issue
`passman-9f0` holds that assessment.

## Consequences

- The broker runs `rbw get --raw` and keeps only `.name` (a `jq .name`
  filter). It drops the rest of the JSON, including the password, at once.
- The extension holds item names for the current site, never values.
- The broker sends the name list only when `rbw` is unlocked.
  When it is locked, the Chrome list shows one line: "Vault locked — click
  the Passman icon in the Dux bar".
- The Zenity dialogs and the browser-room bridge are not part of the target
  design.
- Passkeys and WebAuthn are out of scope.

## Not in version 1

Password generation and save (see [password-generation](password-generation.md)),
save/update of typed passwords, one-time codes, Chromium, Firefox.
