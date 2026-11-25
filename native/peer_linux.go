package broker

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// PeerRule is trusted deployment configuration. Cgroup is the host-observed
// cgroup-v2 room boundary, not a user-supplied role. Executable is the exact
// immutable native bridge binary. Profiles have separate configured endpoints.
type PeerRule struct {
	UID        uint32    `json:"uid"`
	Cgroup     string    `json:"cgroup"`
	Executable string    `json:"executable"`
	Principal  Principal `json:"principal"`
}

func matchPeer(uid uint32, cgroup, executable string, rules []PeerRule) (Principal, error) {
	for _, rule := range rules {
		if !filepath.IsAbs(rule.Cgroup) || rule.Cgroup == "/" || filepath.Clean(rule.Cgroup) != rule.Cgroup || !filepath.IsAbs(rule.Executable) {
			continue
		}
		if uid == rule.UID && executable == rule.Executable && (cgroup == rule.Cgroup || strings.HasPrefix(cgroup, rule.Cgroup+"/")) {
			return rule.Principal, nil
		}
	}
	return Principal{}, fmt.Errorf("unauthorized-peer")
}

// AuthenticatePeer uses kernel socket credentials, then reads only process
// identity metadata. It does not inspect process command lines or environment.
func AuthenticatePeer(conn *net.UnixConn, rules []PeerRule) (Principal, error) {
	raw, err := conn.SyscallConn()
	if err != nil {
		return Principal{}, err
	}
	var cred *syscall.Ucred
	var sockErr error
	err = raw.Control(func(fd uintptr) {
		cred, sockErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	})
	if err != nil {
		return Principal{}, err
	}
	if sockErr != nil {
		return Principal{}, sockErr
	}
	if cred == nil || cred.Pid <= 0 {
		return Principal{}, errInvalid
	}
	prefix := fmt.Sprintf("/proc/%d", cred.Pid)
	executable, err := os.Readlink(prefix + "/exe")
	if err != nil {
		return Principal{}, err
	}
	data, err := os.ReadFile(prefix + "/cgroup")
	if err != nil {
		return Principal{}, err
	}
	if len(data) > 4096 {
		return Principal{}, errInvalid
	}
	var cgroup string
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "0::") {
			if cgroup != "" {
				return Principal{}, errInvalid
			}
			cgroup = strings.TrimPrefix(line, "0::")
		}
	}
	if cgroup == "" {
		return Principal{}, errInvalid
	}
	return matchPeer(cred.Uid, cgroup, executable, rules)
}

// ServeUnix accepts a listener created by the host's protected socket unit.
// This library does not create broad filesystem permissions or install a unit.
func (b *Broker) ServeUnix(ctx context.Context, listener *net.UnixListener, rules []PeerRule) error {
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
		principal, err := AuthenticatePeer(conn, rules)
		if err != nil {
			_ = conn.Close()
			continue
		}
		s, err := b.NewSession(principal)
		if err != nil {
			_ = conn.Close()
			continue
		}
		go func() { _ = Serve(ctx, conn, s) }()
	}
}
