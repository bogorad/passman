// Disposable synthetic test host with explicit allow/deny controls.
package main

import (
	"os"
	"passsman/native/internal/fixturehost"
)

func main() {
	os.Exit(fixturehost.Run(fixturehost.Configured, os.Args, os.Getenv, fixturehost.Stdio{}))
}
