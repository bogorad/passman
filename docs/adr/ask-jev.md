# Ask Jev finds login fields that the rules miss

## Status

Accepted.

## Decision

The toolbar popup shows an **Ask Jev** button in a frame when the detector
finds no fillable login form, or finds a form with no username field. The
button sends one request to Jev (TypeSafe, `api.typesafe.ai`) only when the
user clicks it. Nothing calls Jev on its own.

### Request

1. The content script collects data about the visible, editable inputs of
   that frame, at most 32. It takes them from the container of the password
   field when there is one, else from the whole frame. For each input it
   sends: its index, tag, `type`, `name`, `id`, `autocomplete`, placeholder,
   ARIA label, label text (label element, `aria-labelledby`, previous table
   cell, short preceding text not inside a link, button or heading), and if
   it is in the same container as the password. It also sends the container
   title and the text of its real submit control.
2. It never sends a field value, the site name, the URL or any vault data.
3. The extension sends this data to the broker. The broker holds the Jev API
   key. The key comes from SOPS (sops-nix) as a file. The broker reads the
   file that `jevKeyFile` names; the default is
   `/run/secrets/api_keys/typesafe_ai`. Chrome never gets the key and never
   calls Jev.
4. The broker asks Jev, with a pinned model:
   - Choice: which input is the username, email or phone number field, or
     none.
   - Choice: which input is the current password field, or none.
   - Noul: is this a sign-in form. This answer is shown, but it is not a
     pass or fail check.

### Answer

1. The broker accepts a field choice only when the confidence is 0.8 or more
   and the index is one that it sent.
2. The usual checks still win. The password field must be
   `type=password`. A search, captcha, hidden or disabled field never gets
   a value.
3. The popup shows the result and marks the fields on the page. The user
   picks a login. The normal Dux approval follows. The Dux popup says
   "Field roles from Jev."
4. After a complete fill, the extension sends the field roles to the broker
   as a field mapping for that site (`native-mapping-put`), and the broker
   stores it. Neither asks for a confirmation. Next time the detector uses
   the mapping and Jev is not asked again.

### Field mappings

The broker keeps the field mappings that Ask Jev makes in one JSON file in
its state directory. Passman has no mapping editor and no manual field
tool. It writes the file atomically.
It uses no database engine. A mapping holds the site origin, a form
signature and field roles. It never holds a value. The file stays when the
extension is removed or loaded again. The broker never resets or replaces a
corrupt file.

In a private window, the extension keeps its mappings in session storage
only. They do not go to the broker file.

### Errors

A network error, a timeout of 10 s, an answer below the threshold or a
failed check gives a clear line in the popup, for example "Jev not
available" or "Jev found no login fields". The broker logs one line with a
fixed reason. It never sends the request again on its own.

## Why

- The rules find most forms. Some sites use markup that no general rule can
  read safely. A simulation on seven real sites gave 4 of 7 with the rules
  and 6 of 7 with Jev; every right Jev choice had confidence 0.85 or more.
- A click per use keeps the outside data flow small and visible.
- The key and the call stay on the host, as all secrets do (see
  [host-owns-the-vault](host-owns-the-vault.md)).
- The saved mapping makes one click enough for each site.

## Consequences

- Labels and field names of one form go to an outside service on each
  click. Field values, the site name and the URL do not.
- Page text is written by the site and can try to steer the answer. The
  threshold, the checks and the Dux approval limit the effect to a wrong
  field on the approved page.
- The broker service needs the Jev key and network access to
  `api.typesafe.ai`.
- The research input said not to send labels to an outside service. This
  ADR accepts that risk for user-started requests only.
- When the extension connects outside a private window, it moves mappings
  from its old Chrome storage key to the broker file one time.
