package broker

import (
	"context"
	"errors"
	"io"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

func TestPumpClosesOnLogindOwnerChange(t *testing.T) {
	d := &dbusLogind{raw: make(chan *dbus.Signal, 1), out: make(chan bool, 1), done: make(chan struct{})}
	d.wg.Add(1)
	go d.pump()
	d.raw <- &dbus.Signal{Sender: "org.freedesktop.DBus", Name: "org.freedesktop.DBus.NameOwnerChanged",
		Body: []any{"org.freedesktop.login1", ":1.5", ":1.9"}}
	select {
	case _, ok := <-d.out:
		if ok {
			t.Fatal("unexpected value")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("pump did not close out")
	}
}

func TestOwnerChangeFilter(t *testing.T) {
	s := &dbus.Signal{Sender: "org.freedesktop.DBus", Name: "org.freedesktop.DBus.NameOwnerChanged",
		Body: []any{"org.example", "", ":1.9"}}
	if isLogindOwnerChange(s) {
		t.Fatal("other name must not count")
	}
	s.Sender = ":1.77"
	s.Body = []any{"org.freedesktop.login1"}
	if isLogindOwnerChange(s) {
		t.Fatal("wrong sender must not count")
	}
}

type fakeSleepBus struct {
	mu         sync.Mutex
	log        []string
	inhibitErr []error // consumed per inhibit call; nil entry means success
	ch         chan bool
}

func newFakeSleepBus() *fakeSleepBus { return &fakeSleepBus{ch: make(chan bool)} }

func (f *fakeSleepBus) record(s string) {
	f.mu.Lock()
	f.log = append(f.log, s)
	f.mu.Unlock()
}

func (f *fakeSleepBus) events() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.log...)
}

type fakeLock struct{ f *fakeSleepBus }

func (l *fakeLock) Close() error { l.f.record("release"); return nil }

func (f *fakeSleepBus) inhibit() (io.Closer, error) {
	f.mu.Lock()
	var err error
	if len(f.inhibitErr) > 0 {
		err = f.inhibitErr[0]
		f.inhibitErr = f.inhibitErr[1:]
	}
	f.mu.Unlock()
	if err != nil {
		f.record("inhibit-fail")
		return nil, err
	}
	f.record("inhibit")
	return &fakeLock{f: f}, nil
}

func (f *fakeSleepBus) signals() <-chan bool { return f.ch }
func (f *fakeSleepBus) close()               { f.record("bus-close") }

// drive runs the watcher, then lets body feed signals. It returns the error.
func drive(t *testing.T, bus *fakeSleepBus, onResume func(), body func(cancel context.CancelFunc)) error {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	res := make(chan error, 1)
	go func() {
		res <- runSleepWatcher(ctx, bus, func() { bus.record("onSleep") }, onResume, func() { bus.record("ready") })
	}()
	body(cancel)
	select {
	case err := <-res:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("watcher did not return")
		return nil
	}
}

func send(t *testing.T, bus *fakeSleepBus, v bool) {
	t.Helper()
	select {
	case bus.ch <- v:
	case <-time.After(5 * time.Second):
		t.Fatal("signal not consumed")
	}
}

func checkEvents(t *testing.T, bus *fakeSleepBus, want []string) {
	t.Helper()
	if got := bus.events(); !reflect.DeepEqual(got, want) {
		t.Fatalf("events = %v, want %v", got, want)
	}
}

func TestSleepCallsOnSleepBeforeRelease(t *testing.T) {
	bus := newFakeSleepBus()
	err := drive(t, bus, nil, func(cancel context.CancelFunc) {
		send(t, bus, true)
		send(t, bus, false) // sync point: sleep handling finished
		cancel()
	})
	if err != nil {
		t.Fatal(err)
	}
	checkEvents(t, bus, []string{"inhibit", "ready", "onSleep", "release", "inhibit", "release", "bus-close"})
}

func TestResumeReinhibitsThenCallsOnResume(t *testing.T) {
	bus := newFakeSleepBus()
	err := drive(t, bus, func() { bus.record("onResume") }, func(cancel context.CancelFunc) {
		send(t, bus, true)
		send(t, bus, false)
		send(t, bus, true) // sync point: resume handling finished
		cancel()
	})
	if err != nil {
		t.Fatal(err)
	}
	checkEvents(t, bus, []string{"inhibit", "ready", "onSleep", "release", "inhibit", "onResume", "onSleep", "release", "bus-close"})
}

func TestInitialInhibitFailureExpiresAndErrors(t *testing.T) {
	bus := newFakeSleepBus()
	bus.inhibitErr = []error{errors.New("denied")}
	if err := drive(t, bus, nil, func(context.CancelFunc) {}); err == nil {
		t.Fatal("want error")
	}
	checkEvents(t, bus, []string{"inhibit-fail", "onSleep", "bus-close"})
}

func TestResumeInhibitFailureExpiresAndErrors(t *testing.T) {
	bus := newFakeSleepBus()
	bus.inhibitErr = []error{nil, errors.New("denied")}
	resumed := false
	err := drive(t, bus, func() { resumed = true }, func(context.CancelFunc) {
		send(t, bus, true)
		send(t, bus, false)
	})
	if err == nil {
		t.Fatal("want error")
	}
	if resumed {
		t.Fatal("onResume called after failed inhibit")
	}
	checkEvents(t, bus, []string{"inhibit", "ready", "onSleep", "release", "inhibit-fail", "onSleep", "bus-close"})
}

func TestSignalChannelCloseExpiresAndErrors(t *testing.T) {
	bus := newFakeSleepBus()
	if err := drive(t, bus, nil, func(context.CancelFunc) { close(bus.ch) }); err == nil {
		t.Fatal("want error")
	}
	checkEvents(t, bus, []string{"inhibit", "ready", "onSleep", "release", "bus-close"})
}

func TestContextCancelReturnsNilAndReleases(t *testing.T) {
	bus := newFakeSleepBus()
	if err := drive(t, bus, nil, func(cancel context.CancelFunc) { cancel() }); err != nil {
		t.Fatal(err)
	}
	checkEvents(t, bus, []string{"inhibit", "ready", "release", "bus-close"})
}

func TestRepeatedCycles(t *testing.T) {
	bus := newFakeSleepBus()
	resumes := 0
	err := drive(t, bus, func() { resumes++ }, func(cancel context.CancelFunc) {
		for i := 0; i < 5; i++ {
			send(t, bus, true)
			send(t, bus, false)
		}
		send(t, bus, true) // sync point
		cancel()
	})
	if err != nil {
		t.Fatal(err)
	}
	var sleeps, inhibits, releases int
	for _, e := range bus.events() {
		switch e {
		case "onSleep":
			sleeps++
		case "inhibit":
			inhibits++
		case "release":
			releases++
		}
	}
	if sleeps != 6 || resumes != 5 || inhibits != 6 || releases != 6 {
		t.Fatalf("sleeps=%d resumes=%d inhibits=%d releases=%d", sleeps, resumes, inhibits, releases)
	}
}
