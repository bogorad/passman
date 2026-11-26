# ADR SERVER-026: Host-Side Password Generation

Upstream: paranoid-ngo `d6cfa491`
`docs/adr/server/026-host-side-password-generation.md`
Upstream status: Accepted (first recorded 2026-07-16).

## Why this binds Passman

Passman generates passwords through its host broker. This ADR sets the
generation method and the boundary between generation and vault writes.

## Decision (Passman-relevant parts)

Generate user passwords on the host with `rbw generate --diceware <N>`.
`N` is the word count. Capitalize each word, join the words with hyphens
and add a number to the first word. An accepted service ADR may define
a scoped format exception.

Generation alone needs no vault unlock and does not read or write the vault.
Saving as a named vault entry is a separate, deliberate action that requires
vault unlock.

## Consequences for Passman

- Passman keeps pending generation and explicit save confirmation on the host.

Omitted: Deployment, host, network, provisioning, evidence. Upstream ADR binds.
