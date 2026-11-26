package broker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"

	"github.com/godbus/dbus/v5"
)

const (
	logindService   = "org.freedesktop.login1"
	logindPath      = dbus.ObjectPath("/org/freedesktop/login1")
	logindManager   = "org.freedesktop.login1.Manager"
	logindSignal    = "PrepareForSleep"
	inhibitWho      = "Passman"
	inhibitWhy      = "Expire vault PIN authorization before sleep"
	signalQueueSize = 16
	dbusDaemon      = "org.freedesktop.DBus"
)

// isLogindOwnerChange reports a NameOwnerChanged signal for logind. Any owner
// change means logind restarted or vanished: signals and the lock are lost.
func isLogindOwnerChange(s *dbus.Signal) bool {
	return s.Sender == dbusDaemon && s.Name == dbusDaemon+".NameOwnerChanged" &&
		len(s.Body) >= 1 && s.Body[0] == logindService
}

// WatchSleep blocks until ctx is done or the bus fails. It calls onSleep
// synchronously on PrepareForSleep(true) while a logind delay lock is held,
// then releases the lock. onReady (when not nil) runs once the first lock is held. On resume it takes a new lock and calls onResume
// (when not nil). If the bus fails, it calls onSleep (fail closed) and
// returns an error. It returns nil when ctx is done.
func WatchSleep(ctx context.Context, onSleep func(), onResume, onReady func()) error {
	bus, err := dialLogind()
	if err != nil {
		onSleep()
		return fmt.Errorf("sleep watcher: %w", err)
	}
	return runSleepWatcher(ctx, bus, onSleep, onResume, onReady)
}

// sleepBus is the small D-Bus surface used by the state machine.
type sleepBus interface {
	// inhibit takes a logind delay lock. Closing the result releases it.
	inhibit() (io.Closer, error)
	// signals yields PrepareForSleep arguments. It is closed on bus failure.
	signals() <-chan bool
	// close releases the connection and stops signal delivery.
	close()
}

func runSleepWatcher(ctx context.Context, bus sleepBus, onSleep, onResume, onReady func()) error {
	defer bus.close()
	sigs := bus.signals()
	lock, err := bus.inhibit()
	if err != nil {
		onSleep()
		return fmt.Errorf("sleep watcher: inhibit: %w", err)
	}
	release := func() {
		if lock != nil {
			_ = lock.Close()
			lock = nil
		}
	}
	defer release()
	if onReady != nil {
		onReady()
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case sleeping, ok := <-sigs:
			if !ok {
				onSleep()
				return errors.New("sleep watcher: signal channel closed")
			}
			if sleeping {
				onSleep()
				release()
				continue
			}
			release()
			lock, err = bus.inhibit()
			if err != nil {
				lock = nil
				onSleep()
				return fmt.Errorf("sleep watcher: inhibit after resume: %w", err)
			}
			if onResume != nil {
				onResume()
			}
		}
	}
}

type dbusLogind struct {
	conn  *dbus.Conn
	owner string
	raw   chan *dbus.Signal
	out   chan bool
	done  chan struct{}
	wg    sync.WaitGroup
	once  sync.Once
}

func dialLogind() (*dbusLogind, error) {
	conn, err := dbus.ConnectSystemBus()
	if err != nil {
		return nil, err
	}
	d := &dbusLogind{
		conn: conn,
		raw:  make(chan *dbus.Signal, signalQueueSize),
		out:  make(chan bool, signalQueueSize),
		done: make(chan struct{}),
	}
	if err := conn.BusObject().Call("org.freedesktop.DBus.GetNameOwner", 0, logindService).Store(&d.owner); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("resolve %s owner: %w", logindService, err)
	}
	conn.Signal(d.raw)
	if err := conn.AddMatchSignal(
		dbus.WithMatchSender(logindService),
		dbus.WithMatchObjectPath(logindPath),
		dbus.WithMatchInterface(logindManager),
		dbus.WithMatchMember(logindSignal),
	); err != nil {
		conn.RemoveSignal(d.raw)
		_ = conn.Close()
		return nil, fmt.Errorf("add match: %w", err)
	}
	if err := conn.AddMatchSignal(
		dbus.WithMatchSender(dbusDaemon),
		dbus.WithMatchInterface(dbusDaemon),
		dbus.WithMatchMember("NameOwnerChanged"),
		dbus.WithMatchOption("arg0", logindService),
	); err != nil {
		conn.RemoveSignal(d.raw)
		_ = conn.Close()
		return nil, fmt.Errorf("add owner match: %w", err)
	}
	d.wg.Add(1)
	go d.pump()
	return d, nil
}

// pump filters raw bus signals into booleans. It closes out when the
// connection ends or close is called.
func (d *dbusLogind) pump() {
	defer d.wg.Done()
	defer close(d.out)
	for {
		select {
		case <-d.done:
			return
		case s, ok := <-d.raw:
			if !ok {
				return
			}
			if isLogindOwnerChange(s) {
				return // closes out: the watcher treats it as bus failure
			}
			if s.Sender != d.owner || s.Path != logindPath ||
				s.Name != logindManager+"."+logindSignal || len(s.Body) != 1 {
				continue
			}
			v, ok := s.Body[0].(bool)
			if !ok {
				continue
			}
			select {
			case d.out <- v:
			case <-d.done:
				return
			}
		}
	}
}

func (d *dbusLogind) inhibit() (io.Closer, error) {
	var fd dbus.UnixFD
	obj := d.conn.Object(logindService, logindPath)
	if err := obj.Call(logindManager+".Inhibit", 0, "sleep", inhibitWho, inhibitWhy, "delay").Store(&fd); err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(fd), "logind-inhibit"), nil
}

func (d *dbusLogind) signals() <-chan bool { return d.out }

func (d *dbusLogind) close() {
	d.once.Do(func() {
		close(d.done)
		d.conn.RemoveSignal(d.raw)
		_ = d.conn.Close()
		d.wg.Wait()
	})
}
