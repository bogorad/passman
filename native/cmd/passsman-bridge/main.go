// The room-side native host is only a framed Unix-socket relay. Its installed
// configuration fixes the exact extension origin, broker socket and host UID.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	broker "passsman/native"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

const configPath = "/etc/passsman/native-bridge.json"

type configuration struct {
	ExtensionOrigin string `json:"extensionOrigin"`
	SocketPath      string `json:"socketPath"`
	HostUID         uint32 `json:"hostUid"`
}
type stdio struct{}

func (stdio) Read(p []byte) (int, error)  { return os.Stdin.Read(p) }
func (stdio) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (stdio) Close() error                { _ = os.Stdin.Close(); return os.Stdout.Close() }

func config() (configuration, error) {
	var c configuration
	parent, err := os.Lstat(filepath.Dir(configPath))
	if err != nil {
		return c, err
	}
	stat, ok := parent.Sys().(*syscall.Stat_t)
	if !ok || !parent.IsDir() || stat.Uid != 0 || parent.Mode().Perm()&0022 != 0 {
		return c, os.ErrPermission
	}
	fd, err := syscall.Open(configPath, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return c, err
	}
	f := os.NewFile(uintptr(fd), configPath)
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return c, err
	}
	stat, ok = info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || stat.Uid != 0 || info.Mode().Perm()&0022 != 0 || info.Size() > 4096 {
		return c, os.ErrPermission
	}
	data, err := io.ReadAll(io.LimitReader(f, 4097))
	if err != nil {
		return c, err
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err = d.Decode(&c); err != nil {
		return c, err
	}
	if d.Decode(new(any)) != io.EOF {
		return c, os.ErrInvalid
	}
	if !regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`).MatchString(c.ExtensionOrigin) || !filepath.IsAbs(c.SocketPath) || filepath.Clean(c.SocketPath) != c.SocketPath {
		return c, os.ErrInvalid
	}
	return c, nil
}
func main() {
	c, err := config()
	if err != nil || len(os.Args) != 2 || os.Args[1] != c.ExtensionOrigin {
		os.Exit(2)
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	conn, err := dialer.Dial("unix", c.SocketPath)
	if err != nil {
		os.Exit(1)
	}
	defer conn.Close()
	un, ok := conn.(*net.UnixConn)
	if !ok {
		os.Exit(1)
	}
	raw, err := un.SyscallConn()
	if err != nil {
		os.Exit(1)
	}
	var cred *syscall.Ucred
	var peerErr error
	err = raw.Control(func(fd uintptr) {
		cred, peerErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	})
	if err != nil || peerErr != nil || cred == nil || cred.Uid != c.HostUID {
		os.Exit(1)
	}
	if err = broker.RelayNative(context.Background(), stdio{}, conn); err != nil && err != io.EOF {
		os.Exit(1)
	}
}
