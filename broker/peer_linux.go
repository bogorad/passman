package broker

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
)

// matchRelayPeer accepts a peer only when it runs as the broker's own user and
// its executable is exactly the configured relay binary.
func matchRelayPeer(uid, ownUID uint32, executable, relayExecutable string) error {
	if !filepath.IsAbs(relayExecutable) || filepath.Clean(relayExecutable) != relayExecutable {
		return fmt.Errorf("unauthorized-peer")
	}
	if uid != ownUID || executable != relayExecutable {
		return fmt.Errorf("unauthorized-peer")
	}
	return nil
}

// AuthenticatePeer uses kernel socket credentials, then reads only the peer's
// executable link. It does not inspect command lines or environment. The
// extension origin is never taken from the peer.
func AuthenticatePeer(conn *net.UnixConn, relayExecutable string) error {
	raw, err := conn.SyscallConn()
	if err != nil {
		return err
	}
	var cred *syscall.Ucred
	var sockErr error
	err = raw.Control(func(fd uintptr) {
		cred, sockErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	})
	if err != nil {
		return err
	}
	if sockErr != nil {
		return sockErr
	}
	if cred == nil || cred.Pid <= 0 {
		return errInvalid
	}
	executable, err := os.Readlink(fmt.Sprintf("/proc/%d/exe", cred.Pid))
	if err != nil {
		return err
	}
	return matchRelayPeer(cred.Uid, uint32(os.Geteuid()), executable, relayExecutable)
}

// ServeUnix accepts relay connections on a listener created by the user
// service's socket unit. A peer must have the broker's UID and run the
// configured relay executable. Every accepted session gets the configured
// extension origin as its principal.
func (b *Broker) ServeUnix(ctx context.Context, listener *net.UnixListener, relayExecutable, extensionOrigin string) error {
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		select {
		case <-ctx.Done():
			_ = listener.Close()
		case <-stop:
		}
	}()
	for {
		conn, err := listener.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return err
		}
		if AuthenticatePeer(conn, relayExecutable) != nil {
			_ = conn.Close()
			continue
		}
		s, err := b.NewSession(Principal{ExtensionOrigin: extensionOrigin})
		if err != nil {
			_ = conn.Close()
			continue
		}
		go func() { _ = Serve(ctx, conn, s) }()
	}
}
