# Browser tests on raw CDP

Decision (operator): the repository uses no browser automation library.
Browser work uses raw CDP only.

Change:
- `extension/tests/cdp/`: a small CDP client on the Node 24 `WebSocket`, a
  launcher for the system Chromium (`PASSSMAN_CHROMIUM_EXECUTABLE`) with a
  temporary profile under `extension/tmp/`, element search with strict
  matching, and a `node:test` runner with a 30 s default timeout.
- The 9 browser spec files in `extension/tests/chromium/` run on this client.
  The test names and the checks did not change. A self-test proves that the
  matchers fail when they must.
- The vault-e2e register tool (`tests/vault-e2e/tools/register/register.mjs`)
  drives the Bitwarden web vault through raw CDP. Its browser profile is in
  the run folder, and it is removed on every exit.
- The old package, its config, its reporter and all text about it are
  removed. The Nix npm hash is updated.

Checks: 249 browser tests pass (244 specs and 5 self-tests), 252 unit tests
pass, `nix build .#extension` and `nix flake check` pass. The vault-e2e write
tests on spino pass (61 checks). No test browser stays after a run.

Reason: the operator does not permit the old library.
