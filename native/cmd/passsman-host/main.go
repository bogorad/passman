// Host broker composition for systemd user socket activation. Installing or
// starting this executable is a separate deployment action; building it
// changes no session.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	broker "passsman/native"
	"strconv"
	"strings"
	"syscall"
)

const firstFD = 3

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "passsman-host: "+format+"\n", args...)
	os.Exit(2)
}

// activationListeners parses the systemd socket-activation variables. It
// requires exactly one "native" and one "dux" Unix stream listener.
func activationListeners(pid int, listenPID, listenFDs, listenNames string) (relay, dux *net.UnixListener, err error) {
	if listenPID != strconv.Itoa(pid) {
		return nil, nil, errors.New("LISTEN_PID does not match this process")
	}
	n, convErr := strconv.Atoi(listenFDs)
	if convErr != nil || n != 2 {
		return nil, nil, errors.New("LISTEN_FDS must be 2")
	}
	names := strings.Split(listenNames, ":")
	if len(names) != n {
		return nil, nil, errors.New("LISTEN_FDNAMES must name exactly two sockets")
	}
	var native, duxSock *net.UnixListener
	for i, name := range names {
		fd := firstFD + i
		file := os.NewFile(uintptr(fd), name)
		l, lerr := net.FileListener(file)
		_ = file.Close()
		if lerr != nil {
			return nil, nil, fmt.Errorf("fd %d (%s): %w", fd, name, lerr)
		}
		un, ok := l.(*net.UnixListener)
		if !ok {
			_ = l.Close()
			return nil, nil, fmt.Errorf("fd %d (%s) is not a Unix stream listener", fd, name)
		}
		switch name {
		case "native":
			if native != nil {
				return nil, nil, errors.New("duplicate native socket")
			}
			native = un
		case "dux":
			if duxSock != nil {
				return nil, nil, errors.New("duplicate dux socket")
			}
			duxSock = un
		default:
			_ = un.Close()
			return nil, nil, fmt.Errorf("unexpected socket name %q", name)
		}
	}
	if native == nil || duxSock == nil {
		return nil, nil, errors.New("both native and dux sockets are required")
	}
	return native, duxSock, nil
}

func main() {
	if len(os.Args) != 1 {
		fail("no arguments allowed")
	}
	relay, dux, err := activationListeners(os.Getpid(), os.Getenv("LISTEN_PID"), os.Getenv("LISTEN_FDS"), os.Getenv("LISTEN_FDNAMES"))
	if err != nil {
		fail("socket activation: %v", err)
	}
	defer relay.Close()
	defer dux.Close()
	cfg, err := broker.LoadHostConfig("/etc/passsman/host.json")
	if err != nil {
		fail("config /etc/passsman/host.json: %v", err)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	defer cancel()
	if err = broker.RunHost(ctx, cfg, relay, dux, os.Environ()); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintf(os.Stderr, "passsman-host: %v\n", err)
		os.Exit(1)
	}
}
