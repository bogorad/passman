// Disposable interactive host: real host dialogs with synthetic credentials.
// An extension-origin argument serves one native connection. Explicit --listen
// serves authenticated room bridges with host desktop-lock observation.
package main

import (
	"os"
	"passsman/native/internal/fixturehost"
)

func main() {
	os.Exit(fixturehost.Run(fixturehost.Interactive, os.Args, os.Getenv, fixturehost.Stdio{}))
}
