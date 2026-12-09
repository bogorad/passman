# Passman live tests

This directory is reserved for the live test of the broker, the Dux plugin
and the extension together. It holds no test yet.

The current harness runs on a separate test host. It uses a synthetic `rbw`,
headless Sway, Dux Shell, the real broker with socket activation, and
Chromium with the packaged extension. It is not in this repository yet. See
the [harness activity note](../../docs/activity/2026-12-09-00-39-dux-livetest-harness.md)
and the [0.3.0 activity note](../../docs/activity/2026-12-09-01-44-passman-0.3.0-dux-redesign.md).

Do not use Python in a live test. See [AGENTS.md](../../AGENTS.md#no-python).
