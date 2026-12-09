# Release 0.5.8: page message text in a form does not stop a fill

Decision (operator): fix the Carrefour fill for real, and show a failed fill.

Cause: 0.5.7 still failed with the real extension. The Carrefour login (SAP
Gigya) rewrites "Este campo es obligatorio" in a message span inside the form
on each blur of an empty field and on `change`. The lifecycle treated any
added or removed node in a form as a form change and cancelled the fill.
When the popup took focus, nothing was written (`stale-document`). After the
e-mail write, the fill stopped (`partial`, `changed-group`). The popup had
already closed, so the user saw no message.

Change:
- `extension/src/chrome/lifecycle.ts`: a change inside a form cancels only
  when it adds or removes structure (fields, buttons, labels, fieldsets,
  headings, iframes, labelled canvases, shadow roots), touches a field, or
  changes label, legend, heading or `aria-labelledby` text. Message text,
  `aria-describedby` and other decoration only cause a rescan.
- Safety: before each focus, write and event, `validateTargets` collects the
  page again and checks identity, form owner, role, group, flow, exposure and
  value. A replaced target still stops the fill.
- `extension/src/extension/background.ts`: a fill that fails after approval
  and before the write step reports `abstained`. Dux shows "Fill did not
  complete". No wire format change.
- `docs/design.md` states the rule. Tests: a real Gigya fixture and lifecycle
  cases.

Proof: raw CDP in the operator's Chromium, on the live Carrefour login, with
focus loss and a 5 s approval wait. Both failure cases gave `filled`. A
password field that was replaced during the wait was not written. Bitwarden
has no mutation cancel at all (`insert-autofill-content.service.ts`). This
rule is stricter.

Open: the browser specs in `extension/tests/chromium/` use Playwright. The
operator forbids Playwright, so they were written but not run.
