# General username detection (0.2.1)

## Change

- A Russian forum login form (table layout, no labels, field name
  `inmembername`) was read as reauthentication. Only the password was filled.
- New evidence: compound `id`/`name` ending (`classifier.ts`), previous table
  cell label (`collector.ts`, source `row-label`), and more ru/es vocabulary
  (`localization.ts`).
- Fix: Cyrillic form words never matched because `\b` is ASCII only. Form-word
  checks now use Unicode lookarounds. Added ru and es login and register words.
- No lone-text-before-password rule. A prototype filled search and captcha boxes.

## Checks

- Unit tests for compound names, rejects, row labels, form words, vocabulary.
- Browser fixtures `F15/russian-table`, `russian-registration`, `captcha-row`,
  `search-row`.
- Advisory Jev check of each new phrase and suffix. Results did not change code.
