# Provisioner work consolidated into one block

The operator requested one provisioner work block after the printer rewrite.
Codex performed this consolidation directly, without subagents. The cancelled
Radarr request remains cancelled.

## Result

**`dpl-3673` — Provisioner: intent, credentials, packages and fleet delivery**
is the sole active provisioner root. It contains **29 unfinished records,
including the root: 28 open and one deferred**. There are 24 direct children;
VM sizing remains inside Developer VM automation, and three recovery tasks
remain inside key recovery.

Eleven records moved directly under this root: `dpl-pjvt`, `dpl-4bm6`,
`dpl-6h80`, `dpl-51c2`, `dpl-dbwa`, `dpl-cpr4`, `dpl-ujbv`,
`dpl-sxfp.42`, `dpl-sxfp.43`, `dpl-sxfp.44`, and `dpl-o0t4.3`.
The first ten came from the duplicate app group; the last is the printer
package producer. Its printer requirements and consumer dependencies remain.

The grouping-only `dpl-m297.1` is closed as superseded. It retains only its
closed test-suite history. This is not an implementation completion claim.
The existing sequence is now expressed by dependency links: completed tests,
then credential generation, then Developer VM automation.

Printer runtime and coordinated physical lifecycle remain in Printing.
Server runtime and access operations remain in Server. These boundaries follow
the existing source ownership; no architecture or ADR changed.

## Corrected contracts

| Record | Concrete remaining work |
| --- | --- |
| `dpl-pjvt` | Complete the accepted intent-authority cutover. Reuse the existing UUID records, serialized writer, comparison render and carry; preserve data migration, parity proof, code and cutover ordering. |
| `dpl-4bm6` | Decide only the local SIM intent-record lifecycle left unresolved by PROVISIONER-008. Snapshot refresh and shared display-time matching already exist; the old ingest-time identity mandate contradicts the accepted ADR. |
| `dpl-6h80` | Implement the documented device-disable impact confirmation on both pages. Permanent-only danger-zone placement does not cancel that separate requirement. |
| `dpl-51c2` | Provide normal person/device creation entry points, without reopening completed legacy-page work or inventing SIM creation scope. |
| `dpl-dbwa` | Resolve the documentation mismatch between the implemented access-log presence feed and the ADR's webhook wording. An ADR edit still requires its exact authorization. |
| `dpl-ujbv` | Implement provisioner VM intent automation and sizing, reusing existing manually declared server runtime. Remove the obsolete fixed count of two VMs. |
| `dpl-vt7k`, `dpl-zmex` | Preserve the real Matrix and recovery work while removing active ownership or prerequisite claims about cancelled `dpl-1kmb`. |

The three existing polling/error-display bugs remain open because source still
contains the defects. Completed source was not turned into new implementation
or human-verification-only tasks.

The review used the
[provisioner service bundle](../server/knowledge/provisioner.md),
[delivery bundle](../docs/knowledge/provisioner-delivery.md),
[PROVISIONER-008](../docs/adr/provisioner/008-marchon-provisioner-control-plane.md),
[web-app contract](../provisioner/WEB-APP.md), collector source, and the
[September 22 printer playbook](../docs/from-printer-os-to-fully-provisioned-system.md).
The knowledge bundles continue to describe the same technical owners and
authorities; live Beads owns the changed work grouping.

## Verification and the dead-link repair

All 16 planned issue updates match canonical readback. The 33 captured records
were compared with their before-state and plan. Each moved record has exactly
one intended parent. Existing non-parent dependencies were preserved. The
closed test-suite contract stayed unchanged, and no completed record was reopened.

The final wider check found two old blocking links from `dpl-huht` to deleted
`dpl-165w` and `dpl-6cvk`. Canonical issue display hid those rows, while
the inventory still exposed them. The normal removal command could not resolve
the deleted target. As in the
[printer repair](2026-09-22-23-29-printer-beads-redo.md), the exact rows were
saved and a guarded database operation removed only those two rows. The
audit-lock contract, valid prerequisites, parent, monitoring requirements and
operator activation/reboot gates are unchanged. Decision comment:
`01a0cb1b-6ecd-7196-a377-8a119a5fa774`.

Final active-record joins show no missing dependency target or invalid parent.
The dependency graph has no cycle. There are zero in-progress or stale
in-progress records. The single-block check would have failed before this
change: eleven records had different owners and the duplicate container was
still active.

Jev `jev-1.13.0` checked the grouping, printer producer/lifecycle ownership,
and the cutover, SIM, disable-confirmation and UI-defect classifications.
Grouping probability was 0.98, with confidence 0.97; printer-producer ownership
was 0.99/0.99. The other selected classifications were 1.0 probability, with
confidence 0.99 for the cutover and 1.0 for the others. Usage was 3,095 input
and 306 output tokens. These are judgments over supplied evidence, not
independent verification. Codex made the final decisions. Exact lookup,
dependency and count checks used deterministic comparisons.

Before-state, plan, Jev request/response, exact repaired rows and final audit
are retained in `tmp/paranoid-ngo-agent/beads-cleanup-2026-09-22/provisioner-single-block/`.
This is live Dolt-server verification, not a separately committed history
snapshot.

## Current totals

| Block | Unfinished records, including its root |
| --- | ---: |
| Provisioner — `dpl-3673` | 29 |
| Server — `dpl-m297` | 17 |
| Laptops — `dpl-v8be` | 15 |
| Printing — `dpl-o0t4` | 13 |
| Passsman — `dpl-8gdn` | 7 |
| Build/test reliability — `dpl-6okr` | 6 |
| Phone research — `dpl-icx7` | 1 |
| **Total** | **88** |

The total is **82 open, five deferred, one blocked, and zero in progress**.
The original cleanup still has **30 closures from its original 112 records**.
Closing the newly created duplicate grouping container is additional and must
not be reported as a 31st original-record closure. Explicit cancellations
`dpl-1kmb` and `dpl-4hia` remain closed.

Only Beads and supporting documentation changed. No application source, ADR,
secret, build, test suite, runtime service, deployment, physical action, Git
publication, or Beads sync/export/import/push/pull was performed. This review
makes no new runtime, physical, human or performance acceptance claim. The
modified Beads interaction log was preserved without manual edits.

Completion notice: the Signal sender returned exit 0 and timestamp
`1790114235316`. It did not print the expected `message sent!` line, so no
resend was attempted. This is a sender acknowledgement, not observed recipient
display or a read receipt. All direct command sessions for this review ended.
