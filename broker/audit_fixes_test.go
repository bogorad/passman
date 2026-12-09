package broker

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestServeListenerFailureClosesConnection(t *testing.T) {
	path := filepath.Join(t.TempDir(), "dux.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	d := NewDuxServer()
	d.Vault = func(_ context.Context, send func(bool, bool)) { send(false, false) }
	done := make(chan error, 1)
	go func() { done <- d.Serve(context.Background(), l) }()
	h := &duxHarness{t: t, d: d, path: path}
	h.connect()
	res := make(chan error, 1)
	go func() {
		_, _, err := d.Prompt(context.Background(), DuxPrompt{Item: "x", Site: "https://example.com"})
		res <- err
	}()
	waitFor(t, func() bool {
		d.mu.Lock()
		defer d.mu.Unlock()
		return d.pending != nil
	})
	_ = l.Close() // listener fails from outside while ctx stays live
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("want accept error")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Serve did not return")
	}
	select {
	case err := <-res:
		if !errors.Is(err, ErrDuxUnavailable) {
			t.Fatalf("prompt error %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("prompt not released")
	}
}

func TestRBWCacheRevisionPermissions(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "cache")
	if err := os.WriteFile(cache, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	r := &RBWBackend{CachePath: cache}
	for _, c := range []struct {
		mode os.FileMode
		ok   bool
	}{{0640, true}, {0600, true}, {0660, false}, {0644, false}, {0604, false}} {
		if err := os.Chmod(cache, c.mode); err != nil {
			t.Fatal(err)
		}
		if _, err := r.cacheRevision(); (err == nil) != c.ok {
			t.Errorf("mode %o: err=%v want ok=%v", c.mode, err, c.ok)
		}
	}
}

func TestFixtureItemIDOnlyForFixtureConfig(t *testing.T) {
	if validItemID("fixture-account", false) || validItemID("fixture-account-2", false) {
		t.Fatal("real host accepted fixture id")
	}
	if !validItemID("fixture-account", true) || !validItemID("fixture-account-2", true) {
		t.Fatal("fixture host rejected fixture id")
	}
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.FrameURL = frameURL(c)
	q.Plan = &p
	q.ItemID = "fixture-account"
	data, err := json.Marshal(q)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DecodeRequest(data); err == nil {
		t.Fatal("strict decode accepted fixture id")
	}
	if _, err := decodeRequest(data, true); err != nil {
		t.Fatalf("fixture decode rejected: %v", err)
	}
	r := setup(t)
	r.green(t)
	r.b.config.FixtureItemIDs = false
	if out := r.s.Handle(context.Background(), q); out.Code != "invalid-request" {
		t.Fatalf("real config: %+v", out)
	}
	r.b.config.FixtureItemIDs = true
	if out := r.s.Handle(context.Background(), q); out.Type != "native-approved" {
		t.Fatalf("fixture config: %+v", out)
	}
}
