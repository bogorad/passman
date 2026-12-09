package broker

import (
	"context"
	"sync"
	"testing"
)

type blockingListBackend struct {
	*explorerFakeBackend
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (b *blockingListBackend) List(ctx context.Context) ([]ExplorerItem, error) {
	b.once.Do(func() { close(b.started) })
	select {
	case <-b.release:
	case <-ctx.Done():
	}
	return b.explorerFakeBackend.List(ctx)
}

func TestExplorerCloseIgnoresLateOpen(t *testing.T) {
	be := &blockingListBackend{
		explorerFakeBackend: &explorerFakeBackend{FixtureBackend: &FixtureBackend{}, items: []ExplorerItem{{ID: exUID, Name: "a", Type: "login"}}},
		started:             make(chan struct{}),
		release:             make(chan struct{}),
	}
	b := exBroker(t, be)
	a := &explorerAdapter{b: b}
	done := make(chan struct{})
	go func() { _, _, _ = a.Open(context.Background()); close(done) }()
	<-be.started
	a.Close()
	close(be.release)
	<-done
	if _, ok := a.itemType(exUID); ok {
		t.Fatal("an open that finished after Close installed its list")
	}
}

func TestExplorerCloseThenReopenNotBusy(t *testing.T) {
	h := newDuxHarness(t)
	secondStarted := make(chan struct{})
	release := make(chan struct{})
	var mu sync.Mutex
	calls := 0
	h.d.SetExplorer(&fakeExplorer{open: func(ctx context.Context) ([]ExplorerItem, *string, string) {
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 2 {
			close(secondStarted)
		}
		select {
		case <-release:
		case <-ctx.Done():
		}
		return nil, nil, ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	c.send(`{"version":"passman-dux/9","type":"explorer-close"}`)
	c.send(openLine(exID2))
	<-secondStarted
	close(release)
	if n, _, _ := c.readItemsAll(exID2); n != 0 {
		t.Fatal("items")
	}
}

func TestExplorerListClearedOnDuxReplacement(t *testing.T) {
	be := &explorerFakeBackend{FixtureBackend: &FixtureBackend{}, items: []ExplorerItem{{ID: exUID, Name: "a", Type: "login"}}}
	b := exBroker(t, be)
	h := newDuxHarness(t)
	b.AttachExplorer(h.d)
	c := h.connect()
	c.send(openLine(exID1))
	c.readItemsAll(exID1)
	if _, ok := b.explorer.itemType(exUID); !ok {
		t.Fatal("no list after open")
	}
	_ = h.connect() // a new connection replaces the old one
	waitFor(t, func() bool {
		_, ok := b.explorer.itemType(exUID)
		return !ok
	})
}
