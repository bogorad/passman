# Password generation

## Status

Accepted 2026-11-26. Deferred: not in version 1.

## Decision

- The broker generates passwords on the host with
  `rbw generate --diceware <N>`. `N` is the word count.
- Format: capitalize each word, join the words with hyphens and add a number
  to the first word.
- Generation alone needs no vault unlock and does not read or write the
  vault.
- Saving a generated password as a vault item is a separate step. The user
  confirms it in the Dux popup. It needs `rbw` unlocked.
- The pending generated value stays on the host until it is saved, cancelled
  or expired.

## Why

- Host generation keeps the value out of the browser until the user decides
  to use it.
- A separate save step stops a page from creating vault items without a
  deliberate user action.

## Consequences

- The existing pending-generation code in `broker/` stays as a library until
  this feature is scheduled.
