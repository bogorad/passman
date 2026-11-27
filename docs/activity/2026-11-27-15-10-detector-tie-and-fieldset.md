# Detector: identifier tie and one-control fieldsets (0.2.2)

## Change

- esia.gosuslugi.ru: `id=login` (username 25) tied `name="Эл. почта"` (email 25).
  A tie gave no role, so only the password was filled. Now a username/email tie
  gives the `username` role (`classifier.ts`, code `identifier-tie`). Other close
  roles keep abstention. Added ru vocabulary `почту` and `электронную почту`.
- pepephone.com: React Native Web wraps each input in its own `fieldset`.
  `ownerlessContainer` (`collector.ts`) now skips a `fieldset`, `section`, or
  `[role=group]` with no other control or button, and climbs. Group context now
  reads `[role=button]` text.

## Checks

- Unit tests: tie, tie with another role, vocabulary, login word context.
- Browser fixtures `F15/russian-tab-login`, `russian-tab-tie`, `tie-registration`
  and `F16/fieldset-per-input`, `newsletter-fieldset`, `search-fieldset`,
  `role-button-context`. They fail without the fix.
