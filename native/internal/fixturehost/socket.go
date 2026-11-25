package fixturehost

import (
	"context"
	"errors"
	"net"
	"os"
	"os/signal"
	broker "passsman/native"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// desktopState reads only the host session's lock supervisor records. Presence
// includes a stale or malformed record: a dead swaylock does not release the
// compositor lock. Both records must be absent to admit an unlocked period.
type desktopState struct{ runtime string }

func privateOwnedDirectory(path string) bool {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
		return false
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	return ok && owner.Uid == uint32(os.Geteuid())
}

func (s desktopState) locked() bool {
	if !privateOwnedDirectory(s.runtime) {
		return true
	}
	for _, name := range []string{"hp-elite-lock.client", "hp-elite-lock.supervisor"} {
		if _, err := os.Lstat(filepath.Join(s.runtime, name)); !errors.Is(err, os.ErrNotExist) {
			return true
		}
	}
	return false
}

// runInteractiveSocket is selected only by the explicit --listen argument.
// The host launcher supplies every path and peer identity; Chrome cannot select
// this mode by setting a JSON field or its native extension-origin argument.
func runInteractiveSocket(b *broker.Broker, host *fixtureAccount, getenv func(string) string) int {
	// systemd-nspawn publishes this marker in the container. A listener inside a
	// browser room would read the wrong runtime directory and display boundary.
	if _, err := os.Lstat("/run/systemd/container"); !errors.Is(err, os.ErrNotExist) {
		return 2
	}
	runtime := getenv("XDG_RUNTIME_DIR")
	path := getenv("PASSSMAN_INTERACTIVE_SOCKET")
	bridge := getenv("PASSSMAN_INTERACTIVE_BRIDGE")
	cgroup := getenv("PASSSMAN_INTERACTIVE_PEER_CGROUP")
	uid, err := strconv.ParseUint(getenv("PASSSMAN_INTERACTIVE_PEER_UID"), 10, 32)
	if err != nil || !privateOwnedDirectory(runtime) || !filepath.IsAbs(path) || filepath.Clean(path) != path || !privateOwnedDirectory(filepath.Dir(path)) || !filepath.IsAbs(bridge) || filepath.Clean(bridge) != bridge || !filepath.IsAbs(cgroup) || cgroup == "/" || filepath.Clean(cgroup) != cgroup {
		return 2
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return 2
	}
	defer listener.Close()
	if err = os.Chmod(path, 0600); err != nil {
		return 2
	}
	rules := []broker.PeerRule{{UID: uint32(uid), Cgroup: cgroup, Executable: bridge, Principal: broker.Principal{Room: getenv("PASSSMAN_FIXTURE_ROOM"), ExtensionOrigin: getenv("PASSSMAN_FIXTURE_EXTENSION_ORIGIN"), Profile: "interactive-host-fixture"}}}
	state := desktopState{runtime: runtime}
	host.desktopLocked = state.locked
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err = serveInteractiveSocket(ctx, b, listener, rules, state); err != nil && ctx.Err() == nil {
		return 1
	}
	return 0
}

func serveInteractiveSocket(ctx context.Context, b *broker.Broker, listener *net.UnixListener, rules []broker.PeerRule, state desktopState) error {
	// Start desktop-locked. Only this host-side observer calls the trusted
	// lifecycle methods. Backend checks also read current state immediately at
	// each approval, unlock, metadata lookup, extraction and write boundary.
	locked := state.locked()
	if !locked {
		if err := b.DesktopUnlocked(ctx); err != nil {
			return err
		}
	}
	runCtx, cancel := context.WithCancel(ctx)
	desktopDone := make(chan struct{})
	expiryDone := make(chan struct{})
	go func() {
		defer close(desktopDone)
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				next := state.locked()
				if next == locked {
					continue
				}
				if next {
					_ = b.DesktopLocked(runCtx)
					locked = true
				} else if b.DesktopUnlocked(runCtx) == nil {
					locked = false
				}
			}
		}
	}()
	go func() { defer close(expiryDone); b.RunExpiry(runCtx) }()
	defer func() {
		cancel()
		<-desktopDone
		<-expiryDone
		_ = b.DesktopLocked(context.Background())
	}()
	return b.ServeUnix(runCtx, listener, rules)
}
