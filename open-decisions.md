# Decisions and remaining questions

Living list. Operator decisions have a date; unresolved choices are not agent
requirements. ADRs remain read-only. The [combined plan](PLAN-chrome-combined.md)
owns implementation scope; epic `dpl-8gdn` owns work state.

## 1. Current credentials and durable vault ownership

- **Current instruction, 2026-09-05:** assume credentials for each user are
  pre-generated for now. The operator does not expect a finished product from
  this increment. Use the provisioned per-user backend and PIN-gates-agent
  mechanism for the foundation; durable custody is not a blocker.
- PROVISIONER-006 marks administrator-known master passwords transitional.
  New work must not assume durable administrator access to personal vault
  contents. The temporary backend does not settle production ownership/escrow.
- Still open for the eventual transition: person-held, organization-held,
  opt-in escrow or a split by item class, with compatible master-secret delivery
  and recovery. Person-held with optional escrow is a proposal, not an adopted
  rule. Do not add PIN-wrapped master storage just to start current work.

## 2. Separate vault PIN and request approval — selected

- **Operator ruling, 2026-09-05:** the vault uses a separate six-digit PIN.
  Ask for it inside the first password request's host **ALLOW / DENY** popup
  after desktop unlock. Subsequent requests keep ALLOW / DENY without the PIN
  until desktop lock clears authorization. Remove separate Unlock and routine
  five-minute PIN expiration. Use direct host UI now; notifications are optional
  future integration.
- Keep existing status colors and immediate manual Lock. Manual Lock, restart,
  PIN reset/replacement and lost backend agreement revoke authorization; the
  next request verifies again. Host attempt limits and one-operation grants
  remain required. Operation expiry is not vault-PIN expiry.
- PROVISIONER-006's shared `pin` and HP-ELITE-007's desktop verifier remain the
  deployed/provisioning contract. They do not establish a separately delivered
  vault PIN. The prototype follows the scoped operator ruling; ADRs and
  generated credentials are unchanged. Do not point its vault verifier at the
  desktop PIN store or silently copy that PIN.
- Production reconciliation remains open: separate vault-PIN seeding, protected
  verifier, change/reset and delivery without changing the desktop PIN. Any
  generated field change must follow the generated-secrets playbook. The
  pre-generated per-user credential assumption still applies; no real values
  are created or rotated by this source increment. Future person-held secrets
  still need explicit recovery; PIN reset does not itself recover them.

## 3. Research workspace

- The 2026-09-03 ruling puts Research Firefox in the
  [future plan](FUTURE-PLAN-firefox-research.md). No Firefox implementation or
  Research socket/manifest/bar control is part of this Chrome increment.
- PROVISIONER-006 gives researchers an isolated `for-kasm` vault. The future
  variant needs a vault choice and a decision about local Firefox forms versus
  forms inside remote KASM. A local extension cannot inspect a DOM represented
  only as remote-desktop pixels.
- Corporate stays excluded, including Corporate Chromium.

## 4. Passkeys and TOTP generation

- Policy §12.2 asks for passkeys; the original design leaves their implementation
  separate. HP-ELITE-005 keeps YubiKey FIDO unavailable to user sessions. The
  provider choice remains open and is not added to the password engine.
- OTP recognition and approved filling, including segmented controls, are
  required in the full combined epic. TOTP generation from a seed is separate.
  This does not add a second factor to the vault itself.

## 5. Combined approach — selected

**Operator ruling, 2026-09-05:** “adjust the scope to recommended combined.”
The later instruction to reread the whole report and prepare implementation
children confirms its full design in sections 4–11. The operator then authorized
immediate execution with swarms.

This replaces the unresolved fork/emulation choice. Build one coherent
browser-independent core and a Chrome adapter. A wholesale KeePassXC fork and
protocol emulation are not selected. Generation, save/update, OTP filling,
manual fields, mappings, site rules, localization and approved cross-origin
frames remain required. Automatic page-load fill is optional later work;
automatic submission is excluded.

## 6. Generation and pending-state policy

SERVER-026 owns host-side generation and separates it from saving. The epic must
implement host-owned recoverable pending generation before fill and explicit
selected-account save/update confirmation. Exact pending lifetime and recovery
UI belong to that implementation contract. No plaintext persistence or browser
credential cache is allowed. Site hints do not permit truncation or an override
of accepted generation policy. Resolve any incompatible password-shape exception
before that behavior ships.
