package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"syscall"
)

type HostConfig struct {
	ExtensionOrigin string `json:"extensionOrigin"`
	Account         string `json:"account"`
	VaultPINHelper  string `json:"vaultPinHelper"`
	VaultPINStore   string `json:"vaultPinStore"`
	RBW             string `json:"rbw"`
	RBWCache        string `json:"rbwCache"`
	AttemptsPath    string `json:"attemptsPath"`
	RelayExecutable string `json:"relayExecutable"`
	// DefaultURIMatch is optional: base-domain (default), host, starts-with,
	// exact, regex or never. It applies to a saved URI with no match type.
	DefaultURIMatch string `json:"defaultUriMatch"`
	// JevKeyFile is optional. It is the absolute path of the file that holds the
	// Jev (TypeSafe) API key. Default: DefaultJevKeyFile. The broker reads it for
	// each Ask Jev request and never logs it.
	JevKeyFile string `json:"jevKeyFile"`
	// JevModel is optional. Default: DefaultJevModel.
	JevModel string `json:"jevModel"`
	// JevMinConfidence is optional, from 0.5 to 1. Default: 0.8.
	JevMinConfidence float64 `json:"jevMinConfidence"`
	// Diagnostics is optional. When true the extension reports detection, fill
	// and page-change events, and the broker writes one "diag:" journal line for
	// each. The lines hold origins and fixed codes only.
	Diagnostics bool `json:"diagnostics"`
	// MappingsPath is optional. It is the absolute path of the field mappings
	// file. Default: mappings.json next to AttemptsPath.
	MappingsPath string `json:"mappingsPath"`
	// WLCopy is optional. It is the absolute path of wl-copy. When empty the
	// broker looks it up on PATH at start.
	WLCopy string `json:"wlCopy"`
	// Timeout is optional. It is the absolute path of timeout. When empty the
	// broker looks it up on PATH at start.
	Timeout string `json:"timeout"`
}

// LoadHostConfig reads only a root-owned, non-writable deployment configuration.
// Its paths are never derived from native/browser messages.
func LoadHostConfig(path string) (HostConfig, error) {
	var cfg HostConfig
	if !filepath.IsAbs(path) {
		return cfg, errInvalid
	}
	parent, err := os.Lstat(filepath.Dir(path))
	if err != nil {
		return cfg, err
	}
	parentStat, ok := parent.Sys().(*syscall.Stat_t)
	if !ok || !parent.IsDir() || parentStat.Uid != 0 || parent.Mode().Perm()&0022 != 0 {
		return cfg, os.ErrPermission
	}
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return cfg, err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return cfg, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || stat.Uid != 0 || info.Mode().Perm()&0022 != 0 || info.Size() > 32_000 {
		return cfg, os.ErrPermission
	}
	data, err := io.ReadAll(io.LimitReader(file, 32_001))
	if err != nil {
		return cfg, err
	}
	return ParseHostConfig(data)
}

// ParseHostConfig decodes and checks the configuration text.
func ParseHostConfig(data []byte) (HostConfig, error) {
	var cfg HostConfig
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&cfg) != nil || d.Decode(new(any)) != io.EOF {
		return cfg, errInvalid
	}
	if !regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`).MatchString(cfg.ExtensionOrigin) || !validText(cfg.Account, 128) {
		return cfg, errInvalid
	}
	for _, value := range []string{cfg.VaultPINHelper, cfg.VaultPINStore, cfg.RBW, cfg.RBWCache, cfg.AttemptsPath, cfg.RelayExecutable} {
		if !filepath.IsAbs(value) || filepath.Clean(value) != value {
			return cfg, errInvalid
		}
	}
	for _, value := range []string{cfg.WLCopy, cfg.Timeout} {
		if value != "" && (!filepath.IsAbs(value) || filepath.Clean(value) != value) {
			return cfg, errInvalid
		}
	}
	if _, ok := ParseMatchTypeName(cfg.DefaultURIMatch); !ok {
		return cfg, errInvalid
	}
	if cfg.JevKeyFile == "" {
		cfg.JevKeyFile = DefaultJevKeyFile
	}
	if cfg.JevModel == "" {
		cfg.JevModel = DefaultJevModel
	}
	if cfg.MappingsPath == "" {
		cfg.MappingsPath = filepath.Join(filepath.Dir(cfg.AttemptsPath), "mappings.json")
	}
	if cfg.JevMinConfidence == 0 {
		cfg.JevMinConfidence = DefaultJevMinConfidence
	}
	for _, value := range []string{cfg.JevKeyFile, cfg.MappingsPath} {
		if !filepath.IsAbs(value) || filepath.Clean(value) != value {
			return cfg, errInvalid
		}
	}
	if !validText(cfg.JevModel, 64) || cfg.JevMinConfidence < 0.5 || cfg.JevMinConfidence > 1 {
		return cfg, errInvalid
	}
	if !(VaultPIN{Command: Command{Path: cfg.VaultPINHelper}, StorePath: cfg.VaultPINStore}).valid() {
		return cfg, errInvalid
	}
	return cfg, nil
}

// RunHost is the concrete composition. It never selects a fixture backend.
// rbw's separate agent must already have the provisioned account and host-only
// pinentry provider configured; this process creates or changes neither.
// relay carries Chrome relay connections; duxListener carries the Dux socket.
// Any goroutine that ends with an error stops the others, and RunHost returns
// that error so the service manager restarts the service.
func RunHost(ctx context.Context, cfg HostConfig, relay, duxListener *net.UnixListener, environment []string) error {
	if relay == nil || duxListener == nil {
		return errors.New("missing listener")
	}
	attempts := FileAttempts{Path: cfg.AttemptsPath}
	if err := attempts.parent(); err != nil {
		return err
	}
	// Exactly one broker owns the per-user counter and unlock state.
	fd, err := syscall.Open(cfg.AttemptsPath+".lock", syscall.O_RDWR|syscall.O_CREAT|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	lock := os.NewFile(uintptr(fd), cfg.AttemptsPath+".lock")
	defer lock.Close()
	if err = syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return err
	}
	env := NonSecretEnvironment(environment)
	backend := &RBWBackend{Command: Command{Path: cfg.RBW, Environment: env}, CachePath: cfg.RBWCache, WarmIndex: true}
	defaultMatch, ok := ParseMatchTypeName(cfg.DefaultURIMatch)
	if !ok {
		return errInvalid
	}
	backend.DefaultMatch = defaultMatch
	pin := VaultPIN{Command: Command{Path: cfg.VaultPINHelper, Environment: env}, Account: cfg.Account, StorePath: cfg.VaultPINStore}
	dux := NewDuxServer()
	logf := func(format string, args ...any) { fmt.Fprintf(os.Stderr, "passsman-host: "+format+"\n", args...) }
	// A copy cannot reach a Wayland compositor without this variable. Log one
	// fixed line at start; the value is never logged.
	if !hasNonEmptyEnv(environment, "WAYLAND_DISPLAY") {
		logf("clipboard: no WAYLAND_DISPLAY")
	}
	mappings := &MappingStore{Path: cfg.MappingsPath, Logf: logf}
	// A corrupt mappings file is logged now and never replaced. Fills still work.
	_ = mappings.Check()
	jev := &JevClient{KeyFile: cfg.JevKeyFile, Model: cfg.JevModel, MinConfidence: cfg.JevMinConfidence, Logf: logf}
	if cfg.Diagnostics {
		jev.Diag = logf
	}
	clipboard := NewExecClipboard(cfg.WLCopy, cfg.Timeout, env)
	b, err := New(Config{AllowedExtensions: map[string]bool{cfg.ExtensionOrigin: true}, Attempts: attempts, RequireSleepWatch: true, Logf: logf, Jev: jev, Mappings: mappings, Diagnostics: cfg.Diagnostics, Clipboard: clipboard}, backend, pin, dux)
	if err != nil {
		return err
	}
	dux.Vault = b.currentVaultState
	dux.Refresh = b.syncState
	// The Dux explorer reads metadata and passwords through this broker only.
	b.AttachExplorer(dux)
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	errs := make(chan error, 4)
	run := func(name string, f func() error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := f()
			if err == nil && runCtx.Err() == nil {
				err = errors.New("stopped")
			}
			if err != nil && !(errors.Is(err, context.Canceled) && runCtx.Err() != nil) {
				errs <- fmt.Errorf("%s: %w", name, err)
			}
			cancel()
		}()
	}
	run("dux", func() error { return dux.Serve(runCtx, duxListener) })
	run("relay", func() error { return b.ServeUnix(runCtx, relay, cfg.RelayExecutable, cfg.ExtensionOrigin) })
	run("expiry", func() error { b.RunExpiry(runCtx); return nil })
	run("sleep-watch", func() error { b.RunSleepWatch(runCtx, WatchSleep); return nil })
	run("state-poll", func() error { b.RunStatePoll(runCtx); return nil })
	wg.Wait()
	select {
	case err := <-errs:
		return err
	default:
		return ctx.Err()
	}
}

// hasNonEmptyEnv reports whether env holds key with a non-empty value.
func hasNonEmptyEnv(env []string, key string) bool {
	for _, entry := range env {
		if len(entry) > len(key) && entry[:len(key)] == key && entry[len(key)] == '=' {
			return len(entry) > len(key)+1
		}
	}
	return false
}
