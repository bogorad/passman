# Vault editing in the Dux explorer

## Status

Accepted.

## Decision

The Dux explorer can change vault items. The broker writes them through
`rbw-ng`. Dux is still UI only: it never runs a write command.

### Scope

- **Step 1.** Login and Secure Note items. Editable: name, username,
  password, URIs (add, remove, change, and the Bitwarden match type of each
  URI), notes, folder (an existing folder), and custom fields of the types
  text, hidden and boolean. Linked custom fields stay read-only.
- **Step 2.** The TOTP secret (write only; Dux shows "set" or "not set"), a
  new item, and delete to the trash.
- Card, Identity and SSH key items are not editable.

### Edit flow

1. In the detail view the user presses **Edit** (or `e`). Dux asks the broker
   for the edit form. The broker runs `rbw item get -- <UUID>`, keeps the
   item JSON in its memory for this edit only, and sends Dux the editable
   values that are not secret: name, username, URIs with match types, notes,
   folder, custom field names, the values of text and boolean fields, and the
   item's `revisionDate`. The password and the hidden field values stay in
   the broker. Dux shows them as "unchanged".
2. The user changes fields in a form that follows the original
   dms-bitwarden-cli edit form. A new password can be typed, or made by the
   broker with `rbw generate <length>` (no vault write). A generated value
   stays in the broker under a handle; Dux shows it masked and reveals it only
   on request.
3. **Save** shows a summary of the changes (for example "password, URI 2
   match type"). **Confirm** sends only the changed parts to the broker,
   with the base `revisionDate`.
4. The broker asks for approval like a fill: a Dux confirm, and the vault PIN
   when the shield is amber. The broker checks the PIN and the attempt limit.
5. The broker reads the item again with `rbw item get`, applies only the
   changed parts to that JSON, keeps every other field as it is, and writes it
   with `rbw item edit -- <UUID>`, the JSON on stdin. The base `revisionDate`
   is in the JSON, so `rbw-ng` refuses the write with `conflict` if the item
   changed on the server meanwhile.
6. On success the broker drops its copy, rebuilds the match index in the
   background, and sends Dux the new list row. Dux shows "Saved." On
   `conflict` Dux shows "The item changed elsewhere. Reload it." and keeps the
   form open.
7. **Cancel**, Escape, a lock, a sleep, a disconnect or closing the explorer
   drops the form. A changed form asks "Discard changes?" first, except on a
   lock, a sleep or a disconnect.

### Rules

- The broker writes only with `rbw item edit -- <UUID>` (step 2 adds
  `rbw item create` and `rbw item delete -- <UUID>`). Never `rbw add`,
  `rbw edit`, `rbw remove` or `rbw generate` with an entry name.
- Values travel on stdin only, never in argv or the environment. The broker
  clears its buffers after the write and never logs a value.
- An item that asks for the master password again (re-prompt) is not
  editable in Passman. Dux says so.
- Tests write only to a fake `rbw` or to a disposable Vaultwarden in a
  container with a throwaway account. Never to a real vault.

## Why

- `rbw-ng` edits the full Bitwarden item JSON, keeps the fields that `rbw`
  does not model, encrypts with the item key, and checks the revision date.
  Upstream `rbw` could change only the password and the notes, and its edit
  could lose data.
- The broker owns everything secret. Dux sees a secret only when the user
  reveals it.
- A save changes the real vault and syncs to the server, so it needs the
  same approval as a fill, and a summary that the user confirms.

## Consequences

- A Dux peer that the broker trusts can change items after an approval in
  the Dux popup. Same-user programs are trusted, as in
  [host-owns-the-vault](host-owns-the-vault.md).
- The broker holds a full item JSON, with its secrets, for the time of one
  edit. It drops it on save, cancel, lock, sleep and disconnect.
- A new typed password passes through Dux once, in the save message.
- Each save syncs the `rbw` cache, so the match index is built again.
- The write path depends on `rbw-ng`. A version bump of `rbw-ng` needs a test
  run against the disposable Vaultwarden.
