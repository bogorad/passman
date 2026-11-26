# Host owns the vault; Dux Shell confirms each fill

## Status

Accepted 2026-11-26. Revised 2026-11-26: broker is a user service with a
native-messaging relay; names come from `rbw list --raw`; matching is by
exact origin; Dux may hold item metadata and, in the explorer only, notes and
a revealed or copied password or custom field value (see
[vault-explorer](vault-explorer.md)). Revised 2026-11-26: matching follows
the Bitwarden match type of each saved URI; Chrome sends the frame URL
without the fragment; the broker keeps a metadata index in memory. The
earlier reason for exact-origin matching was wrong: the `rbw` cache gives
the match types without a password read.

## Decision

Passman fills logins in Google Chrome on the desktop. It has three parts:

- **Chrome extension.** It finds login forms and shows a button in the field
  and on the toolbar. Both buttons show a list of the identities that match
  the site. Each row shows the item name exactly as `rbw` returns it: the
  `.name` field of `rbw list --raw`. Passman does not add, hide or remove
  anything in the name. The list never shows a password.
- **Host broker (Go).** It owns everything secret: `rbw`, matching, the vault
  PIN check, the attempt limit, approval and one-use release. It runs as a
  systemd user service. It listens on two local sockets: one for the
  native-messaging relay and one for the Dux plugin.
- **Native-messaging relay.** Chrome starts this small program for the
  extension. It checks the extension origin and copies bounded frames to the
  broker socket. It has no vault, PIN or matching logic.

### Matching

The broker keeps a match index in memory. For each item it holds the ID,
name, username, folder, custom field names, and each saved URI with its
Bitwarden match type. The index never holds a password, notes, a TOTP
secret, a passkey or a custom field value.

The broker builds the index from two sources:

- `rbw list --raw` gives the IDs, names, usernames, folders and URIs. It has
  no password.
- The `rbw` cache file (`$XDG_CACHE_HOME/rbw/*.json`) gives the
  `match_type` of each URI as plain data. In that file the URIs and all
  secrets stay encrypted. The broker reads only the item IDs and the
  `match_type` values. It decrypts nothing.

The broker joins the two sources by item ID and URI position. It checks
that they agree: the same item IDs and the same URI count for each item.
If they do not agree, or the cache format is not known, the broker builds
the index from `rbw get --raw` for each item. It decodes each reply into a
structure that has no secret fields, and it clears the reply buffer after
the decode.

The broker deletes the index when `rbw` locks and on suspend or hibernate.
It builds the index again on unlock and when the `rbw` cache file changes.

In a lookup, the extension sends the URL of the recipient frame without the
fragment. The broker uses that URL for this one lookup only. It never logs
or keeps the URL.

A saved URI matches the frame URL by its match type:

| Type | Name | Match rule |
|---|---|---|
| `0` | Base domain | Same scheme and same registrable domain (Public Suffix List, `golang.org/x/net/publicsuffix`). |
| `1` | Host | Same scheme, host and port. |
| `2` | Starts with | The frame URL starts with the saved URI. |
| `3` | Exact | The frame URL is equal to the saved URI. |
| `4` | Regular expression | The saved URI is a Go `regexp` (RE2) that matches the frame URL. A pattern that does not compile does not match. |
| `5` | Never | No match. |
| none | Default | The default type from the broker configuration. The default is Base domain, as in Bitwarden. |

Only `http` and `https` URIs can match. Other URIs, for example
`androidapp://`, do not match. Bitwarden equivalent domains are not used.

### Fill

1. The user chooses an identity in the Chrome list. Nothing is filled yet.
2. The extension sends the identity ID and the frame URL without the
   fragment to the broker. The broker approves only an ID that matches that
   URL. The fill stays bound to the frame origin and document.
3. The broker asks Dux Shell to show a popup. The popup drops down from the
   Passman vault icon in the Dux bar. It shows the item name and
   the site. It asks for the vault PIN when the icon is yellow (see
   [vault-states-and-pin](vault-states-and-pin.md)).
4. The user approves or denies in the popup. Every fill needs this approval,
   also when only one identity matches.
5. After approval the broker reads the values with `rbw` and sends them to the
   extension. The extension fills the form one time. It does not submit it.

### Dux

Dux Shell is UI only. It shows the icon, the fill popup and the vault
explorer. It never runs `rbw get`. For a fill, it returns the user's answer
and the PIN. It never receives the values that a fill releases to Chrome.
In the explorer, it may receive item metadata (name, username, URIs, folder),
the notes and custom field names of an opened item, and, on a reveal or copy
action, one password or one custom field value (see
[vault-explorer](vault-explorer.md)).

The Dux plugin connects to the broker's Dux socket. If no Dux plugin is
connected, the broker refuses the fill at once and the extension shows a
clear message.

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
  when the user asks to see or copy it in the explorer.
- The user already set a match type on each URI in Bitwarden. Passman uses
  that scope, so it fills where Bitwarden fills. The `rbw` cache gives the
  match types without a password read.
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
- The index depends on an internal `rbw` cache format. If the format
  changes, the broker uses `rbw get --raw` for each item. That is slower,
  and each password passes through broker memory one time.
- Custom field values are not in the index.
- PIN authorization ends on suspend, hibernate or a restart of the broker
  service. Closing Chrome does not end it.
- The Zenity dialogs are not part of the target design. The room-specific
  peer policy and configuration of the current bridge are removed.
- Passkeys and WebAuthn are out of scope.

## Not in version 1

Password generation and save (see [password-generation](password-generation.md)),
save/update of typed passwords, editing in the explorer, one-time codes,
Chromium, Firefox.
