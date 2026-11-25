# Beads reanalysis and grouping

Historical checkpoint: 22 September 2026, after the operator's instruction to do the review personally, use judgment, and close work already present in code. No subagent was used in this review phase. This report supersedes the [earlier cleanup checkpoint](2026-09-22-22-22-beads-tree-cleanup.md).

The later [printer rewrite and count correction](2026-09-22-23-29-printer-beads-redo.md) records the cancellation of dpl-1kmb and replaces the printer contracts below. The [provisioner consolidation](2026-09-22-23-53-provisioner-single-block.md) then unifies provisioner ownership and records the latest count: 88 unfinished records, with 82 open, five deferred, one blocked, and zero in progress. The tables below remain this earlier checkpoint.

## Result

I reviewed all 92 remaining contracts personally and closed nine more records. The complete cleanup has **29 closures** from the original 112 records. **83 original records remain**, plus **four grouping-only epics**, for **87 current records: 75 open, 11 deferred, 1 blocked, and 0 in progress**.

The four containers introduce no implementation requirements. Existing IDs, priorities and deferrals are preserved. The printer epics are open, with no active worker claim. The sole blocked issue is SOT account mapping and durable binding, dpl-0ig7.4.

Code-complete work is closed under the operator's explicit rule. Administrative closure does not turn unperformed deployment, physical, human, or performance checks into passing evidence. Remaining records have missing code, unresolved decisions, documentation changes, or actual operational work. In particular, a prepared ZFS configuration is not an installed storage migration.

## Groups

There are seven top-level roots. The provisioner-app group is inside Server; the rows below count it separately to avoid double counting. Server's complete tree contains 29 records.

| Area | Group root | Records |
| --- | --- | ---: |
| Laptop delivery | `dpl-3673` | 18 |
| Server services and operations | `dpl-m297` | 17 |
| Provisioner app (inside Server) | `dpl-m297.1` | 12 |
| Laptop behavior | `dpl-v8be` | 15 |
| Printing and scanning | `dpl-o0t4` | 11 |
| Passsman | `dpl-8gdn` | 7 |
| Build and test reliability | `dpl-6okr` | 6 |
| Phone research | `dpl-icx7` | 1 |

## Nine additional closures

| Issue | Reason and evidence limit |
| --- | --- |
| `dpl-mv5o` — Laptop-side generation and SOPS escrow of Matrix and Anytype encryption keys | Local generation and encrypted escrow for both apps are recorded as built/proven in accepted PROVISIONER-010. Transport was expressly outside this ticket. |
| `dpl-75l5` — Diagnose Huly hang after selecting toto69 | The diagnosed Huly fix is in deployed 8fb93e26; later Corporate login opened saved work. The old exact toto69 screenshot remains unperformed and was waived. |
| `dpl-y8q.89` — Server: deploy Huly in a Docker MicroVM at huly.kx-71.com | The infrastructure was delivered and all seven children are closed. Further application-workflow work was outside the epic. |
| `dpl-4hia` — HPE Corporate Anytype screenshot by Signal | Explicit operator cancellation of the old one-shot screenshot request. No image capture or send is claimed. |
| `dpl-8gdn.2` — Passsman: Combined semantic detector and flow classifier | Detector/collector/autocomplete/assignment code is present. Broader corpus/performance proof is not claimed. |
| `dpl-o0t4.1.1` — Enforce WAN administration and printer-only LAN isolation | WAN-only key administration, stable port roles and disabled-LAN isolation are in code; the September 22 base-device report supports them. |
| `dpl-lm24` — Give gb his correct setup phrase and complete his installation | The correct phrase/package already worked; there was no remaining software repair. Actual phrase handover and installation are not claimed. |
| `dpl-3673.7` — Enrol babushka: VM, image, registries and channel document done; ZITADEL, Matrix and Forgejo remain | Obsolete checklist retired. Remaining Matrix enrollment is explicitly owned by dpl-vt7k; access work remains under dpl-0ig7. |
| `dpl-sxfp` — Provisioner e2e test suite: Go over the real HTMX API | The real-HTTP Go suite is implemented. The three unfixed product bugs moved to dpl-m297.1; VM sizing stays under dpl-ujbv. |

The earlier 20 closures remain closed: `dpl-t6sk`, `dpl-0ig7.2`, `dpl-8gdn.3`, `dpl-new-iso`, `dpl-eqdj`, `dpl-kw29`, `dpl-zdmc`, `dpl-sna2`, `dpl-xlq5.4`, `dpl-cklu.6`, `dpl-y8q.89.6`, `dpl-g1lc`, `dpl-yv10`, `dpl-0b5d`, `dpl-fgms`, `dpl-m291`, `dpl-cklu.7`, `dpl-xlq5.5`, `dpl-cklu`, `dpl-xlq5`. Their individual reasons remain in live Beads and the earlier linked receipt. All 29 close states were reread from live Beads at this checkpoint.

## Scope and ownership corrections

- Changed 51 parent links. No issue was renamed merely to match its new parent. The deleted general server, laptop-execution and bake parents no longer own any surviving issue.
- Reused the delivery, printing, Passsman, Bluetooth, recovery, access, storage and audit groups. New containers are Server, Provisioner app, Laptop behavior, and Build/test reliability.
- Kept the accepted provisioner order: the delivered test suite, then credentials, then VM automation. Moved VM sizing to the VM-automation owner and preserved the three real UI bugs directly under the app group.
- Narrowed dpl-x3x4 to correcting the proposed Matrix SSO document. Removed the superseded centrally delivered recovery-key/transient-custody requirements.
- Replaced dpl-zmex's rejected draft directions with accepted PROVISIONER-010. Encryption, person-scoped storage, normal replacement delivery and the server-sops interim are settled. Consilium checks and unfinished delivery/recovery remain.
- Kept Matrix producer and normal consumer wiring together in dpl-vt7k, including the old babushka Matrix-enrollment remainder. Completed local generation and intake were not reopened.
- Required encrypted scan rooms in dpl-5e07. Narrowed dpl-hwz7 to uncached HPE build access under the current HPE-only rule.
- Updated the printer-adapter epic to the three missing implementation paths. Its old checkpoint incorrectly said the base had not booted; the September 22 report records eMMC boot without SD.
- Corrected stale in-progress checkpoint text and stale child counts. Updated the first-machine acceptance bundle's work pointer from deleted dpl-24u to live owners.

## Every retained record

These are work requirements, not claims that a fresh runtime failure was reproduced today. Existing source/runtime evidence and implementation gaps were read at their recorded proof level.

### Laptop delivery

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-1kmb` — Fleet repair: give every fielded booth the Anytype unlock phrase it never shipped with | open | `dpl-3673` | Fielded Anytype booths still need their existing unlock phrase delivered through the supported consumer path. |
| `dpl-3673` — Provisioner — installer, provisioning packages, and fleet update delivery | open | root | Groups the remaining installer, encrypted-package, recovery and fleet-delivery work. |
| `dpl-51n` — Write the final fleet evidence | deferred | `dpl-3673` | The final fleet evidence and acceptance map still need reconciliation; older history explicitly preserves this documentation task. |
| `dpl-5vy8` — The orphaned person1/person2 TLS packages need two operator rulings before the gate can pass | open | `dpl-3673` | The orphaned person1/person2 TLS packages still need the recorded operator decisions and resulting cleanup. |
| `dpl-8f3v` — Channel documents keep no history — previous generation unreconstructable after each publish | open | `dpl-3673` | Channel publication still needs durable prior-generation history for reconstruction. |
| `dpl-9p6n` — Channel-document orphans reappeared after dpl-gg1a was closed on a zero reading | open | `dpl-3673` | Recurring orphan channel documents need reconciliation and prevention. |
| `dpl-9sp3` — Installer environment is the only unsilenced NixOS boot; installed system is already quiet | open | `dpl-3673` | The installer environment still needs the quiet-boot behavior already present in the installed system. |
| `dpl-b2tg.2` — The bake and publish path does not require the post-install boot check | open | `dpl-3673` | The bake/publish path still lacks enforcement of its required post-install boot check. |
| `dpl-eziw` — Channel documents are not enforced: babushka polled 404 every minute, five handles still have none | open | `dpl-3673` | Provisioning still needs to enforce channel-document coverage instead of leaving devices polling missing documents. |
| `dpl-ik8x.6` — Edge identity pin for set fetch: ADR 011:239-246 unimplemented, design needed | open | `dpl-3673` | The accepted set-fetch identity pin has no completed implementation. |
| `dpl-mssn` — Recovery delivery: Tails executable (6-digit PIN, program fresh YubiKey, drive LUKS re-key) plus throwaway cf-pages | open | `dpl-szph` | The recovery executable and temporary delivery site still need implementation. |
| `dpl-szph` — Implement PROVISIONER-004: signing-key SOPS backup + KEY-BOOT loss-rotation replacement | open | `dpl-3673` | Groups the unfinished signing-key backup and KEY-BOOT replacement delivery. |
| `dpl-tdns` — KEY-BOOT loss-replacement runbook (admin plus user) | open | `dpl-szph` | The administrator and person-facing KEY-BOOT loss/replacement runbook remains unfinished. |
| `dpl-ub6q` — hpe-ship-cache can stall silently for up to an hour with no timeout or progress signal | open | `dpl-3673` | Cache shipping still needs bounded waits and useful progress/failure reporting. |
| `dpl-ugp1` — LUKS keyslot rotation for KEY-BOOT replacement: re-key to a fresh secret, revoke lost key, no re-encryption | open | `dpl-szph` | The fresh-secret LUKS keyslot rotation/revocation path remains unfinished. |
| `dpl-vt7k` — Deliver Matrix credentials and wire fielded laptop initialization | open | `dpl-3673` | Matrix account/credential production and normal field initialization remain unwired; this now includes the old babushka Matrix-enrollment remainder. |
| `dpl-x3x4` — Matrix: align the proposed SSO document with the accepted laptop ruling | open | `dpl-3673` | Two passages in the proposed SSO document still contradict the accepted fielded-laptop direction. |
| `dpl-zmex` — Application-key escrow: resolve recovery authority and finish replacement delivery | open | `dpl-3673` | Consilium authorization remains undecided; accepted escrow transport, replacement delivery and recovery integration remain unfinished. |

### Server services and operations

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-0ig7` — Server: complete role-based application access and prevent enrollment gaps | open | `dpl-m297` | Source access repairs exist, but unresolved SOT account bindings and remaining access/enrollment work are not implemented merely by publishing that code. |
| `dpl-0ig7.4` — Restore SOT application access after successful Corporate login | blocked | `dpl-0ig7` | SOT still needs owner decisions on account mappings, missing accounts and durable bindings. |
| `dpl-0nzc` — Server root to ZFS impermanence migration (current ext4 fallback; refines dpl-y8q.9) | deferred | `dpl-m297` | Actual server storage migration remains unperformed; this is an operational change, not only code acceptance. |
| `dpl-73k2` — Off-host audit evidence, journald FSS, and VictoriaLogs access hardening (deferred) | deferred | `dpl-zw27` | The deferred off-host evidence, journald sealing and log-access hardening remain unfinished. |
| `dpl-8qfo` — Deliver the per-VM LiteLLM virtual key into the Developer VM guest | open | `dpl-m297` | The Developer VM still needs its per-VM LiteLLM virtual key delivered to the guest. |
| `dpl-huht` — Enable audit lock mode (operator-gated) with reboot-scoped rollback plan | open | `dpl-zw27` | The hardening module still selects audit=true rather than lock; the rule/test/runbook change is not in code. |
| `dpl-lgt2` — Cutover + acceptance proof (ZFS impermanence, ext4 fallback, SOPS, human sign-off) | deferred | `dpl-0nzc` | The physical ZFS cutover/reboot remains unperformed; the server has not been migrated by source preparation. |
| `dpl-m297` — Server — service access, infrastructure and operations | open | root | New server backlog container; the provisioner-app group is its child. |
| `dpl-m2zc` — Developer lease-alias ingress log floods with false denies (kernel ACKs missing socket UID) | open | `dpl-m297` | Lease-alias ingress logging still produces the false-denial flood. |
| `dpl-nrgy` — Removing a person leaves their Nextcloud account behind and the next guest restart 502s cloud | open | `dpl-m297` | Person removal still needs correct Nextcloud retirement and restart-safe reconciliation. |
| `dpl-rv82` — Coordinator cutover prep: install ZFS root + carved /boot, keep ext4 fallback | deferred | `dpl-0nzc` | The ZFS root and carved /boot still need the actual authorized installation/cutover preparation. |
| `dpl-s00a` — Deploys share one staging directory, so a lane can ship a revision it never verified | open | `dpl-m297` | Deployment still needs isolated staging so concurrent lanes cannot ship the wrong revision. |
| `dpl-uuidmon` — Implement Xray principal source monitoring and encrypted Matrix admin notifications | open | `dpl-m297` | The proposed principal-source monitor is absent from the current service tree. |
| `dpl-uuidmon.5` — Integrate source contracts, documentation, verification, and Marchon build gate | open | `dpl-uuidmon` | The closed component work has not become an integrated monitor in the current source tree. |
| `dpl-uuidmon.6` — Operator-gated Matrix room, deployment, fault isolation, and recipient proof | open | `dpl-uuidmon` | The monitor's actual room/setup/service activation path remains unimplemented and depends on that integration. |
| `dpl-zumw` — Repair the Developer VM owner-access playbook | open | `dpl-m297` | The Developer VM owner-access procedure still needs its documented authority and identity corrections. |
| `dpl-zw27` — Server kernel and audit hardening rollout (ADR 019) | open | `dpl-m297` | Audit lock activation and deferred evidence hardening remain distinct unfinished work. |

### Provisioner app (inside Server)

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-4bm6` — MTXC is the source of truth: every grab updates local data | open | `dpl-m297.1` | MTXC refreshes still need to update the local authoritative data consistently. |
| `dpl-51c2` — Adding a device is only possible from an error screen | open | `dpl-m297.1` | The ordinary device-add path is missing outside the error screen. |
| `dpl-6h80` — The contract requires a Disable impact confirmation that neither page has | open | `dpl-m297.1` | The required Disable impact confirmation is missing on both pages. |
| `dpl-cpr4` — Credential generation in the provisioner app (incremental lifecycle) | open | `dpl-m297.1` | The web app still needs incremental generation/preservation of credentials for new intent. |
| `dpl-dbwa` — ADR deviation: presence comes from the log, not the webhook PROVISIONER-008 names | open | `dpl-m297.1` | Presence still follows the log path rather than the binding webhook contract; that discrepancy remains unresolved. |
| `dpl-m297.1` — Provisioner app — control plane, credentials and VM intent | open | `dpl-m297` | New container for existing provisioner control-plane, credential and VM-intent work. |
| `dpl-pjvt` — The provisioner app is not the authority, and a device created there is not a device | open | `dpl-m297.1` | The app is not yet the complete device/intent authority promised by its contract. |
| `dpl-sxfp.12` — Developer VM specs editable: RAM and cores changeable at any time | open | `dpl-ujbv` | Editable VM RAM/core intent and effective deployment handling are not implemented. |
| `dpl-sxfp.42` — List poll focus guard never ran: CSP blocks htmx trigger filters | open | `dpl-m297.1` | CSP still prevents the poll-focus trigger filter from running. |
| `dpl-sxfp.43` — Device page read-only model branch renders a refused edit as saved | open | `dpl-m297.1` | The read-only model branch still presents a refused edit as saved. |
| `dpl-sxfp.44` — Create forms and intent-page printer rows still fail silently after B4 | open | `dpl-m297.1` | Create forms and printer rows still have silent-failure paths. |
| `dpl-ujbv` — Developer VM automation from provisioner intent | open | `dpl-m297.1` | The provisioner still lacks complete Developer VM records and automation. |

### Laptop behavior

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-24u.17` — ble-virt | open | `dpl-v8be` | Two concrete Bluetooth policy defects remain; completed hardware/source work is not being repeated. |
| `dpl-24u.17.12` — Bluetooth bridge sets hp.policy.* but the live nodes carry none, so the scope restriction is inert | open | `dpl-24u.17` | The intended hp.policy metadata is not attached to the live nodes that need it. |
| `dpl-24u.17.13` — Empty hardcoded approved-devices list in /etc shadows the /persist copy the policy really reads | open | `dpl-24u.17` | The hardcoded /etc approved-device list shadows the persistent policy list. |
| `dpl-e75b` — Start laptop-local LibreChat after late consumer delivery | open | `dpl-v8be` | Late delivery of a LibreChat consumer still needs to start the laptop-local service. |
| `dpl-e8dw` — getty@tty1 start limit: a person mashing Ctrl+C through the launch can leave the console dead | open | `dpl-v8be` | Repeated launch interruption can exhaust the console getty start limit. |
| `dpl-eptt` — Developer lease widget fires multiple open requests per press (missing debounce) | open | `dpl-v8be` | One lease-widget press can still issue multiple requests; debounce remains absent. |
| `dpl-k6yx` — best_candidate cannot tell a failed scan from an empty one, and all three cost ten minutes | open | `dpl-v8be` | Wi-Fi selection still cannot distinguish a failed scan from an empty scan without the long wait. |
| `dpl-lfc9` — A sleeping laptop and a broken laptop look identical from the server | open | `dpl-v8be` | Suspend/resume reporting and reliable field evidence still need to distinguish sleep from a broken laptop. |
| `dpl-nrv0` — Update icon in the top bar | open | `dpl-v8be` | The requested update indicator in the top bar remains unfinished. |
| `dpl-rmuv` — HPE: screen never blanks on idle, reported 2026-08-27 evening | open | `dpl-v8be` | The reported idle-screen blanking failure remains unresolved. |
| `dpl-roqv` — Developer lease expiry is indistinguishable from a broken network to the person holding it | open | `dpl-v8be` | The person still cannot distinguish lease expiry from a general network failure. |
| `dpl-uoxt` — Investigate Felix laptop failure to sleep on lid close and overnight battery drain | open | `dpl-v8be` | Felix's lid-close sleep failure and battery drain still need diagnosis. |
| `dpl-v8be` — Laptops — desktop, input, power and session behavior | open | root | New container for the existing laptop desktop, input, power and session backlog. |
| `dpl-w84z` — toto69: touchpad stopped working, reported 2026-08-27 | open | `dpl-v8be` | The external-mouse policy fix is complete; the separate internal I2C touchpad failure remains unresolved. |
| `dpl-yih9` — hpe: dangling nspawn journal symlinks accumulate under /var/log/journal forever | open | `dpl-v8be` | Dangling nspawn journal links still lack safe lifecycle cleanup. |

### Printing and scanning

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-0xfl` — Receive LAN-local scans and forward through the exact drop route | open | `dpl-o0t4.1` | The adapter still lacks configured scan intake, protected spool and exact-drop forwarding. |
| `dpl-1jhl` — Own-cloud print/scan: server broker, scan-to-Matrix robot, per-printer Xray adapters | deferred | `dpl-o0t4` | The deferred server broker, route and encrypted scan-delivery work remains unimplemented. |
| `dpl-3u9n` — Routes/ACLs for broker + scan drop; keep egress policy | deferred | `dpl-1jhl` | The exact broker/drop routes and access rules are not implemented. |
| `dpl-5e07` — Matrix scans: provision an encrypted room and bot identity | deferred | `dpl-1jhl` | The encrypted scan room and supported bot crypto/membership setup remain unimplemented. |
| `dpl-8xvy` — CUPS/IPPS print-broker service on the server | deferred | `dpl-1jhl` | The central CUPS/IPPS broker is absent from the inspected manifests. |
| `dpl-cdpt` — Expose broker-only reverse IPPS path to the LAN printer | open | `dpl-o0t4.1` | The broker-only secure reverse connection to the printer remains unimplemented. |
| `dpl-cptd` — Provision per-device Xray identity and exact adapter ACL | open | `dpl-o0t4.1` | Per-adapter Xray runtime identity and exact access configuration remain unimplemented. |
| `dpl-ksym.1` — Corporate booth print client for the server print broker | deferred | `dpl-o0t4` | The Corporate room still lacks the managed broker print client/queue. |
| `dpl-mjbk` — Scan robot: watch drop, sanitize, post to Matrix | deferred | `dpl-1jhl` | The scan validation, sanitization and encrypted Matrix delivery worker remains unimplemented. |
| `dpl-o0t4` — Printing — own-cloud print/scan and printer adapters | open | root | Groups the still-unimplemented end-to-end printing and scanning system. |
| `dpl-o0t4.1` — Printer adapter — finish Xray, reverse printing and scan intake | open | `dpl-o0t4` | The base OS is complete; per-device Xray, reverse printing and scan intake still need code. |

### Passsman

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-8gdn` — Passsman: implement the combined Chrome extension and host credential broker | open | root | The prototype exists, but the following production connections and missing fixtures remain real work. |
| `dpl-8gdn.4` — Passsman: Explicit authorized filling and frame policy | open | `dpl-8gdn` | The content adapter does not provide the approved cross-origin frame exposure connection. |
| `dpl-8gdn.5` — Passsman: Host broker, native bridge and PIN lock lifecycle | open | `dpl-8gdn` | Trusted desktop-session events, separate vault-PIN provisioning and the protected real-host composition remain unwired. |
| `dpl-8gdn.6` — Passsman: Complex authentication, OTP and controlled save/update | open | `dpl-8gdn` | Empty-vault registration, real-vault pending state and remaining production flow/recovery adapters are unfinished. |
| `dpl-8gdn.7` — Passsman: User mappings, site rules, localization and manual field selection | open | `dpl-8gdn` | Automatic selector learning from a clicked field is not implemented. |
| `dpl-8gdn.8` — Passsman: Chrome/Chromium installation, room isolation and lock UI | open | `dpl-8gdn` | Stable production identity, native endpoints and installation into the intended room profiles are not wired into Nix. |
| `dpl-8gdn.9` — Passsman: Full combined-scope browser acceptance and release artifacts | open | `dpl-8gdn` | Fifty-three planned executable variants and the remaining complete release/fixture coverage still need implementation; it is not only a human sign-off ticket. |

### Build and test reliability

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-0wau` — Test assertions bound to source text drift when the text moves out of Nix | open | `dpl-6okr` | Source-text assertions still depend on text that moved out of Nix. |
| `dpl-2iob` — eval-tests: developer-vm-prep-source.sh is red because the runner never exports SOPS_AGE_KEY_FILE | open | `dpl-6okr` | The relevant test runner still needs to provide the required SOPS age-key environment. |
| `dpl-6okr` — Build and test reliability — runners, fixtures and HPE build access | open | root | New container for existing build/test infrastructure defects. |
| `dpl-hwz7` — Restore uncached build access on HPE within the current host policy | open | `dpl-6okr` | The recorded uncached HPE build-access defect still needs a supported fix/recheck; another build host is not an accepted workaround. |
| `dpl-r89e` — A red test can hide the tests behind it, and hosts can run different suites | open | `dpl-6okr` | The runner still needs reliable complete-suite execution after a failing test and consistent host coverage. |
| `dpl-ydvq` — eval-tests: xray-egress-research-acl.sh calls nix eval without --extra-experimental-features | open | `dpl-6okr` | The Xray evaluation test still omits its required experimental-feature flags. |

### Phone research

| Issue | Status | Parent | Concrete remaining work |
| --- | --- | --- | --- |
| `dpl-icx7` — GrapheneOS-via-NixOS derivative viability research: blockers, probes, adoption decision | open | root | The requested GrapheneOS/Robotnix viability investigation and adoption decision remain unfinished. |

## Evidence and decision method

The binding authorities were the live AGENTS chain, project knowledge bundles, SERVER-007, PROVISIONER-010 and the existing topic ADRs. No Beads-lifecycle ADR was found. ADRs were not edited. Current source was used to distinguish implemented features from missing connections; file-name matching alone was not treated as completion.

Key source/evidence checks included the [escrow ADR](../docs/adr/provisioner/010-per-person-key-escrow-and-device-recovery.md), [key playbook](../docs/KEY-ESCROW-PLAYBOOK.md), [Huly login/identity record](2026-09-18-15-27-huly-zitadel-execution.md), [Huly activation record](2026-09-19-15-50-huly-calls-activation.md), [printer source](../printer-adapter/configuration.nix), [printer device report](../docs/printer-os-r3s-lts-state-2026-09-22.md), [Passsman implementation record](../hp-elite/chrome-ext/passsman/IMPLEMENTATION-STATUS.md), detector source, and the provisioner's real-HTTP test source. Huly fix 6cb0f2cf is an ancestor of deployed 8fb93e26.

Jev, model **jev-1.13.0**, classified all 92 records by area and checked two five-item disposition batches. This phase used 118,257 input tokens and 9,488 output tokens. Codex made the final ownership and closure decisions. Probabilities and returned confidence are separate values; neither is proof.

Material judgments were resolved explicitly:

| Case | Jev result | Final judgment |
| --- | --- | --- |
| dpl-yih9 | Server: probability 0.95, confidence 0.94 | Laptop behavior: the contract concerns HPE's nested room journal links. |
| dpl-roqv | Server: 0.45; laptop: 0.39; confidence 0.38 | Laptop behavior: the deliverable is the person's visible lease-expiry signal. |
| dpl-vt7k | Provisioner app: 0.54; delivery: 0.34; confidence 0.48 | Delivery: generated packages and field initialization, not the web-app intent model. |
| dpl-51n / dpl-zmex | Unclear: 0.38 / 0.61; confidence 0.30 / 0.55 | Delivery, using the preserved fleet-evidence obligation and accepted escrow ADR. |
| dpl-mv5o | Retain/narrow: 0.52; close: 0.23; confidence 0.37 | Close: the original scope excludes transport, and the accepted ADR records both local implementations as proven. |
| dpl-75l5 / dpl-y8q.89 | Mixed distributions, confidence 0.23 / 0.24 | Close using actual deployment/consumer records, explicit waiver of the exact old profile check, and fresh closed-child traversal. |
| dpl-o0t4.1.1 | Close: 0.47; retain: 0.35; confidence 0.28 | Close under the source-complete rule after direct configuration and dated device-report review. |
| dpl-3673.7 / dpl-sxfp | Consolidate then close: 1.00 / 0.91; confidence 0.99 / 0.87 | Preserve the actual remainder under live owners, then close the delivered/obsolete record. |

Exa was used through its direct API for upstream Beads hierarchy research. [Upstream hierarchy documentation](https://github.com/steveyegge/beads/blob/main/docs/MOLECULES.md) distinguishes parent grouping from blocking relationships. The explicit-parent change in [upstream commit 0b4fffe](https://github.com/steveyegge/beads/commit/0b4fffe00a52b01de5375888c539611d144d2b25) supports retaining old dotted IDs after a move. The historical [reparent issue 2476](https://github.com/steveyegge/beads/issues/2476) was a reason to verify stored parents after every mutation, not a claim that this installed version has that bug.

## Verification and boundaries

All 87 current records are accounted for. There are no unexpected additions, missing survivors, invalid active parents or multiple active parents. Every changed parent was checked with a fresh canonical issue read. All 38 surviving non-parent relationships are unchanged (1 discovered-from, 37 blocks). The live dependency-cycle check returned no cycles. The required stale-work check reported zero in-progress and zero stale records. No surviving resume checkpoint says in_progress.

This is live Dolt-server verification, not a claim about a separately committed Dolt history snapshot. Before-state, exact mutations, Jev responses and the final inventory are retained in the ignored project workbench; live Beads remains authoritative.

Changed surfaces: Beads records, this report, the earlier report's supersession notice, and one knowledge ownership pointer. No application source or ADR changed. No build, test suite, host action, deployment, project-secret mutation, Git publication, or Beads sync/export/import/push/pull ran in this review. The pre-existing untracked `=` file and Beads interaction log were preserved. No subagent was started or resumed for this review; its direct review command sessions are complete.

Completion notices: Signal returned exit 0 and message timestamp 1790111275341. It did not print the skill's expected `message sent!` line, so no resend was attempted. Matrix closeout returned exit 0. These are send receipts, not proof that a person read either message.
