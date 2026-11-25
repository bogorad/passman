# Passsman study summary (read-only, 2026-11-26)

No Jev was used. Sources: all 16 Markdown files in the folder, package.json,
packaging/manifest.json, the source layout, related records, ADR parts, Beads.

## 1. What the product is

- Passsman is a Manifest V3 Chrome/Chromium extension plus a Go native host.
  It replaces the Bitwarden browser extension on the HP Elite laptops.
- The extension is not a password manager. It understands login forms and
  injects approved credentials. It has no vault and no credential cache.
- The host owns everything secret: matching, account choice, approval, unlock,
  release, password generation, pending state, save/update.
- Chain: extension, Chrome Native Messaging, small bridge, Unix socket,
  host credential broker, `rbw` (Bitwarden CLI) to Vaultwarden.
- Rule: host approval comes BEFORE `rbw get`. The approval is a host-owned
  ALLOW / DENY popup that shows the browser-reported origins. ALLOW covers one
  operation only.
- Why replace Bitwarden's extension: its vault and unlock state live inside the
  browser, which is the thing the design does not trust. Passsman moves trust
  to the host and the room (nspawn container) boundary.
- Different from other managers: one lock indicator in the host top bar (not in
  Chrome), a separate six-digit vault PIN inside the first popup, the extension
  exists only where the host socket exists (Internet = Chrome, Developer =
  Chromium; Corporate never; Research = Firefox, future plan only).
- Trust model: the page is hostile. The browser sees the password after
  approval ("transient browser exposure"), never "securely erased".

## 2. Vocabulary (project's own terms)

host credential broker; smart autofill; host-side approval / approval before
extraction; ALLOW / DENY popup; vault PIN (separate six-digit); first request /
later requests; desktop unlock / desktop lock; manual Lock; lock indicator
(red closed / green open padlock); "Form detected, but vault locked" overlay;
passive locked-state detection; in-field request icon; fill plan (value-free);
opaque field handle; one-use grant / operation grant; origin-bound
authorization; top origin vs frame origin; approved cross-origin frame;
native bridge / room bridge / NMH shim; paranoid-credential-agent; pending
generation / pending store; save/update confirmation; combined design
(selected 2026-09-05); mapping, site rule, manual field; abstention;
fixture host / E2E shim (always YES) / interactive host (real Zenity,
synthetic credentials); room (`work`, `private`="Internet", `research`,
`developer`); the 88 scenario rows (corpus); transient browser exposure.

## 3. Status (as of records; latest activity 2026-09-05, Beads 2026-10-15)

- 2026-08-19: first commit "pass-man". 2026-08-21: lock indicator, PIN, affordance
  ruled. 2026-08-26: Policy Rev007 §12.2 and ITM v4 §5.12 name the folder the
  design of record (Policy §19.7 #50). 2026-09-03: docs, audit, workspace ruling.
- 2026-09-05: epic `dpl-8gdn` authorized ("recommended combined", swarms),
  foundation `cfc8bae9`; branch merged to `dev` (`02f6291f`), branch retired.
- Implemented in source: contracts, detector/classifier, Chrome lifecycle and
  frame registry, guarded filler, flow engine, rules/mappings/localization,
  MV3 worker/content/popup, Go broker, real `rbw` and Zenity adapters,
  encrypted pending store, peer policy, room bridge, interactive test host.
- Tested (HPE, 2026-09-05 14:03 UTC): 140 Chromium tests, 111 TS unit tests,
  Go race suite, 5 binary builds. 92 corpus variants pass; 53 of 145 planned.
  3 real-dialog X11 tests passed separately.
- Live proof, synthetic only: temporary Chrome extension in `pers-browser` on
  HPE (ID `hgnbpfgmpgoojlacnhknkcehcopngpfg`, `/opt/passsman-prototype/extension`);
  approval popup, one PIN, fill, two-account chooser.
- Not done: real vault; production vault-PIN provisioning (needs generated-
  secrets playbook); trusted desktop-session lock wiring; protected pending-key
  delivery; generator/writer composition; first-item registration; OTP
  provider; service/socket install; room policy and native manifests;
  Developer Chromium; Corporate/Research denial proof; stable extension ID;
  full 88-row coverage; Naturgy test unverified (assets returned text/html).
- Beads 2026-10-15: operator deferral. Closed: dpl-xs11, .1, .2, .3, .10, .11.
  Deferred: dpl-8gdn, .4 to .9.
- Open decisions (open-decisions.md): durable vault ownership/escrow; vault-PIN
  provisioning; Research/Firefox vault and KASM; passkeys and TOTP generation;
  pending-state policy. Selected: combined approach, separate vault PIN.
- Records conflict (audit): PROVISIONER-006 and HP-ELITE-007 still say shared PIN.

## 4. Name origin

Not documented. Folder was named `pass-man` at first commit (2026-08-19);
the operator wrote "the passman" on 2026-09-03; "passsman" (three s) appears
from the 2026-09-03 docs on, with no explanation. Treat the spelling as
unexplained (a deliberate unique token is plausible, but unevidenced).

## 5. Inventory for a standalone repo

### (a) The folder `hp-elite/chrome-ext/passsman/`
- 114 tracked files, about 665 KB; 16 Markdown (116 KB of it is the unchanged
  research input). Layout: native/ (39 files: Go broker, 5 cmds, fixturehost,
  systemd `.in` templates, go.mod), src/ (7 dirs, TS), tests/ (14), packaging/
  (5), research/ (2), root docs, package.json, package-lock.json, tsconfig.json.
- `.gitignore` excludes `node_modules/`, `build/`, `tmp/`. None of them exist
  now (checked). Retired build/tmp evidence is in the ignored archive
  `tmp/paranoid-ngo-agent/passsman-retired-20260905T173929/` (not in git).
  Evidence paths cited in docs (`tmp/final-regression-...`) are gone from the
  folder. `hp-elite/chrome-ext/` holds only this folder.
- Git history: 10 commits touch the folder (since 2026-08-19).

### (b) Related files OUTSIDE the folder
- hp-elite/knowledge/current-state.md (lines ~2828-2850): status entry + link.
- docs/policy-draft/vaultwarden-ownership-and-escrow.md: names it design of record.
- docs/policy-draft/threat-modeling/integrated-threat-model-4.md (§5.12): same.
- docs/adr/provisioner/006-vaultwarden-per-person-vault-identity.md: vault
  identity, PIN, transitional admin master password; also Bitwarden extension seed.
- docs/adr/hp-elite/007-screen-unlock-pin-and-session-lock.md: desktop PIN, lock.
- docs/adr/hp-elite/005-yubikey-runtime-and-passkey-policy.md: passkey boundary.
- docs/adr/server/026-host-side-password-generation.md: generation vs save.
- docs/adr/project/012-production-cutover-readiness.md: cutover-gated item.
- docs/security/2026-10-06/TRIAGE-2026-10-15.md, CONSISTENCY_AUDIT.md: deferral;
  PIN-split consistency notes.
- activity/: 2026-08-26-integrated-threat-model-v4-draft, 2026-09-03-13-00-
  passsman-local-documentation, 2026-09-05-12-25-worktree-cleanup, -14-10-
  combined-foundation, -15-04-browser-implementation, -16-04-interactive-host-
  prototype, -17-09-live-approval-and-multiple-match, -17-41-branch-retirement,
  2026-09-22-22-22-beads-tree-cleanup, -23-03-beads-reanalysis, -23-53-
  provisioner-single-block. (History; copy or link.)
- activity/2026-11-25-* andy notes were NOT matched; unrelated.
- scripts/hpe-click (+ Justfile `hpe-click`, docs/agents/justfile-targets.md:184):
  uses socket `/run/passsman-live-input.sock` for HPE live-test clicks.
- docs/beads-issues.jsonl (21 matches), .beads/interactions.jsonl (3 lines):
  Beads exports.
- docs/policy-draft/media/v8/slave-logs/*.cxa.log (3 files): incidental mentions.
- Referenced but not about it: hp-elite/fleet.nix (browserRoles),
  hp-elite/browser-containment.nix, hp-elite/hosts/hp-final/workstation.nix
  (custom/hpe-bluetooth pattern), hp-elite/knowledge/index.md, DEPLOY.md,
  scripts/hp-elite-pin-change.sh, scripts/update-pin-reset.sh,
  provisioner/GENERATED-SECRETS-PLAYBOOK.md.
- "host credential broker"/"smart autofill" search found only passman-related
  files already listed (plus activity beads notes).

### (c) Beads IDs
dpl-8gdn (epic, deferred); children .1 .2 .3 .10 .11 closed; .4 .5 .6 .7 .8 .9
deferred; dpl-xs11 (research intake, closed). Old IDs cited by ADR (dpl-24u.16,
dpl-y8q.61.6) are not found.

### (d) Dependencies that break in a standalone repo
- Relative doc links: `../../knowledge/index.md`, `../../knowledge/current-state.md`,
  `../../fleet.nix`, `../../DEPLOY.md`, `../../../docs/adr/{project/012,
  provisioner/006,hp-elite/007,server/026}*.md`, docs/policy-draft/... paths.
- Code: no import leaves the folder (`../../src/...` in tests stays inside).
  package.json and go.mod are self-contained (go.mod: Go 1.24, no deps).
- Toolchain: docs say Node/Chromium come from the pinned Nixpkgs rev
  `531670d871c0e29724a02f3cbcac170adc65b58c` of the main repo flake; no flake
  or shell.nix in the folder. A new repo needs its own flake/devshell.
  `PASSSMAN_CHROMIUM_EXECUTABLE` must be set.
- Build/test run on HPE only (repo rule); no Justfile target for passsman exists.
  HPE deploy goes through repo `just` deploy (`git archive` of a commit);
  prototype lives at `/opt/passsman-prototype/` on HPE.
- Host runtime ties: `hp-elite-pin` helper, `hp-elite-lock.client/.supervisor`
  lock records, `/home/<user>/.hp-elite/screen-unlock-pin`, `/etc/passsman/host.json`,
  `/run/paranoid/credential-agent.sock`, Waybar custom module in workstation.nix,
  nspawn rooms from fleet.nix and browser-containment.nix.
- Provisioner hooks: none in code. Doc-level only: generated-secrets playbook for
  any vault-PIN field; PROVISIONER-006 seeds the Bitwarden extension (would need
  removal for Internet/Developer when Passsman ships). No secrets in folder.
- Project rules that follow the code: no Bash inside .nix; ADRs read-only;
  nix-sp build ban (lifted for server/doc per recent commit 386cc7cb, but
  folder docs still say "never nix-sp").
