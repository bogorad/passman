// Host broker composition for socket activation. Installing or starting this
// executable is a separate deployment action; building it changes no session.
package main

import (
	"context"
	"net"
	"os"
	"os/signal"
	broker "passsman/native"
	"strconv"
	"syscall"
)

func main() {
	if len(os.Args) != 1 || os.Getenv("LISTEN_FDS") != "1" || os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) {
		os.Exit(2)
	}
	cfg, err := broker.LoadHostConfig("/etc/passsman/host.json")
	if err != nil {
		os.Exit(2)
	}
	file := os.NewFile(3, "broker-socket")
	listener, err := net.FileListener(file)
	_ = file.Close()
	if err != nil {
		os.Exit(2)
	}
	defer listener.Close()
	un, ok := listener.(*net.UnixListener)
	if !ok {
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	defer cancel()
	if err = broker.RunHost(ctx, cfg, un, os.Environ()); err != nil && err != context.Canceled {
		os.Exit(1)
	}
}
