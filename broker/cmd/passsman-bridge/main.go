// The native host Chrome starts is only a framed Unix-socket relay to the
// broker user service. Its installed configuration fixes the exact extension
// origin. The broker socket path is derived from XDG_RUNTIME_DIR.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	broker "passsman/broker"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

const configPath = "/etc/passsman/native-bridge.json"

type configuration struct {
	ExtensionOrigin string `json:"extensionOrigin"`
}
type stdio struct{}

func (stdio) Read(p []byte) (int, error)  { return os.Stdin.Read(p) }
func (stdio) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (stdio) Close() error                { _ = os.Stdin.Close(); return os.Stdout.Close() }

func die(code int, format string, args ...any) {
	fmt.Fprintf(os.Stderr, "passsman-bridge: "+format+"\n", args...)
	os.Exit(code)
}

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
	if !regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`).MatchString(c.ExtensionOrigin) {
		return c, os.ErrInvalid
	}
	return c, nil
}

// ownedPrivateDir requires a directory owned by uid with mode exactly 0700.
func ownedPrivateDir(path string, uid uint32) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || stat.Uid != uid || info.Mode().Perm() != 0700 {
		return fmt.Errorf("%s must be a directory owned by uid %d with mode 0700", path, uid)
	}
	return nil
}

// socketPath returns $XDG_RUNTIME_DIR/passman/native.sock after checking the
// directories on the way.
func socketPath(runtimeDir string, uid uint32) (string, error) {
	if !filepath.IsAbs(runtimeDir) || filepath.Clean(runtimeDir) != runtimeDir {
		return "", errors.New("XDG_RUNTIME_DIR must be a clean absolute path")
	}
	dir := filepath.Join(runtimeDir, "passman")
	if err := ownedPrivateDir(runtimeDir, uid); err != nil {
		return "", err
	}
	if err := ownedPrivateDir(dir, uid); err != nil {
		return "", err
	}
	return filepath.Join(dir, "native.sock"), nil
}

func main() {
	c, err := config()
	if err != nil {
		die(2, "config %s: %v", configPath, err)
	}
	if len(os.Args) != 2 || os.Args[1] != c.ExtensionOrigin {
		die(2, "caller origin does not match the configured extension origin")
	}
	uid := uint32(os.Geteuid())
	path, err := socketPath(os.Getenv("XDG_RUNTIME_DIR"), uid)
	if err != nil {
		die(1, "%v", err)
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	conn, err := dialer.Dial("unix", path)
	if err != nil {
		die(1, "connect %s: %v", path, err)
	}
	defer conn.Close()
	un, ok := conn.(*net.UnixConn)
	if !ok {
		die(1, "broker socket is not a Unix socket")
	}
	raw, err := un.SyscallConn()
	if err != nil {
		die(1, "socket: %v", err)
	}
	var cred *syscall.Ucred
	var peerErr error
	err = raw.Control(func(fd uintptr) {
		cred, peerErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	})
	if err != nil || peerErr != nil || cred == nil {
		die(1, "cannot read broker socket peer credentials")
	}
	if cred.Uid != uid {
		die(1, "broker socket peer uid %d is not this user", cred.Uid)
	}
	if err = broker.RelayNative(context.Background(), stdio{}, conn); err != nil && err != io.EOF {
		die(1, "relay: %v", err)
	}
}
