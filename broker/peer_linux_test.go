package broker

import (
	"context"
	"net"
	"path/filepath"
	"testing"
	"time"
)

func TestRelayPeerPolicy(t *testing.T) {
	const exe = "/opt/immutable/passsman-bridge"
	if matchRelayPeer(1100, 1100, exe, exe) != nil {
		t.Fatal("relay rejected")
	}
	if matchRelayPeer(1101, 1100, exe, exe) == nil {
		t.Fatal("UID ignored")
	}
	if matchRelayPeer(1100, 1100, "/tmp/forged", exe) == nil {
		t.Fatal("executable ignored")
	}
	if matchRelayPeer(1100, 1100, "relative", "relative") == nil {
		t.Fatal("relative relay path accepted")
	}
	if matchRelayPeer(1100, 1100, exe+" (deleted)", exe) == nil {
		t.Fatal("replaced binary accepted")
	}
}

func dialPair(t *testing.T) (*net.UnixListener, *net.UnixConn) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "s.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return l, c
}

func TestAuthenticatePeerChecksExecutable(t *testing.T) {
	l, _ := dialPair(t)
	server, err := l.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	if AuthenticatePeer(server, "/nonexistent/passsman-bridge") == nil {
		t.Fatal("wrong executable accepted")
	}
	self, err := filepath.EvalSymlinks("/proc/self/exe")
	if err != nil {
		t.Fatal(err)
	}
	if err := AuthenticatePeer(server, self); err != nil {
		t.Fatal("same-user same-executable peer rejected", err)
	}
}

func TestServeUnixRejectsOtherExecutable(t *testing.T) {
	r := setup(t)
	l, c := dialPair(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- r.b.ServeUnix(ctx, l, "/nonexistent/passsman-bridge", extension) }()
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := c.Read(make([]byte, 1)); err == nil {
		t.Fatal("expected close")
	}
	cancel()
	<-done
}
