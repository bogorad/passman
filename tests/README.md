# Passsman synthetic corpus

`corpus.ts` preserves all 88 report scenarios, their variants, required and
forbidden outcomes, and one acceptance owner per scenario. Supporting owners
do not duplicate acceptance authority. `fixtures.ts` provides shared synthetic
pages and named mutation actions. No fixture value is a real credential.

This harness tests an unfinished implementation. `executableVariants` records
only connected behavior assertions; the remaining variants stay `planned`.
Structural tests and page-loading tests do not count as feature acceptance.

## What can run now

- Node structural tests check the manifest against the preserved report,
  ownership, variant pages, and temporal fixture definitions.
- Playwright installs the test-only extension in a disposable Chromium profile.
  It calls the production collector, lifecycle and filler, and separately checks
  fixture infrastructure. Synthetic approvals in this entrypoint prove DOM fill
  behavior, not native host authorization.
- Separate rules/lifecycle tests run production libraries against fixture pages.
  The native suite loads the packaged extension and a separate synthetic native
  executable through Chrome's actual native messaging transport.
- The test extension has no native-host permission or vault. Its synthetic fill
  commands must never enter a production package.

The browser runner starts its HTTP server on `127.0.0.1` with an ephemeral port.
It uses an isolated profile under this module's `tmp/` and closes both server
and browser before removing the profile. It never uses a person's browser
profile. Two separately started fixture servers provide distinct origins for
future frame and effective-port policy tests. Fake hostnames belong to
`example.invalid`; those cases must not use external network services.

## Run on HPE only

The package scripts are coordinated with the contracts owner. The expected
entry points from this module directory are `npm run test:unit` and
`npm run test:browser`. Build `tests/extension/background.ts` and `probe.ts` as
browser IIFEs into `build/test-extension/`, and copy its manifest there before
the browser suite. The harness uses bundled Chromium by default. Set
`PASSSMAN_CHROMIUM_EXECUTABLE` to an absolute available Chromium executable
when HPE provides one. Set `PASSSMAN_HEADED=1` only when an appropriate display
is available. Do not run these commands on nix-sp.

The browser reporter writes `tmp/corpus-results.json`. It distinguishes:

- `planned`: the production-behavior assertion is not connected;
- `executable`: the production-behavior assertion exists;
- `outcome`: the observed result of that exact assertion in this run;
- `infrastructure`: harness results that never count as behavior passes.
- `additionalChecks`: native, fill, lifecycle and mapping tests outside named
  corpus variants, with their individual results and durations.

Tests titled `native:`, `fill:`, `rules browser:` or `lifecycle browser:` provide
additional evidence but do not silently satisfy a whole report matrix variant.
The real toolbar popup requires Playwright's `PW_CHROMIUM_ATTACH_TO_OTHER=1`
setting; source: [upstream guidance](https://github.com/microsoft/playwright/issues/26693).
Normal tabs at `popup.html` are rejected by the production sender check and are
not a substitute for this acceptance test. The native suite also requires
`build/passsman-fixture-host` and `build/passsman-e2e-shim`; see
[`native/README.md`](../native/README.md). The configurable fixture supplies
rejection cases, while the E2E shim automatically accepts valid synthetic
requests. Counter checks prove first-request PIN and later approval behavior;
they do not prove the real host dialog or installed desktop-lock connection.

An executable assertion must use `behavior: <ID>/<variant>` as its exact title.
Add the corresponding key to `executableVariants` only when that test exists.
Unknown or duplicate result titles must not become implicit acceptance. Record
real browser versions and raw results with the release evidence; this directory
does not keep mutable pass counters in source.

## Connect the implementation

Use the production collector and filler through a test-only entry point; do not
write a second detector inside tests. Use the shared `src/contracts/index.ts`
types and validators. Fixture IDs and `data-fixture-field` attributes are test
oracle handles, not detector features or authorization. Assert grouped roles,
flow, permitted assignments, forbidden writes, and the observed final outcome.

Run mutations through `window.fixtureActions.<name>()` on the synthetic page.
Use the ordered `driverSteps` for each scenario to decide when to prepare,
approve, mutate, commit, or inspect native state. Page-owned fixture actions
are not extension commands. Origin policy, grant replay, capture, generation,
save/update, and PIN tests need their actual feature drivers; a rendered login
page does not prove them.

Keep fixture validity and feature correctness separate. For example, the D12
infrastructure test proves that an input event replaces the next field. Its
production behavior test must prove that the filler stops before the next
write and reports `partial` or `cancelled`. Similarly, the D02 probe proves
Chrome exposes a closed root, not that production discovery handles it.

Every feature owner supplies its behavior assertions and fixes. The release
owner runs the full matrix, reports metrics and residual limitations, and
requires zero unauthorized-origin releases and forbidden-role assignments.
Automatic submission and Firefox remain outside this Chrome-first milestone.
