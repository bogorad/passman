package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

type HostConfig struct {
	ExtensionOrigin string     `json:"extensionOrigin"`
	Account         string     `json:"account"`
	VaultPINHelper  string     `json:"vaultPinHelper"`
	VaultPINStore   string     `json:"vaultPinStore"`
	RBW             string     `json:"rbw"`
	RBWCache        string     `json:"rbwCache"`
	Zenity          string     `json:"zenity"`
	AttemptsPath    string     `json:"attemptsPath"`
	Peers           []PeerRule `json:"peers"`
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
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&cfg) != nil || d.Decode(new(any)) != io.EOF {
		return cfg, errInvalid
	}
	if !regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`).MatchString(cfg.ExtensionOrigin) || !validText(cfg.Account, 128) || len(cfg.Peers) == 0 || len(cfg.Peers) > 8 {
		return cfg, errInvalid
	}
	for _, value := range []string{cfg.VaultPINHelper, cfg.VaultPINStore, cfg.RBW, cfg.RBWCache, cfg.Zenity, cfg.AttemptsPath} {
		if !filepath.IsAbs(value) || filepath.Clean(value) != value {
			return cfg, errInvalid
		}
	}
	if !(VaultPIN{Command: Command{Path: cfg.VaultPINHelper}, StorePath: cfg.VaultPINStore}).valid() {
		return cfg, errInvalid
	}
	for _, peer := range cfg.Peers {
		if peer.Principal.ExtensionOrigin != cfg.ExtensionOrigin || (peer.Principal.Room != "internet" && peer.Principal.Room != "developer") || !validText(peer.Principal.Profile, 512) {
			return cfg, errInvalid
		}
	}
	return cfg, nil
}

// RunHost is the concrete composition. It never selects a fixture backend.
// rbw's separate agent must already have the provisioned account and host-only
// pinentry provider configured; this process creates or changes neither.
func RunHost(ctx context.Context, cfg HostConfig, listener *net.UnixListener, environment []string) error {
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
	ui := &HostUI{Command: Command{Path: cfg.Zenity, Environment: env, Timeout: 2 * time.Minute}}
	backend := &RBWBackend{Command: Command{Path: cfg.RBW, Environment: env}, CachePath: cfg.RBWCache}
	pin := VaultPIN{Command: Command{Path: cfg.VaultPINHelper, Environment: env}, Account: cfg.Account, StorePath: cfg.VaultPINStore}
	b, err := New(Config{AllowedExtensions: map[string]bool{cfg.ExtensionOrigin: true}, Attempts: attempts, FirstRequestUI: ui}, backend, pin, ui)
	if err != nil {
		return err
	}
	// Clear any inherited agent unlock; the first browser request must pass PIN.
	if err = backend.Lock(ctx); err != nil {
		return err
	}
	// This uninstalled composition deliberately remains desktop-locked until a
	// trusted compositor/session adapter is connected to DesktopUnlocked and
	// DesktopLocked. A browser message cannot supply that missing integration.
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { defer close(done); b.RunExpiry(runCtx) }()
	defer func() { cancel(); <-done }()
	return b.ServeUnix(runCtx, listener, cfg.Peers)
}
