# PayPal fill fixes (version 0.1.3)

## Decision

- A list fill that the user approves in Dux replaces existing field values.
  The Dux approval is the explicit approval that DESIGN.md requires.
- `class` and `style` changes do not cancel a fill. They only start a
  rescan. The live checks before each focus and write decide (identity,
  owner, exposure, value).
- Attribute writes that do not change the value are ignored.

## Reason

Live test on the PayPal login page with 0.1.2:

1. The email field held a Chrome autofill value. The plan used
   `empty-only`, so the whole fill stopped (`nonempty-field`).
2. With an empty form, Passman filled the email and then put focus on the
   password field. PayPal focus and blur handlers write CSS classes in the
   form. The observer took this as a form change and cancelled the fill
   (`partial`, `changed-group`).
3. The toast replaced the partial text with a default text, so it hid
   that the email was filled.

The real page blocks automated Chromium (403 and a human check). An
investigation reproduced the failure with a local page that uses the PayPal
handler code. A browser test now covers that page and the hidden-target
case.

## Change

- `src/extension/content.ts`: list fill uses `explicitly-approved`. A
  partial result keeps the partial text.
- `src/chrome/lifecycle.ts`: `attributeOldValue`; skip no-op records;
  class and style only rescan.
- `src/extension/protocol.ts`: the default text shows the error code.

## Open

- The browser test `native.spec.ts:341` (missing host) fails on `ago`. It
  also failed before these changes. Probable cause: the installed broker
  and the system-wide native host file. Not confirmed.
