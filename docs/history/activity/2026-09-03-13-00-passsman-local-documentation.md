# passsman: local documentation started, and two rulings recorded

## What the operator asked

Read the prelim design at `hp-elite/chrome-ext/passsman/` and prepare to
discuss it. Then: "start creating local documentation" in that directory. Then
two rulings, both 2026-09-03: "the passman will live in the following
workspaces: internet, research, dev. never in corp. however, research-wks is
firefox. if is different, so we need to add FUTURE-PLAN for it, do not
implement ff-extension yet." And: "there is no more corp-xray. fix the docs,
remove the routes." The operator also had one statement about the
PROVISIONER-006 laptop seed removed from the new documents.

## What was found before writing

- The knowledge catalog, the ADR index, and Beads have no entry for this work.
  The vault ownership draft and the 2026-08-26 threat model name the directory
  the design of record for the target vault client, open decision #50, not to
  be implemented now.
- The design's two code anchors had drifted; the Waybar precedent and the
  per-role container data are real but live elsewhere now.
- The master-password mechanism in the design's section 13 and the open vault
  ownership question are one decision, and the agent's PIN verification has to
  follow the HP-ELITE-007 store or the two locks drift apart.

## What changed

- New in `hp-elite/chrome-ext/passsman/`: `README.md` as the directory index and
  status; `records-audit-2026-09-03.md` with the record positions, the
  conflicts, the absences, and the verified code facts; `open-decisions.md` as
  the living list of six operator decisions; `FUTURE-PLAN-firefox-research.md`
  for the Research variant, a plan only.
- In the design document: the two stale anchors corrected in place with a dated
  note, and the 2026-09-03 workspace ruling added to section 9 as a dated
  amendment quoting the operator.
- Route material and the PROVISIONER-006 seed statement were removed from the
  new documents before commit, on the operator's instruction.
- Not changed: any ADR, the catalog indexes, Beads, code. Adding a catalog
  pointer and a Bead is pending operator authorization.

## Why this shape

The operator's rule is to read the records before the code and to record an
absence as a finding. The directory now carries its own status, its conflicts
with accepted records, and its open decisions, so the next discussion starts
from written evidence rather than from the design alone.

## Communication note

`robot-send list-rooms` on nix-sp lists only the `nix` room today. The
2026-08-26 order to use the `paranoid` room could not be honored from this host,
so reports went to `nix` with that caveat stated.
