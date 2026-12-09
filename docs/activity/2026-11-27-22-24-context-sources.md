# Group context from accessible submit names and the nearest heading (0.2.8)

Date: 2026-11-27 22:24 CET. Branch: `w028`.

## Report

On a live email-first sign-in page the group logged
`flow=non-authentication candidates=non-authentication:80 blockers= context=`
with field 21 `text:email-identifier` visible and editable, field 22
`password:current-password` not visible, field 23 `submit` visible. The page
shows the heading "Sign in or create account" and a submit control whose
visible text is "Continue". `context=` is empty, so no login word reached
`context()`. In code, `groupFeatures` read headings only inside the container
and read an `<input type="submit">` only by its `value`. The word "continue"
is in the login pattern, so the submit's `value` does not hold it.

## Fix

- Submit context: for `<input type="submit">`, `<button type="submit">` (and
  `<button>` with no type), and `[role="button"]` inside the group, the
  context text is the accessible name in this order: `value` (input only) or
  own text (button), then `aria-label`, then the joined text of the elements
  that `aria-labelledby` references (same document or same shadow root, at
  most 8), then `title`. Each name is capped at 128 characters. The value of
  a non-submit control is never read.
- Nearby heading: when the container holds no `h1`–`h4`/`legend`, group
  context adds the text of the nearest heading (`h1`–`h4`) that comes before
  the container in document order, inside the closest ancestor of the
  container that is at most 3 levels up and holds no other form. At most one
  heading, capped at 128 characters. A heading inside another form never
  counts.
- Version `0.2.7` to `0.2.8` in `packaging/manifest.json`. No wire format
  changed, so the protocol versions stay.

## Tests

- Unit: accessible-name order and 128-character caps in
  `src/detector/detector.test.ts`.
- Browser: new `tests/chromium/context-sources.spec.ts` (F17): main fixture
  (`h1` outside plus submit by `aria-labelledby`) is `identifier-first`,
  the list fill writes only the identifier, no submit, and `contextFlags`
  holds `login`; variant A (heading inside, submit by `aria-labelledby`)
  and variant B (heading outside, submit `value="Continue"`) are
  `identifier-first`; negatives keep `registration` for a create-account
  heading before a registration form, keep a search-only form at
  `non-authentication` under a "Sign in" heading, and never count a heading
  inside another form.

## Checks

- `npm run typecheck && npm run typecheck:tests`: pass.
- `npm run test:unit`: 226 passed, 0 failed.
- `PASSSMAN_CHROMIUM_EXECUTABLE=/run/current-system/sw/bin/chromium npm run test:browser`: 168 passed, 0 failed.
- Go checks not run: no Go file changed.
