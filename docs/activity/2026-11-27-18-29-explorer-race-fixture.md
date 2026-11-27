# Explorer test timed out in race builds

The fake `rbw` runs the test executable once per command. Go's race runtime
waits one second before each child exits. The first hinted open ran seven
commands, with the two final item reads in parallel. It took 6.15 s and
exceeded the Dux test client's 5 s read deadline.

A timing probe received the fake extension's hint in both runs. Changing
only the child setting to `GORACE=atexit_sleep_ms=0` reduced the first open
to 145 ms. The [command fixture](../../native/adapters_test.go) sets this
option for its synchronous helpers. The test still exercises the full socket
exchange, cold index build and original deadline.
