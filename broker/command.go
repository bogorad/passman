package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"path/filepath"
	"time"
)

// Command is host-configured. No request can choose a program or arguments.
// Environment must be an explicit non-secret host environment; output is
// bounded and subprocess stderr is discarded rather than logged.
type Command struct {
	Path        string
	Environment []string
	Timeout     time.Duration
}

// stderrLimit bounds the stderr that one run keeps, so that the rbw-ng JSON
// error object can be read. The text itself is never kept or logged, only the
// fixed error code.
const stderrLimit = 4096

// CommandError is a failed child process. Code is the stable rbw-ng error code
// from a bounded stderr JSON object, or "" when stderr held none. Error() and
// the struct never carry the stderr text.
type CommandError struct {
	ExitCode int
	Code     string
	exit     *exec.ExitError
}

func (e *CommandError) Error() string { return "command-failed" }

// Unwrap exposes the exit status without the child's stderr text, so that
// callers that only care about the exit code keep working.
func (e *CommandError) Unwrap() error { return e.exit }

// Do not embed bytes.Buffer: its promoted ReadFrom would let io.Copy bypass
// Write and the output limit when os/exec drains a subprocess pipe.
type cappedOutput struct {
	buffer bytes.Buffer
	limit  int
}

func (b *cappedOutput) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.buffer.Len() {
		return 0, errors.New("command-output-limit")
	}
	return b.buffer.Write(p)
}
func (b *cappedOutput) Bytes() []byte { return b.buffer.Bytes() }
func (c Command) Run(ctx context.Context, args []string, input []byte, limit int) ([]byte, error) {
	if !filepath.IsAbs(c.Path) || c.Environment == nil || limit <= 0 {
		return nil, errInvalid
	}
	timeout := c.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.Path, args...)
	cmd.Env = append([]string{}, c.Environment...)
	cmd.Stdin = bytes.NewReader(input)
	var out cappedOutput
	out.limit = limit
	cmd.Stdout = &out
	var errOut cappedOutput
	errOut.limit = stderrLimit
	cmd.Stderr = &errOut
	if err := cmd.Run(); err != nil {
		clear(out.Bytes())
		if ctx.Err() != nil {
			clear(errOut.Bytes())
			return nil, ctx.Err()
		}
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			code := parseErrorCode(errOut.Bytes())
			clear(errOut.Bytes())
			return nil, &CommandError{ExitCode: exit.ExitCode(), Code: code, exit: exit}
		}
		clear(errOut.Bytes())
		return nil, errors.New("command-failed")
	}
	clear(errOut.Bytes())
	return out.Bytes(), nil
}

// parseErrorCode reads the "code" of one rbw-ng JSON error object from a
// bounded stderr. The message and every other field are ignored. It returns ""
// for anything that is not a well-formed stable code.
func parseErrorCode(stderr []byte) string {
	if len(stderr) == 0 || len(stderr) > stderrLimit {
		return ""
	}
	var wire struct {
		Code *string `json:"code"`
	}
	if json.Unmarshal(stderr, &wire) != nil || wire.Code == nil {
		return ""
	}
	code := *wire.Code
	if len(code) == 0 || len(code) > 64 {
		return ""
	}
	for i := 0; i < len(code); i++ {
		c := code[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' {
			continue
		}
		return ""
	}
	return code
}
