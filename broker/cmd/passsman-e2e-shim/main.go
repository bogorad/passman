// Disposable end-to-end host: always approves valid synthetic requests.
package main

import (
	"os"
	"passsman/broker/internal/fixturehost"
)

func main() {
	os.Exit(fixturehost.Run(fixturehost.AlwaysYes, os.Args, os.Getenv, fixturehost.Stdio{}))
}
