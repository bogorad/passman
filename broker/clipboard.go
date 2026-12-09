package broker

import (
	"io"
	"os/exec"
	"strconv"
	"time"
)

// Clipboard writes one secret value to the system clipboard. The value never
// enters argv or the environment. The implementation clears its own copy.
type Clipboard interface {
	// Copy writes value and, when clearAfter is above zero, stops the clipboard
	// owner after that many seconds. Copy does not wait for the child process.
	Copy(value []byte, clearAfter int) error
}

// ExecClipboard runs wl-copy with stdin for the value. With clearAfter above
// zero it runs `timeout <N>s wl-copy --foreground --sensitive --type text/plain`;
// with zero it runs `wl-copy --sensitive --type text/plain`.
type ExecClipboard struct {
	WLCopy      string
	Timeout     string
	Environment []string
	// Startup bounds how long Copy waits for an early child exit. Zero uses the
	// default. A child that fails inside this window reports its error.
	Startup time.Duration
}

// clipboardStartup is the default early-exit window for Copy.
const clipboardStartup = 250 * time.Millisecond

// NewExecClipboard resolves wlCopy and timeout against PATH when they are empty.
// A program that cannot be found stays empty and Copy then fails with an error,
// which the broker reports as clipboard-unavailable.
func NewExecClipboard(wlCopy, timeout string, environment []string) ExecClipboard {
	if wlCopy == "" {
		if path, err := exec.LookPath("wl-copy"); err == nil {
			wlCopy = path
		}
	}
	if timeout == "" {
		if path, err := exec.LookPath("timeout"); err == nil {
			timeout = path
		}
	}
	return ExecClipboard{WLCopy: wlCopy, Timeout: timeout, Environment: environment}
}

func (c ExecClipboard) Copy(value []byte, clearAfter int) error {
	if c.WLCopy == "" {
		return errInvalid
	}
	var name string
	var args []string
	if clearAfter > 0 {
		if c.Timeout == "" {
			return errInvalid
		}
		name = c.Timeout
		args = []string{strconv.Itoa(clearAfter) + "s", c.WLCopy, "--foreground", "--sensitive", "--type", "text/plain"}
	} else {
		name = c.WLCopy
		args = []string{"--sensitive", "--type", "text/plain"}
	}
	cmd := exec.Command(name, args...)
	if c.Environment != nil {
		cmd.Env = append([]string{}, c.Environment...)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return err
	}
	copied := make([]byte, len(value))
	copy(copied, value)
	done := make(chan error, 1)
	go func() {
		_, _ = stdin.Write(copied)
		clear(copied)
		_ = stdin.Close()
		done <- cmd.Wait()
	}()
	// Wait a short, bounded time for an early failure such as a missing display.
	// A program that keeps running past the window is treated as running.
	startup := c.Startup
	if startup <= 0 {
		startup = clipboardStartup
	}
	timer := time.NewTimer(startup)
	defer timer.Stop()
	select {
	case err := <-done:
		return err
	case <-timer.C:
		return nil
	}
}
