# Passman synthetic corpus

[`corpus.ts`](corpus.ts) records the 88 scenarios from the
[external report](../research/README.md). Each scenario lists variants, required
and forbidden outcomes, and an acceptance owner.
Owner names in `corpus.ts` identify implementation work areas.
[`fixtures.ts`](fixtures.ts) provides synthetic pages and named mutations.
Use only synthetic values.

## What the suites cover

- Unit tests check the manifest, fixture variants, and temporal definitions.
- Playwright loads a test extension in an isolated Chromium profile. It
  exercises the production collector, lifecycle, and filler. Synthetic approval
  in this extension tests DOM behavior. The test extension has no native host
  permission or vault.
- The native suite ([`native.spec.ts`](chromium/native.spec.ts)) loads the
  packaged extension and separate synthetic hosts through the browser's real
  native messaging transport. Each test picks a name in the popup list. The
  synthetic host then acts as broker and fake Dux and
  approves or denies. The configurable host supports denial, wrong PIN, a
  later denial, and a second match. The shim approves valid requests
  automatically. The suite does not test the Dux plugin, the user service, or
  the sockets.

The browser runner uses loopback HTTP with an ephemeral port and a disposable
profile. It closes the browser and server before cleaning up. Two fixture
servers can model distinct origins or ports. Use `example.invalid` for fake
hostnames and keep the fixtures off external services.

The Ask Jev payload builder, and the rules that Jev roles become, have their own browser suite ([`jev.spec.ts`](chromium/jev.spec.ts)). It uses the production code on made-up forms and never calls Jev or the host. The native suite has three Ask Jev tests that use the synthetic host. The host answers with roles that it picks by input type only.

The Ask Jev payload builder and the rules that Jev roles become have their own browser suite ([`jev.spec.ts`](chromium/jev.spec.ts)). It uses the production code on made-up forms and never calls Jev or the host. The native suite has three Ask Jev tests that use the synthetic host. The host answers with roles chosen by input type only.

## Run the tests

Install dependencies with `npm ci` and run `npm run test:unit` from the
repository root. The full browser suite needs a Playwright Chromium build.
Use `npx playwright install chromium` or set
`PASSSMAN_CHROMIUM_EXECUTABLE` to an absolute Chromium executable path.
Chromium is a test runner. The release target is desktop Chrome.

Build the browser test hosts from `native/`:

```bash
mkdir -p ../build
go build -o ../build/passsman-fixture-host ./cmd/passsman-fixture-host
go build -o ../build/passsman-e2e-shim ./cmd/passsman-e2e-shim
```

From the repository root, run `npm run test:browser`. The script builds both
native test hosts and both extension packages before it starts Playwright. Set
`PASSSMAN_HEADED=1` for a visible browser
when a suitable display is available. The native suite sets
`PW_CHROMIUM_ATTACH_TO_OTHER=1` to attach to the real toolbar popup.
A regular tab at `popup.html` fails the production sender check.
See the [Playwright issue](https://github.com/microsoft/playwright/issues/26693).

To run one file, add its name: `npm run test:browser -- native.spec.ts`.
Run the native suite headless against a system Chromium with
`PASSSMAN_CHROMIUM_EXECUTABLE=/path/to/chromium`. The hosts take their
settings from the environment that `native.spec.ts` sets. See the
[synthetic host contract](../native/README.md#synthetic-native-hosts).
No test here shows a real Dux popup. Dux popup focus on Sway needs its own
live check.

## Add a behavior assertion

Use the production collector and filler through the test entry point.
Fixture IDs and `data-fixture-field` attributes are test oracles. Check the
grouped roles, assignments, forbidden writes, and result. Run timed mutations
through `window.fixtureActions.<name>()` in the order in `driverSteps`.

Use the exact title `behavior: <ID>/<variant>` and list its key in
`executableVariants` only when the assertion exists. The reporter writes
`tmp/corpus-results.json`. It separates planned and executable variants,
observed outcomes, infrastructure checks, and additional checks. A page load
or a fixture probe does not establish production behavior.

For D12, the fixture probe shows that an input event replaces the next field.
The production assertion must show that the filler stops before the next
write. Check `partial` or `cancelled` as applicable. For D02, the probe checks
Chrome access to a closed shadow root. Production discovery needs its own
assertion. Browser, host, and PIN behavior each need a driver for that boundary.
