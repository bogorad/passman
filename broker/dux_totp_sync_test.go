package broker

import (
	"context"
	"testing"
	"time"
)

func TestExplorerTOTPMessage(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{totp: func(_ context.Context, id string) ([]byte, int, int, string) {
		if id != exUID {
			return nil, 0, 0, "item-not-found"
		}
		return []byte("123456"), 30, 18, ""
	}})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"totp","id":"` + exID1 + `","itemId":"` + exUID + `"}`)
	m := c.read()
	if m["type"] != "totp" || m["id"] != exID1 || m["itemId"] != exUID {
		t.Fatalf("totp reply %v", m)
	}
	if m["code"] != "123456" || m["period"] != float64(30) || m["remaining"] != float64(18) {
		t.Fatalf("totp fields %v", m)
	}
}

func TestExplorerTOTPNoTOTP(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{totp: func(context.Context, string) ([]byte, int, int, string) {
		return nil, 0, 0, "no-totp"
	}})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"totp","id":"` + exID1 + `","itemId":"` + exUID + `"}`)
	m := c.read()
	if m["type"] != "explorer-error" || m["code"] != "no-totp" {
		t.Fatalf("totp error %v", m)
	}
}

// A totp request counts against the same four in-flight cap as password.
func TestExplorerTOTPInFlightCap(t *testing.T) {
	h := newDuxHarness(t)
	block := make(chan struct{})
	h.d.SetExplorer(&fakeExplorer{totp: func(context.Context, string) ([]byte, int, int, string) {
		<-block
		return []byte("123456"), 30, 18, ""
	}})
	c := h.connect()
	for i := 0; i < duxMaxPasswordIO; i++ {
		c.send(`{"version":"` + duxVersion + `","type":"totp","id":"` + exID1 + `","itemId":"` + exUID + `"}`)
	}
	// The next one is over the cap.
	c.send(`{"version":"` + duxVersion + `","type":"totp","id":"` + exID2 + `","itemId":"` + exUID + `"}`)
	m := c.read()
	if m["type"] != "explorer-error" || m["code"] != "busy" || m["id"] != exID2 {
		t.Fatalf("want busy, got %v", m)
	}
	close(block)
	for i := 0; i < duxMaxPasswordIO; i++ {
		_ = c.read()
	}
}

func TestExplorerCopyTOTP(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{copy: func(_ context.Context, id, what string, _, _ int) string {
		if what != "totp" || id != exUID {
			return "unavailable"
		}
		return ""
	}})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"copy","id":"` + exID1 + `","itemId":"` + exUID + `","what":"totp"}`)
	m := c.read()
	if m["type"] != "copied" || m["id"] != exID1 {
		t.Fatalf("copy totp %v", m)
	}
}

func TestExplorerSync(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{sync: func(context.Context) string { return "" }})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"sync","id":"` + exID1 + `"}`)
	m := c.read()
	if m["type"] != "synced" || m["id"] != exID1 {
		t.Fatalf("sync reply %v", m)
	}
}

func TestExplorerSyncFailed(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{sync: func(context.Context) string { return "sync-failed" }})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"sync","id":"` + exID1 + `"}`)
	m := c.read()
	if m["type"] != "explorer-error" || m["code"] != "sync-failed" {
		t.Fatalf("sync error %v", m)
	}
}

func TestExplorerParseRejectsBadTOTPAndSync(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{})
	for _, line := range []string{
		`{"version":"` + duxVersion + `","type":"totp","id":"` + exID1 + `"}`,
		`{"version":"` + duxVersion + `","type":"totp","id":"` + exID1 + `","itemId":"not-a-uuid"}`,
		`{"version":"` + duxVersion + `","type":"sync"}`,
		`{"version":"` + duxVersion + `","type":"sync","id":"` + exID1 + `","x":1}`,
		`{"version":"` + duxVersion + `","type":"copy","id":"` + exID1 + `","itemId":"` + exUID + `","what":"totp","index":0}`,
	} {
		if _, ok := parseDuxExplorerRequest([]byte(line)); ok {
			t.Fatalf("accepted %s", line)
		}
	}
}

// Flags come from the match index: a login with a password, one without, and
// one with TOTP.
func TestExplorerFlagsFromIndex(t *testing.T) {
	entries := []string{listEntry(1, "full", "https://a.example/"), listEntry(2, "nopw", "https://a.example/"), listEntry(3, "totp", "https://a.example/")}
	r, command := indexRBW(t, entries, nil)
	uris := `[{"uri":"https://a.example/","match_type":null}]`
	writeGet(t, command, idN(1), `{"data":{"username":"u","password":"pw","totp":null,"uris":`+uris+`}}`)
	writeGet(t, command, idN(2), `{"data":{"username":"u","password":null,"totp":null,"uris":`+uris+`}}`)
	writeGet(t, command, idN(3), `{"data":{"username":"u","password":null,"totp":"otpauth://totp/x?secret=ABC&period=60","uris":`+uris+`}}`)
	flags, err := r.ExplorerFlags(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got := flags[idN(1)]; !got.HasPassword || got.HasTotp {
		t.Fatalf("full flags %+v", got)
	}
	if got := flags[idN(2)]; got.HasPassword || got.HasTotp {
		t.Fatalf("nopw flags %+v", got)
	}
	if got := flags[idN(3)]; got.HasPassword || !got.HasTotp {
		t.Fatalf("totp flags %+v", got)
	}
}

func TestExplorerOpenAppliesFlags(t *testing.T) {
	entries := []string{listEntry(1, "full", "https://a.example/")}
	r, command := indexRBW(t, entries, nil)
	writeGet(t, command, idN(1), `{"data":{"username":"u","password":"pw","totp":"secret","uris":[{"uri":"https://a.example/","match_type":null}]}}`)
	// Build the index first: explorer-open only reads flags from a ready index
	// and never waits for the build.
	if _, err := r.ExplorerFlags(context.Background()); err != nil {
		t.Fatal(err)
	}
	b := exBroker(t, r)
	items, _, code := (&explorerAdapter{b: b}).Open(context.Background())
	if code != "" || len(items) != 1 {
		t.Fatalf("open %d %q", len(items), code)
	}
	if !items[0].HasPassword || !items[0].HasTotp {
		t.Fatalf("flags %+v", items[0])
	}
}

// explorer-open must not wait for the match index: with no ready index it
// returns the items with the flags false.
func TestExplorerOpenDoesNotWaitForIndex(t *testing.T) {
	entries := []string{listEntry(1, "full", "https://a.example/")}
	r, _ := indexRBW(t, entries, nil)
	b := exBroker(t, r)
	items, _, code := (&explorerAdapter{b: b}).Open(context.Background())
	if code != "" || len(items) != 1 {
		t.Fatalf("open %d %q", len(items), code)
	}
	if items[0].HasPassword || items[0].HasTotp {
		t.Fatalf("flags came from an unbuilt index: %+v", items[0])
	}
}

// A Login with no saved URI still gets its copy flags from the index; matching
// keeps using only items with URIs.
func TestExplorerFlagsLoginWithoutURIs(t *testing.T) {
	entries := []string{listEntry(1, "totponly")}
	r, command := indexRBW(t, entries, nil)
	writeGet(t, command, idN(1), `{"data":{"username":"u","password":null,"totp":"secret","uris":[]}}`)
	flags, err := r.ExplorerFlags(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got, ok := flags[idN(1)]
	if !ok || got.HasPassword || !got.HasTotp {
		t.Fatalf("flags %+v present %v", got, ok)
	}
}

func TestExplorerTOTPPeriodAndCode(t *testing.T) {
	get := `{"data":{"username":"u","password":"pw","totp":"otpauth://totp/x?secret=ABC&period=60","uris":[]}}`
	r := dtBackend(t, get)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_CODE=654321")
	b := exBroker(t, r)
	a := &explorerAdapter{b: b}
	if _, _, code := a.Open(context.Background()); code != "" {
		t.Fatalf("open %q", code)
	}
	code, period, remaining, ec := a.TOTP(context.Background(), dtLogin)
	defer clear(code)
	if ec != "" {
		t.Fatalf("totp code %q", ec)
	}
	if string(code) != "654321" || period != 60 || remaining < 1 || remaining > 60 {
		t.Fatalf("code %q period %d remaining %d", code, period, remaining)
	}
}

func TestExplorerTOTPNoSecret(t *testing.T) {
	r := dtBackend(t, dtRaw("null", "[]"))
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_CODE=123456")
	b := exBroker(t, r)
	a := &explorerAdapter{b: b}
	if _, _, code := a.Open(context.Background()); code != "" {
		t.Fatalf("open %q", code)
	}
	// dtRaw has totp "TOTPSECRET" (a bare secret), so the period is 30.
	_, period, _, ec := a.TOTP(context.Background(), dtLogin)
	if ec != "" || period != 30 {
		t.Fatalf("period %d code %q", period, ec)
	}
}

func TestExplorerCopyTOTPAdapter(t *testing.T) {
	get := `{"data":{"username":"u","password":"pw","totp":"secret","uris":[]}}`
	r := dtBackend(t, get)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_CODE=654321")
	b := exBroker(t, r)
	b.clipboard = &fakeClipboard{}
	a := &explorerAdapter{b: b}
	if _, _, code := a.Open(context.Background()); code != "" {
		t.Fatalf("open %q", code)
	}
	if code := a.Copy(context.Background(), dtLogin, "totp", 0, 30); code != "" {
		t.Fatalf("copy totp %q", code)
	}
}

func TestExplorerSyncAdapter(t *testing.T) {
	r, _ := indexRBW(t, []string{listEntry(1, "a", "https://a.example/")}, nil)
	b := exBroker(t, r)
	a := &explorerAdapter{b: b}
	if code := a.Sync(context.Background()); code != "" {
		t.Fatalf("sync %q", code)
	}
}

// A second TOTP request for the same item reuses the cached period: only
// `rbw code` runs, not another `rbw get --raw`.
func TestExplorerTOTPPeriodCached(t *testing.T) {
	get := `{"data":{"username":"u","password":"pw","totp":"otpauth://totp/x?secret=ABC&period=60","uris":[]}}`
	r := dtBackend(t, get)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_CODE=654321")
	b := exBroker(t, r)
	a := &explorerAdapter{b: b}
	if _, _, code := a.Open(context.Background()); code != "" {
		t.Fatalf("open %q", code)
	}
	if _, _, _, ec := a.TOTP(context.Background(), dtLogin); ec != "" {
		t.Fatalf("first totp %q", ec)
	}
	before := countCalls(t, r.Command, "get")
	_, period, _, ec := a.TOTP(context.Background(), dtLogin)
	if ec != "" || period != 60 {
		t.Fatalf("second totp period %d code %q", period, ec)
	}
	if after := countCalls(t, r.Command, "get"); after != before {
		t.Fatalf("cached period still ran get: %d -> %d", before, after)
	}
}

// Sync returns as soon as `rbw sync` succeeds; the index rebuild runs in the
// background and does not delay the reply.
func TestExplorerSyncDoesNotWaitForRebuild(t *testing.T) {
	r, _ := indexRBW(t, []string{listEntry(1, "a", "https://a.example/")}, nil)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_GET_SLOW=2s")
	b := exBroker(t, r)
	a := &explorerAdapter{b: b}
	start := time.Now()
	if code := a.Sync(context.Background()); code != "" {
		t.Fatalf("sync %q", code)
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("sync waited for the rebuild: %v", d)
	}
}

// A second sync while the first is in flight is refused with busy.
func TestExplorerSyncBusyWhileInFlight(t *testing.T) {
	h := newDuxHarness(t)
	block := make(chan struct{})
	h.d.SetExplorer(&fakeExplorer{sync: func(context.Context) string {
		<-block
		return ""
	}})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"sync","id":"` + exID1 + `"}`)
	c.send(`{"version":"` + duxVersion + `","type":"sync","id":"` + exID2 + `"}`)
	m := c.read()
	if m["type"] != "explorer-error" || m["code"] != "busy" || m["id"] != exID2 {
		t.Fatalf("want busy, got %v", m)
	}
	close(block)
	if m := c.read(); m["type"] != "synced" || m["id"] != exID1 {
		t.Fatalf("first sync reply %v", m)
	}
}
