# Vault explorer in Dux Shell

## Status

Accepted.

## Decision

Dux Shell has a vault explorer. It lets the user find an item, see all its
fields, select or copy any part of them, and reveal or copy secret values.
Editing is not in version 1.

### Open

- A click on the Passman icon opens the explorer when the icon is yellow or
  green (see [vault-states-and-pin](vault-states-and-pin.md)). A red icon
  runs `rbw unlock`.
- The explorer needs no vault PIN. A reveal or a copy needs no approval.
- The explorer needs `rbw` unlocked. If `rbw` locks, the explorer closes and
  Dux drops all item data.

### Find

- The broker reads `rbw list --raw` and sends Dux the Login and Secure Note
  items with `id`, `type`, `name`, `user`, `folder`, URIs, and the flags
  `hasPassword` and `hasTotp` from its match index. These have no password,
  no notes and no TOTP secret.
- The user filters by name or username. The filter ignores case and matches
  any part of the text. The user can also filter by folder and by type
  (Login, Secure Note). These filters run in Dux on the same list.
- **Site hint.** When the explorer opens, the broker asks the connected
  Chrome extension for the URL of the active tab in the last-focused
  normal window, without the fragment. The extension never answers for a
  private window. The explorer starts with the items that match that URL by
  the Bitwarden match-type rule of
  [host-owns-the-vault](host-owns-the-vault.md), so it shows the same items
  as the Chrome list. It shows the site host (and port, if any) in a filter
  chip beside the
  text filter. While the chip is on, the text filter searches only the
  matching items. The user removes the chip with its button or with
  Backspace in an empty text filter. The broker uses the URL for this one
  hint only and never logs or keeps it. If Chrome is not connected,
  the explorer starts with no filter. The hint is only a filter. It grants
  nothing.

### View

- An item shows its name, username, URIs, folder, notes and custom fields.
- **Details.** When the user opens an item, Dux asks the broker for its notes
  and custom fields. Only `rbw get --raw` returns them, and that output also
  has the password, the TOTP secret and the password history. The broker
  keeps only the notes and the custom field names, drops the rest at once,
  and sends the notes and the field names to Dux. Custom field values are
  secret: they stay hidden until **Reveal**, like the password.
- **Select and copy.** All shown text is selectable by character, so the user
  can copy part of a field with the normal copy key. Each field also has a
  **Copy** button. The Copy button for the password, a custom field value or
  the notes uses the sensitive clipboard hint and the clipboard clear below.
  The Copy button for name, username, URI or folder copies plain text with no
  clear. Text that the user selects and copies with the copy key does not get
  the clipboard clear.
- The password is hidden. **Reveal** asks the broker for it. The broker reads
  that item ID with `rbw get --raw`, keeps only the password, and sends it
  to Dux in one socket message. Dux shows it until the user hides it, picks another
  item, or closes the explorer. Then Dux drops it.
- A sensitive **Copy** (password, custom field value, notes) asks the broker
  to copy. The broker reads the value with `rbw get --raw` and puts it on the
  clipboard itself. The value does not go to Dux. Dux shows "Copied. Clears
  in N s.".
- A plain Copy (name, username, URI, folder) runs in Dux with `wl-copy`.
- **One-time code.** For a login with TOTP, the detail view shows the current
  code and the seconds left in its period, and the list has a copy button
  for it. The broker reads the code with `rbw code -- <UUID>`. It reads the
  period from the `totp` value of `rbw get --raw` (default 30 s) and drops
  the secret at once. Dux gets only the code and the period. Dux asks again
  when the period ends, while the detail view stays open. The copy button
  uses the sensitive copy path below. The broker never sends the TOTP secret.
- **Enter on a login** in the list copies its password (sensitive copy).
  Enter on a note opens it. The `e` key opens any item.
- **Sync.** The explorer has a Sync action. The broker runs `rbw sync`, then
  builds the match index again, and Dux loads the list again.

### Clipboard clear

- The user selects the clear time in the Dux plugin settings: never, 10 s,
  20 s, 30 s, 1 min, 2 min or 5 min. The default is 30 s. Dux sends it to
  the broker when it connects and when it changes.
- The broker runs `wl-copy --foreground` with the sensitive hint and stops it
  when the time ends. `wl-copy` serves the value only while it still owns
  the clipboard, so a stop clears the clipboard only if it still holds the
  copied value. The broker does not keep the value after it writes it to
  `wl-copy`.
- The broker uses the same path for the one-time code after a fill.

## Why

- The user needs to find and read credentials on the host without the
  browser. The browser is the hostile surface, so the explorer is in Dux.
- `rbw list --raw` gives everything that the list and filter need without a
  password. A password moves only when the user asks for it.
- No PIN for the explorer: an unlocked `rbw` is enough. Same-user programs
  can already read an unlocked `rbw`.
- A site hint from Chrome saves typing. Chrome sends the active tab URL
  without the fragment. The broker uses it for one hint only and never logs
  or keeps it. Chrome sends no data from private windows.

## Consequences

- Any program that can act as the Dux peer can read any password while `rbw`
  is unlocked. Version 1 accepts this (see the trust section of
  [host-owns-the-vault](host-owns-the-vault.md)).
- The vault PIN protects fills only, not the explorer.
- Passwords enter the Dux process for reveal only. Dux must not log
  item data and must drop values as described above. JavaScript cannot
  guarantee that all string copies are cleared.
- The broker keeps the list of one explorer session (from open to close,
  lock or a new open) in memory. It has no secret. Details, reveal and copy
  check the item ID against that list, so each request runs only one
  `rbw get --raw`.
- The broker service needs `WAYLAND_DISPLAY`. A `wl-copy` child process
  holds a sensitive value until its clear time ends.
- Every program of the user can read the clipboard while it holds a copied
  password.
- Notes and custom field values enter the Dux process when the user opens an
  item or reveals a field. The same rules as for passwords apply.
- Text copied by selection stays on the clipboard until something replaces
  it.
- The Dux socket protocol needs list, site-hint, details, reveal, copy,
  one-time code and sync messages. The native protocol needs a request from
  the broker to the extension for the active origin.
- The one-time code enters the Dux process while the detail view shows it.
  The same drop rules as for a revealed password apply.
- A Sync contacts the Bitwarden server through `rbw` and changes the `rbw`
  cache, so the broker builds its index again.

## Not in version 1

Editing (see [open decisions](../open-decisions.md)), attachments, password
history, and Card and Identity items.
