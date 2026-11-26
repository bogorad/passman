# Docs and browser spec for the wave1 code

Date: 2026-11-26.

## Change

- Updated README, DESIGN, IMPLEMENTATION-STATUS, THREAT-MODEL, knowledge,
  native README, packaging README, and tests README to match the wave1 code:
  user service with `native` and `dux` sockets, relay, `native-match`,
  `passman-dux/1` wire format with explorer, sleep watcher, in-memory PIN.
- Removed the settled "Dux disconnected" item from `open-decisions.md`.
- Rewrote `tests/chromium/native.spec.ts` for the pick-then-approve UI. Removed
  `PASSSMAN_FIXTURE_ROOM` and the Zenity helper `host-dialog.ts`.

## Check

- `npm run typecheck:tests` and `npm run test:unit` pass.
- `npm run test:browser -- native.spec.ts` passed 8 of 8 with the system
  Chromium (`PASSSMAN_CHROMIUM_EXECUTABLE`), headless, against the synthetic
  hosts. No installed service or Dux plugin took part.

## Open

- `packaging/manifest.json` and the native host template still say "room".
- `HelperPIN` in `native/pin.go` is unused old code.
- Other browser specs were not run.
