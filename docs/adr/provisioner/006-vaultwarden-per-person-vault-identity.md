# ADR PROVISIONER-006: Per-Person Vaultwarden Vault Identity And Delivery

Upstream: paranoid-ngo `d6cfa491`
`docs/adr/provisioner/006-vaultwarden-per-person-vault-identity.md`
Upstream status: Accepted and operator-locked 2026-07-16.

## Why this binds Passman

Passman's host broker uses Vaultwarden. This ADR defines the per-person
identity and initial credentials for that backend. It also owns the existing
Bitwarden browser seed contract.

## Decision (Passman-relevant parts)

- The provisioner registry owns per-person vault identity. Every person
  has a `for-public` login. Researchers also have an isolated `for-kasm`
  login. Vault identity follows the stable person UUID across renames.
- The provisioner generates the credentials and delivers them in encrypted
  records. The 32-character master password is a maximum-entropy random
  secret seeded into the client. Users never type it. The initial six-digit
  `pin` serves both vault unlock and desktop unlock.
- The vault uses no second factor. Any consumer that gates vault contents
  with the six-digit PIN must enforce a strict local attempt limit.
- The one-time Bitwarden extension seed uses the provisioned master
  password and initial PIN. Corporate Chrome receives `for-public`.
  Research Firefox receives `for-kasm`.
- A desktop PIN change saves the new value in the encrypted `for-public.pin`
  field and leaves the master password and existing browser vault-unlock
  state intact. An administrator reset replaces the desktop PIN and the
  corresponding local vault-unlock state.
- Administrator and server access to vault contents is transitional. New
  work must avoid relying on that access long term. Vault ownership and
  escrow are open, as is the choice of a user-set PIN. Until that PIN choice
  is made, the provisioned initial PIN remains the rule.

## Consequences for Passman

- The broker uses the provisioned per-person credential contract.
- A change to credential delivery or browser seeding requires an upstream
  ADR update.

## Known tension

The upstream contract seeds both routes from one PIN field. The 2026-09-05
Passman ruling requires a separate vault PIN. Production seeding, delivery
and change or reset for the separate PIN remain open.

Omitted: Deployment, host, network, provisioning, evidence. Upstream ADR binds.
