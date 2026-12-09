# Amazon email-first sign-in (0.2.6)

Date: 2026-11-27 21:33 CET. Branch: `w026`.

## Report

On Amazon's email-first sign-in step (heading "Sign in or create account",
one visible email/phone input, a country-code `select`, about 20 hidden
inputs and a password input in the DOM) the broker diagnosis showed
`flow=non-authentication` even though a Jev rule had targeted the visible
identifier (`rule:targeted`), so the toolbar popup showed "No supported
sign-in form was found." and no login could be picked or filled.

## Diagnosis (browser fixture, one change at a time)

A Chromium fixture modelled on the report was run through the production
collector and classifier. Each variant changed one element of the fixture:

| Variant | Flow |
| --- | --- |
| As reported (mixed heading, hidden password, select, 20 hidden inputs) | `non-authentication` |
| Heading changed to "Sign in" only | `identifier-first` |
| Heading changed to "Create account" only | `non-authentication` |
| Hidden password removed | `non-authentication` |
| Hidden password made visible | `ambiguous` (`contradictory-flow`) |
| Country-code `select` removed | `non-authentication` |
| 20 hidden inputs removed | `non-authentication` |
| Select and hidden inputs removed | `non-authentication` |

Only the heading change turns the flow. In the base fixture the identifier
is `email-identifier`, visible and editable; the password field is not
visible, so it is not counted; the `select` and hidden inputs have no role.
Cause: in `classifyGroup` (`src/detector/classifier.ts`) the
`identifier-first` candidate required `!ctx.register`, and the mixed heading
sets both the login and register context words, so the candidate was
rejected and the group fell through to `non-authentication`. The same
register word also added a `contradictory-flow` blocker when a current
password was visible.

## Fix

- `context()` now records `mixed`: one context text that names both sign-in
  and create-account. Login and registration words in separate elements are
  not mixed and stay contradictory.
- An email-first step with a mixed heading (one identifier, no visible new
  or confirm password) is `identifier-first`; with a visible current
  password it is a login. The list fill for the step writes only the
  identifier and never submits.
- A rule-assigned identifier (`rule:targeted` from Ask Jev or a saved
  mapping) on a visible, editable field makes the group fillable even when
  context words alone gave `non-authentication`, so the popup lists the
  matching logins and the pick fills those roles. Hard blocks still win:
  search, captcha, hidden and disabled fields never get a value, and only
  visible, editable fields count toward a flow, so the hidden password on
  step 1 neither counts nor is filled.
- Negatives kept: a real registration form (create-account heading,
  identifier, new password, confirmation) stays `registration`, and a page
  whose only visible field is a search box stays `non-authentication`.

Version `0.2.5` to `0.2.6` in `packaging/manifest.json`. No wire format
changed, so the protocol versions stay.

## Tests

- Unit: new classifier tests in `src/detector/detector.test.ts` for the
  mixed heading, the hidden password, the rule-assigned identifier and the
  search/registration negatives.
- Browser: new `tests/chromium/email-first.spec.ts` (detector and filler on
  the modelled fixture, without a rule and with Jev and mapping rules, plus
  negatives), and two native popup tests in `tests/chromium/native.spec.ts`
  (the popup lists the login for the step and the pick fills only the
  identifier; the same after an Ask Jev identifier answer).

## Checks

- `npm run typecheck && npm run typecheck:tests`: pass.
- `npm run test:unit`: 223 passed, 0 failed.
- `PASSSMAN_CHROMIUM_EXECUTABLE=/run/current-system/sw/bin/chromium npm run test:browser`:
  162 passed, 0 failed.
- Go checks not run: no Go file changed.
