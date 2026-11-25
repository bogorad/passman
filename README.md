# passsman: split-vault client for the laptop browsers

Source and local documentation for the browser credential-fill extension and
its host-side credential broker. This directory is the design of record for the
target vault client: Policy Rev007 §12.2 and Integrated Threat Model v4 §5.12, both dated
2026-08-26, point here, and the owning open decision is Policy §19.7 #50.

## Status, 2026-09-05

- **Implementation authorized and underway.** Epic `dpl-8gdn` owns the full
  combined scope. This increment starts the foundation; the operator does not
  expect a finished product from it.
- **No delivery claim.** Source work does not prove installation or behavior
  in the intended browser profiles. PROJECT-012 still lists
  `split-vault-client-architecture-50` as non-blocking but cutover-gated.
- [Local knowledge map](knowledge.md) and [combined plan](PLAN-chrome-combined.md)
  route the work. ADRs remain unchanged. The September 3 audit preserves dated
  evidence, including its former absence-of-code/catalog findings.
- [Implementation status](IMPLEMENTATION-STATUS.md) distinguishes connected
  prototype code, library components and remaining host/fleet work.
  [Threat model](THREAT-MODEL.md) records permissions and current limits.
- The native source now includes real `rbw`/Zenity adapters, encrypted pending
  generation and a separate flow protocol. Installation, protected key and
  writer composition, browser proof and host-bar proof remain open.
- A separate interactive test host uses real host dialogs with synthetic
  credentials, including an authenticated room-socket mode. The temporary
  Internet Chrome extension is loaded on HPE; the temporary host approval/fill
  and multiple-match chooser are proven with synthetic credentials in the
  [implementation status](IMPLEMENTATION-STATUS.md). The always-YES test
  shim remains available for unattended tests.

## Operator rulings

- 2026-08-21, historical interaction rule: one lock indicator in the system top bar, red closed and green
  open, click to toggle; unlock with the existing six-digit registry PIN; no
  second factor; the extension exists only where the indicator does. Recorded
  in the design document, sections 9 and 13. The September 5 ruling below
  replaces the shared PIN and separate Unlock action; status colors stay.
- 2026-09-03: "the passman will live in the following workspaces: internet,
  research, dev. never in corp. however, research-wks is firefox. if is
  different, so we need to add FUTURE-PLAN for it, do not implement
  ff-extension yet." This supersedes the 2026-08-21 workspace set of
  "internet and developer". See
  [the future plan](FUTURE-PLAN-firefox-research.md).
- 2026-09-03: "there is no more corp-xray. fix the docs, remove the routes."
  These documents carry no route material.
- 2026-09-05: “adjust the scope to recommended combined.” The supplied report
  defines the full technique and feature scope in the combined plan. The
  operator authorized immediate execution with swarms. Chrome/Chromium first,
  Firefox deferred, Corporate excluded.
- 2026-09-05: assume credentials for each user are pre-generated for now.
  This transitional backend assumption does not settle durable vault ownership
  or require a finished product from the initial increment.
- 2026-09-05, latest vault interaction: use a separate six-digit vault PIN in
  the first password request's host **ALLOW / DENY** popup after desktop
  unlock. Later requests still require approval, without PIN, until desktop
  lock. No separate Unlock action or routine five-minute PIN expiry. Manual
  Lock, restart and reset remain revocation cases. Direct host UI is current;
  notifications are optional future work. The deployed shared-PIN records and
  generated credentials are unchanged; separate vault-PIN provisioning remains
  an explicit [reconciliation task](open-decisions.md#2-separate-vault-pin-and-request-approval--selected).

## Documents

| File | What it is |
| --- | --- |
| [knowledge.md](knowledge.md) | Local map of authority, ownership, state boundaries and verification. |
| [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md) | Dated source snapshot and explicit integration/acceptance gaps. |
| [THREAT-MODEL.md](THREAT-MODEL.md) | Source-grounded trust boundaries, permissions and limits. |
| [SOURCES.md](SOURCES.md) | Implementation provenance, pinned dependencies and HPE build entrypoints. |
| [tests/README.md](tests/README.md) | The 88-scenario manifest, executable behavior assertions and Chromium harness. |
| [PLAN-chrome-combined.md](PLAN-chrome-combined.md) | Full combined target, eleven-child work map and browser acceptance. |
| [chromium-smart-autofill-host-credential-broker.md](chromium-smart-autofill-host-credential-broker.md) | Host broker, `rbw` boundary, approval before extraction, lock indicator and PIN behavior. |
| [research/README.md](research/README.md) | Provenance for the unchanged supplied input; not a rulebook or test result. |
| [records-audit-2026-09-03.md](records-audit-2026-09-03.md) | What the accepted records say about this design, where they conflict with it, what is absent, and the verified code anchors. Dated evidence. |
| [open-decisions.md](open-decisions.md) | Selected combined scope, transitional credentials and unresolved long-term choices. |
| [FUTURE-PLAN-firefox-research.md](FUTURE-PLAN-firefox-research.md) | The Research workspace variant on Firefox. A plan only; not implemented. |

## Workspaces

| Room in `fleet.nix` | Role | Browser | Passsman target |
| --- | --- | --- | --- |
| `work`, shown as "Work" | `corporate` | set per machine | Never |
| `private`, shown on the bar as "Internet" | `personal` | Google Chrome | Yes, Chrome extension |
| `research` | `researcher` | Firefox | Future plan, not implemented |
| `developer` | `developer` | Chromium | Yes, Chromium extension |

Room and browser facts come from the desktop room list and the `browserRoles`
block of `hp-elite/fleet.nix`, as read on 2026-09-03.

## Records this design depends on

- PROVISIONER-006: the vault identity, the `pin` field, the no-second-factor
  ruling, the open PIN-provenance question, and the transitional admin-known
  master password.
- HP-ELITE-007: the unchanged desktop PIN store and helper. Its shared-PIN
  wording describes deployment before the new scoped Passsman ruling.
- SERVER-023: the Vaultwarden runtime.
- SERVER-026: host-side password generation and its separate save operation.
- PROJECT-006: one `systemd-nspawn` container per browser role, native Wayland.
- HP-ELITE-005: YubiKey FIDO stays unavailable to user sessions; any passkey
  here would be vault-held.
- `docs/policy-draft/vaultwarden-ownership-and-escrow.md`: the open ownership
  question and the invariants that hold regardless.
- `activity/2026-08-26-vaultwarden-move-is-half-applied.md`: the vault serves
  the Internet workspace, possibly Developer later; Corporate is SSO-only.

## Boundaries

- [packaging/README.md](packaging/README.md) covers the unpacked prototype and
  native installation contract; [native/README.md](native/README.md) covers
  broker adapters, production composition and the synthetic test host. Use
  disposable profiles for
  current verification. No installed-service or production release is implied.
- ADRs are read-only for agents. Conflicts are listed in the audit; amendments
  are operator-gated.
- Builds and tests run on HPE, never on nix-sp.
- No secret value belongs in this directory.
