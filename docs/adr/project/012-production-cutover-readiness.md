# ADR PROJECT-012: Production Cutover And Go-Live Readiness

Upstream: paranoid-ngo `d6cfa491`
`docs/adr/project/012-production-cutover-readiness.md`
Upstream status: Accepted 2026-10-09.

## Why this binds Passman

The cutover checklist covers the split-vault client architecture. It also
sets production readiness criteria for the vault credentials Passman uses.

## Decision (Passman-relevant parts)

- All blocking criteria must pass before devices enter production or
  production services accept real data. Interim use must preserve the
  protection that data already had.
- Section 5 lists `split-vault-client-architecture-50` as non-blocking but
  cutover-gated.
- Rotate Vaultwarden user master passwords and PINs at the server and in the
  registry. Revoke old credentials at their provider or registry. Confirm
  that each person set a new PIN and that the old PIN opens no vault.
- Keep administrative and infrastructure credentials out of per-person
  Vaultwarden vaults.

## Consequences for Passman

- Passman source work alone cannot establish production readiness.
- The per-person vault backend must use production credentials at cutover.

## Known tension

The PIN rotation item treats the vault and desktop PIN as one value. The
2026-09-05 Passman ruling calls for a separate vault PIN.

Omitted: Deployment, host, network, provisioning, evidence. Upstream ADR binds.
