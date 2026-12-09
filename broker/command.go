package broker

import (
	"bytes"
	"context"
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
	if err := cmd.Run(); err != nil {
		clear(out.Bytes())
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return nil, exit
		}
		return nil, errors.New("command-failed")
	}
	return out.Bytes(), nil
}
