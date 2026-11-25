# Integrated threat model v4 draft

Produced `docs/policy-draft/threat-modeling/integrated-threat-model-4.md` (ITM
v2.0, draft, not adopted) as the successor to `integrated-threat-model-3.md`,
by copying the predecessor and applying the agreed amendment set of 2026-08-26
(consistency review, Vaultwarden role-change sweep, operator rulings) — nothing
outside the amendments was changed.

Decisions and changes carried in:

- Recorded three standing principles as new §1.4 (malware is a tool, not a
  scenario class; an authentication ceremony inside a compromised environment
  is not a mitigation; no single-user temporary privilege elevation).
- S-16 rewritten: machine-minted admin-known master passwords mean registry
  compromise yields vault plaintext (transitional posture by ruling
  2026-08-26); identity-linking exposure; second escrow domain
  (PROVISIONER-010) with no Anytype revocation; `vw-reconcile` create-only so
  rotation is broken; PIN ruling of 2026-08-21 with mandatory host-side
  lockout.
- S-11 rescoped: routine corporate path has no phishable credential
  (device-identity SSO bridge to Zitadel); administrative FIDO2 tokens dropped
  in favour of distributed consensus outside the laptop path (mechanism TBD);
  rating left marked for operator re-derivation.
- S-05 clarified (vault no longer resident in Corporate; no rating change).
- §5.12 re-derived: invisible routine authentication, hardware tier without
  admin access, split-vault target state with out-of-VM guard
  (`hp-elite/chrome-ext/passsman/`, Policy §19.7 #50).
- Reality corrections: S-19 no server FDE (confidentiality component left
  marked for operator re-derivation), S-20 single-address ingress, S-24 shared
  Dirty exits, S-27 fallback integrity gating shipped fail-closed.
- Downstream: S-12, S-14 (consensus as the two-person-control direction),
  S-25, §5.4, Part 6 item 7, Part 7, Part 4 register rows.
- Header now companions Policy Revision 007 and logs the changes from ITM v1.0.

Not committed; draft awaits operator review of the two open re-derivations.
