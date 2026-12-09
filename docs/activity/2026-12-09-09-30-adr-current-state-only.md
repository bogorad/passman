# ADRs state only the current decision

Decision (operator order, 2026-12-09): an ADR states only the current
decision. It has no revision history, no dates and no notes on who decided or
approved. Hindsight keeps every ADR version (`hs adr sync`). Activity notes
keep the dated change record. The rule is in `AGENTS.md`, section "ADR
content". The operator chose `AGENTS.md`, not a new ADR.

Change:
- All five ADRs: the Status is one line. Revision sentences, operator notes
  and dates are removed. Wording that referred to an earlier version is
  made current-state.
- `vault-explorer`: Reveal reads the item with `rbw get --raw`, as the
  vault read rule says. The old text said the broker reads only the password
  field.
- Current rules from activity notes, checked against the code, are added:
  the passive count badge (`native-count`), case-insensitive regular
  expression match, the `no-username`/`no-password` stop before the popup,
  the TOTP popup line only when the fill writes the password, list fill
  overwrite with the Dux warning, the `logind` inhibitor lock and fail-closed
  expiry, the scrypt PIN verifier file, private-window mappings in session
  storage, the corrupt mapping file that is never reset, and the one-time
  migration of old Chrome mappings.
- `AGENTS.md`: operator and date notes removed from the rules.

Reason: all ADR versions are in Hindsight, so history in the ADR text only
hides the current rule.
