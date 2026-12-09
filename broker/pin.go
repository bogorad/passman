package broker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// HelperPIN is the historical shared desktop-PIN adapter, retained for old
// adapter tests only. The live Passsman composition uses VaultPIN below.
// Store metadata is used only
// for revocation; this adapter never reads or copies the argon2id verifier.
// All paths/account names and the prompt function are host configuration.
type HelperPIN struct {
	Executable  string
	Account     string
	StorePath   string
	Environment []string
	Prompt      func(context.Context) ([]byte, error)
}

func (p HelperPIN) PromptAndVerify(ctx context.Context) (bool, error) {
	if !filepath.IsAbs(p.Executable) || p.Prompt == nil {
		return false, errInvalid
	}
	pin, err := p.Prompt(ctx)
	if err != nil {
		return false, err
	}
	defer clear(pin)
	if len(pin) != 6 {
		return false, nil
	}
	for _, c := range pin {
		if c < '0' || c > '9' {
			return false, nil
		}
	}
	args := []string{"verify"}
	if p.Account != "" {
		args = append(args, p.Account)
	}
	cmd := exec.CommandContext(ctx, p.Executable, args...)
	if p.Environment != nil {
		cmd.Env = append([]string(nil), p.Environment...)
	}
	cmd.Stdin = bytes.NewReader(pin)
	// No subprocess output is returned to the page or logged. PIN bytes enter
	// standard input only; no shell, environment, argv or temporary file is used.
	err = cmd.Run()
	if err == nil {
		return true, nil
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return false, nil
	}
	return false, err
}
func (p HelperPIN) Version(ctx context.Context) (string, error) {
	return pinStoreVersion(ctx, p.StorePath)
}

// VaultPIN consumes a separately provisioned vault verifier command and store.
// It does not create a verifier or borrow the desktop screen-unlock authority.
type VaultPIN struct {
	Command   Command
	Account   string
	StorePath string
}

func (p VaultPIN) valid() bool {
	return filepath.IsAbs(p.Command.Path) && filepath.Clean(p.Command.Path) == p.Command.Path && filepath.IsAbs(p.StorePath) && filepath.Clean(p.StorePath) == p.StorePath && filepath.Base(p.Command.Path) != "desktop-pin" && !strings.HasPrefix(filepath.Base(p.Command.Path), "desktop-pin-") && filepath.Base(p.StorePath) != "screen-unlock-pin"
}
func (p VaultPIN) Verify(ctx context.Context, pin []byte) (bool, error) {
	if !p.valid() {
		return false, errInvalid
	}
	if len(pin) != 6 {
		return false, nil
	}
	for _, digit := range pin {
		if digit < '0' || digit > '9' {
			return false, nil
		}
	}
	args := []string{"verify"}
	if p.Account != "" {
		args = append(args, p.Account)
	}
	args = append(args, "--store", p.StorePath)
	data, err := p.Command.Run(ctx, args, pin, 32)
	clear(data)
	if err == nil {
		return true, nil
	}
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return false, nil
	}
	return false, err
}
func (p VaultPIN) Version(ctx context.Context) (string, error) {
	if !p.valid() {
		return "", errInvalid
	}
	return pinStoreVersion(ctx, p.StorePath)
}

func pinStoreVersion(ctx context.Context, storePath string) (string, error) {
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if !filepath.IsAbs(storePath) {
		return "", errInvalid
	}
	parent, err := os.Lstat(filepath.Dir(storePath))
	if err != nil {
		return "", err
	}
	parentStat, ok := parent.Sys().(*syscall.Stat_t)
	if !ok || !parent.IsDir() || parent.Mode().Perm() != 0700 || parentStat.Uid != uint32(os.Geteuid()) {
		return "", errInvalid
	}
	info, err := os.Lstat(storePath)
	if err != nil {
		return "", err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || stat.Uid != uint32(os.Geteuid()) {
		return "", errInvalid
	}
	return fmt.Sprintf("%d:%d:%d:%d:%d:%d", stat.Dev, stat.Ino, stat.Size, stat.Mtim.Sec, stat.Mtim.Nsec, stat.Ctim.Nsec), nil
}
