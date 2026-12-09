// fakelogind is a test double of systemd-logind for the Passman live test.
// It owns org.freedesktop.login1 on a private bus (DBUS_SYSTEM_BUS_ADDRESS)
// and serves only what the broker's sleep watcher uses: Manager.Inhibit (it
// returns a pipe; the inhibitor ends when the client closes it) and the
// PrepareForSleep signal. SIGUSR1 emits PrepareForSleep(true), SIGUSR2
// emits PrepareForSleep(false). It logs each call to stderr.
package main

import (
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
)

const (
	path  = dbus.ObjectPath("/org/freedesktop/login1")
	iface = "org.freedesktop.login1.Manager"
)

type manager struct{}

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, time.Now().Format("15:04:05.000")+" fakelogind: "+format+"\n", args...)
}

func (manager) Inhibit(what, who, why, mode string) (dbus.UnixFD, *dbus.Error) {
	r, w, err := os.Pipe()
	if err != nil {
		return -1, dbus.MakeFailedError(err)
	}
	logf("Inhibit what=%q who=%q why=%q mode=%q", what, who, why, mode)
	go func() {
		// Keep our copy of the write end until the reply has carried it.
		time.Sleep(2 * time.Second)
		_ = w.Close()
		_, _ = io.Copy(io.Discard, r)
		_ = r.Close()
		logf("inhibitor released who=%q", who)
	}()
	return dbus.UnixFD(w.Fd()), nil
}

func main() {
	conn, err := dbus.ConnectSystemBus()
	if err != nil {
		logf("connect: %v", err)
		os.Exit(1)
	}
	if err = conn.Export(manager{}, path, iface); err != nil {
		logf("export: %v", err)
		os.Exit(1)
	}
	reply, err := conn.RequestName("org.freedesktop.login1", dbus.NameFlagDoNotQueue)
	if err != nil || reply != dbus.RequestNameReplyPrimaryOwner {
		logf("request name: %v (%v)", err, reply)
		os.Exit(1)
	}
	logf("ready on %s", os.Getenv("DBUS_SYSTEM_BUS_ADDRESS"))
	sigs := make(chan os.Signal, 4)
	signal.Notify(sigs, syscall.SIGUSR1, syscall.SIGUSR2, syscall.SIGTERM, syscall.SIGINT)
	for s := range sigs {
		switch s {
		case syscall.SIGUSR1, syscall.SIGUSR2:
			v := s == syscall.SIGUSR1
			logf("emit PrepareForSleep(%v): %v", v, conn.Emit(path, iface+".PrepareForSleep", v))
		default:
			logf("exit on %v", s)
			_ = conn.Close()
			return
		}
	}
}
