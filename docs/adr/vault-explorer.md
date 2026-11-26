# Vault explorer in Dux Shell

## Status

Accepted 2026-11-26.

## Decision

Dux Shell has a vault explorer. It lets the user find an item, see its
metadata, and reveal or copy its password. Editing is not in version 1.

### Open

- A click on the Passman icon opens the explorer when the icon is yellow or
  green (see [vault-states-and-pin](vault-states-and-pin.md)). A red icon
  still runs `rbw unlock`.
- The explorer needs no vault PIN. A reveal or a copy needs no approval.
- The explorer needs `rbw` unlocked. If `rbw` locks, the explorer closes and
  Dux drops all item data.

### Find

- The broker reads `rbw list --raw` and sends Dux the login items with
  `id`, `name`, `user`, `folder` and URIs. This output has no password.
- The user filters by name or username. The filter ignores case and matches
  any part of the text.
- **Site hint.** When the explorer opens, the broker asks the connected
  Chrome extension for the origin of the active tab in the last-focused
  normal window. The extension never answers for a private window. The
  explorer starts with that origin as a filter, shows it, and lets the user
  clear it. The hint uses the exact-origin rule of
  [host-owns-the-vault](host-owns-the-vault.md). If Chrome is not connected,
  the explorer starts with no filter. The hint is only a filter. It grants
  nothing.

### View

- An item shows its name, username, URIs and folder.
- The password is hidden. **Reveal** asks the broker for it. The broker reads
  only the password field of that item ID with `rbw` and sends it to Dux in
  one socket message. Dux shows it until the user hides it, picks another
  item, or closes the explorer. Then Dux drops it.
- **Copy** asks the broker for the password in the same way. Dux puts it on
  the clipboard and does not show it.

### Clipboard clear

- The user selects the clear time: never, 10 s, 20 s, 30 s, 1 min, 2 min or
  5 min. The default is 30 s.
- When the time ends, Dux clears the clipboard only if the clipboard still
  holds the copied value.
- Dux keeps the copied value in memory only until it clears the clipboard
  or sees that the clipboard has changed.

## Why

- The user needs to find and read credentials on the host without the
  browser. The browser is the hostile surface, so the explorer is in Dux.
- `rbw list --raw` gives everything that the list and filter need without a
  password. A password moves only when the user asks for it.
- No PIN for the explorer: the user decided that an unlocked `rbw` is
  enough. Same-user programs can already read an unlocked `rbw`.
- An origin hint from Chrome saves typing. It sends no full URL and no data
  from private windows.

## Consequences

- Any program that can act as the Dux peer can read any password while `rbw`
  is unlocked. Version 1 accepts this (see the trust section of
  [host-owns-the-vault](host-owns-the-vault.md)).
- The vault PIN protects fills only, not the explorer.
- Passwords enter the Dux process for reveal and copy. Dux must not log
  item data and must drop values as described above. JavaScript cannot
  guarantee that all string copies are cleared.
- Every program of the user can read the clipboard while it holds a copied
  password.
- The Dux socket protocol needs list, site-hint, reveal and copy messages.
  The native protocol needs a request from the broker to the extension for
  the active origin.

## Not in version 1

Editing, notes, custom fields, TOTP codes, attachments, and items that are not
logins. See [open decisions](../../open-decisions.md).
