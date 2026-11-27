# Detect diagnostics report every group (0.2.7)

Date: 2026-11-27 22:03 CET. Branch: `w027`.

## Report

On a live page the broker journal showed
`diag: detect origin=… flow=none groups=2 fields=[]`. In code, `flow=none`
with no fields means no group was selected and every group had
`non-authentication` (`content.ts:64`, `diag.ts:16-23`). A local fixture of
the same page passes, so the live page differs, but the line does not say
why: it has no blockers, no context flags, no flow scores and no field
visibility.

## Fix

- The detect diag body reports every group of the frame (max 8), not only
  the selected one. For each group: the selected flow, the top 3 flow
  candidates with scores, blockers, context flags (`login`, `register`,
  `reset`, `change`, `challenge`, `negative`, `mixed`, only the true ones),
  and fields (max 32) with index, type, role, evidence codes, `visible` and
  `editable` as the classifier uses them.
- Fixed codes and numbers only. The existing `diagCode` filter still drops
  any non-code text. No label, name, id, value, URL path or query reaches
  the journal.
- The broker validates the new body strictly (bounded sizes, code pattern,
  fixed context list, booleans, scores 0-10000) and writes the summary line
  plus one `diag: detect-group` line per group.
- Native protocol `passsman/5` to `passsman/6` on both sides, in `AGENTS.md`
  and in `native/README.md`. Product version `0.2.6` to `0.2.7` in
  `packaging/manifest.json`. `DESIGN.md`, `THREAT-MODEL.md`,
  `native/README.md` and `IMPLEMENTATION-STATUS.md` updated.

## Ask Jev live confirmation

Ask Jev was confirmed working live by the operator on 2026-11-27 (Amazon
sign-in step 1, email field chosen at confidence 1.00, fill status filled).

## Tests

- TS unit: new test builds two groups through the production classifier
  from labels and names, checks the body lists both with blockers, context
  flags, scores and visible/editable, and asserts the label string, the
  field name and the fixture marker never appear in the body JSON.
- Go: new tests accept a two-group body (login plus ambiguous with
  `contradictory-flow`) and a `flow=none` body with two non-auth groups,
  check the summary plus `detect-group` journal lines hold only codes, and
  assert no label text appears. Rejection tests cover oversized groups,
  candidates, blockers, non-code values and missing fields.
- Existing diag tests updated for `allGroups` and still pass.

## Checks

- `npm run typecheck && npm run typecheck:tests`: pass.
- `npm run test:unit`: 224 passed, 0 failed.
- `PASSSMAN_CHROMIUM_EXECUTABLE=/run/current-system/sw/bin/chromium npm run test:browser`: 162 passed.
- `cd native && test -z "$(gofmt -l .)" && go vet ./... && go test -count=1 ./...`: pass.
- `cd native && go test -race -count=1 .`: pass.
