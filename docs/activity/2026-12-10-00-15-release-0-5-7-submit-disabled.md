# Release 0.5.7: a submit control that turns on or off does not stop a fill

Decision (operator): fix the failed password fill on carrefour.es.

Cause: the Carrefour login is a one-page SAP Gigya form in a same-origin
iframe. The detector found both fields. After the e-mail write, Gigya sets or
removes `disabled` on the submit control. The lifecycle counted this as a
form change, raised the revision and cancelled the fill: `partial`,
`changed-group`. Only the e-mail was written.

Change:
- `extension/src/chrome/lifecycle.ts`: a `disabled` change on a submit-like
  control (a native `button`, an `input` of type submit, image, button or
  reset, or a `[role=button]` element that is not a fieldset or a form field)
  only causes a rescan. It does not cancel the fill. `aria-disabled` is not
  observed. A `disabled` change on a field or a fieldset still cancels.
- `docs/design.md` states the exception. New tests and a sanitized fixture of
  the Gigya form.

Proof: through raw CDP in the operator's Chromium, on the live Carrefour
login. The new code gave `filled`, with both fields written. The old code gave
`partial` / `changed-group`. Only a fake e-mail and a dummy string were used.
Nothing was submitted.

Ask Jev was not offered because the detector found the form correctly. That
follows the [ask-jev](../adr/ask-jev.md) rule.

Open: the browser test suite in `extension/tests/chromium/` uses Playwright.
The operator forbids Playwright and Puppeteer, so the new browser tests were
not run.
