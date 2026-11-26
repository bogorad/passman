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
- The native suite loads the packaged extension and separate synthetic hosts
  through the browser's real native messaging transport. The configurable host
  supports denial cases. The shim approves valid requests automatically.
- Optional interactive tests use real Zenity windows with synthetic data.
  This UI belongs to the current code. The target replaces it with Dux.

The browser runner uses loopback HTTP with an ephemeral port and a disposable
profile. It closes the browser and server before cleaning up. Two fixture
servers can model distinct origins or ports. Use `example.invalid` for fake
hostnames and keep the fixtures off external services.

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
go build -o ../build/passsman-interactive-host ./cmd/passsman-interactive-host
```

From the repository root, run `npm run test:browser`. It builds both extension
packages and starts Playwright. Set `PASSSMAN_HEADED=1` for a visible browser
when a suitable display is available. The native suite sets
`PW_CHROMIUM_ATTACH_TO_OTHER=1` to attach to the real toolbar popup.
A regular tab at `popup.html` fails the production sender check.
See the [Playwright issue](https://github.com/microsoft/playwright/issues/26693).

The interactive suite also needs `PASSSMAN_INTERACTIVE_UI_TESTS=1`,
an isolated X11 `DISPLAY`, `GDK_BACKEND=x11`, `xdotool`, `maim`, and an
absolute `PASSSMAN_INTERACTIVE_ZENITY` path. See the
[synthetic host contract](../native/README.md#synthetic-native-hosts).
These tests exercise the existing host UI. Dux popup focus on Sway
needs its own live check.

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
