package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

const (
	dtLogin = "018f2e42-aaaa-7bbb-8ccc-0123456789ab" // syntheticItemID
	dtNote  = "018f2e42-bbbb-7bbb-8ccc-0123456789ab"
	dtCard  = "018f2e42-cccc-7bbb-8ccc-0123456789ab"
)

var dtList = fmt.Sprintf(`[
{"id":%q,"name":"L","user":"u","folder":null,"type":"Login","uris":["https://a.example"]},
{"id":%q,"name":"N","user":null,"folder":"F","type":"Note","uris":[]},
{"id":%q,"name":"C","user":null,"folder":null,"type":"Card","uris":[]}]`, dtLogin, dtNote, dtCard)

// dtRaw is a `rbw get --raw` document that also holds the secrets that must
// never reach Dux.
func dtRaw(notes string, fields string) string {
	return `{"id":"x","name":"n","folder":null,"notes":` + notes + `,"history":[{"last_used_date":"d","password":"HISTSECRET"}],` +
		`"fields":` + fields + `,"data":{"username":"u","password":"PWSECRET","totp":"TOTPSECRET","uris":[]}}`
}

func dtBackend(t *testing.T, get string) *RBWBackend {
	t.Helper()
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+dtList, "PASSSMAN_COMMAND_GET="+get)
	return r
}

// dtSetup also attaches the backend to a broker and connects a Dux client.
func dtSetup(t *testing.T, get string) *duxClient {
	t.Helper()
	b := exBroker(t, dtBackend(t, get))
	h := newDuxHarness(t)
	b.AttachExplorer(h.d)
	c := h.connect()
	// Open one explorer session so details, password and field pass the
	// session item check.
	c.send(openLine(exID1))
	c.readItemsAll(exID1)
	return c
}

func reqDetails(id, item string) string {
	return `{"version":"passman-dux/8","type":"item-details","id":"` + id + `","itemId":"` + item + `"}`
}
func reqField(id, item string, index int) string {
	return fmt.Sprintf(`{"version":"passman-dux/8","type":"field","id":%q,"itemId":%q,"index":%d}`, id, item, index)
}

// readLong keeps the original wire line for escaping and disclosure checks.
func (c *duxClient) readLong() (string, map[string]any) {
	c.t.Helper()
	_ = c.c.SetReadDeadline(time.Now().Add(90 * time.Second))
	line, err := c.br.ReadString('\n')
	if err != nil {
		c.t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(line), &m); err != nil {
		c.t.Fatal(err)
	}
	return line, m
}

func noSecrets(t *testing.T, line string) {
	t.Helper()
	for _, s := range []string{"PWSECRET", "TOTPSECRET", "HISTSECRET", "password", "totp", "history"} {
		if strings.Contains(line, s) {
			t.Fatalf("reply holds %q: %s", s, line)
		}
	}
}

func TestRBWListHasLoginsAndNotes(t *testing.T) {
	r := dtBackend(t, "{}")
	items, err := r.List(context.Background())
	if err != nil || len(items) != 2 || items[0].Type != "login" || items[1].Type != "note" ||
		items[1].User != nil || len(items[1].URIs) != 0 || items[1].Folder == nil {
		t.Fatalf("list: %+v %v", items, err)
	}
}

func TestDetailsWireLoginWithNotesAndFields(t *testing.T) {
	c := dtSetup(t, dtRaw(`"line1\nline2 <&>"`, `[{"name":"Q","value":"A-VALUE","type":"hidden","extra":1},{"name":null,"value":null}]`))
	c.send(reqDetails(exID1, dtLogin))
	line, _ := c.readLong()
	want := `{"version":"passman-dux/8","type":"item-details","id":"` + exID1 + `","itemId":"` + dtLogin +
		`","notes":"line1\nline2 <&>","fields":[{"index":0,"name":"Q"},{"index":1,"name":null}]}` + "\n"
	if line != want {
		t.Fatalf("got %q", line)
	}
	noSecrets(t, line)
	if strings.Contains(line, "A-VALUE") {
		t.Fatal("field value sent in details")
	}
	// A note item, then a Card, which is not served.
	c.send(reqDetails(exID2, dtNote))
	if line, m := c.readLong(); m["type"] != "item-details" || m["itemId"] != dtNote {
		t.Fatalf("got %q", line)
	}
	c.send(reqDetails(exID3, dtCard))
	if _, m := c.readLong(); m["code"] != "item-not-found" {
		t.Fatalf("got %v", m)
	}
}

func TestFieldWireAndPasswordOnNote(t *testing.T) {
	c := dtSetup(t, dtRaw(`null`, `[{"name":"Q","value":"va\"l\nue"}]`))
	c.send(reqField(exID1, dtLogin, 0))
	line, m := c.readLong()
	if m["type"] != "field" || m["id"] != exID1 || m["itemId"] != dtLogin || m["index"] != float64(0) || m["value"] != "va\"l\nue" {
		t.Fatalf("got %q", line)
	}
	noSecrets(t, line)
	c.send(`{"version":"passman-dux/8","type":"password","id":"` + exID2 + `","itemId":"` + dtNote + `"}`)
	if _, m := c.readLong(); m["type"] != "explorer-error" || m["code"] != "item-not-found" {
		t.Fatalf("got %v", m)
	}
}

func TestDetailsBackend(t *testing.T) {
	ctx := context.Background()
	r := dtBackend(t, dtRaw(`null`, `[]`))
	det, err := r.Details(ctx, dtLogin)
	if err != nil || det.Notes != nil || len(det.FieldNames) != 0 {
		t.Fatalf("null notes: %+v %v", det, err)
	}
	r = dtBackend(t, dtRaw(`"`+strings.Repeat("a", 24*1024+1)+`"`, `[]`))
	if _, err := r.Details(ctx, dtLogin); !errors.Is(err, errTooLarge) {
		t.Fatalf("notes too large: %v", err)
	}
	r = dtBackend(t, dtRaw(`"`+strings.Repeat("a", 24*1024)+`"`, `[]`))
	if det, err := r.Details(ctx, dtLogin); err != nil || len(*det.Notes) != 24*1024 {
		t.Fatalf("notes at limit: %v", err)
	}
	if _, err := r.Details(ctx, "not-an-id"); err == nil {
		t.Fatal("bad id")
	}
}

func TestFieldBackend(t *testing.T) {
	ctx := context.Background()
	r := dtBackend(t, dtRaw(`null`, `[{"name":"A","value":"x"},{"name":"E","value":null},{"name":"Big","value":"`+strings.Repeat("b", 4097)+`"},{"name":"Ok","value":"`+strings.Repeat("c", 4096)+`"}]`))
	if v, err := r.Field(ctx, dtLogin, 0); err != nil || string(v) != "x" {
		t.Fatal("field 0", err)
	}
	if v, err := r.Field(ctx, dtLogin, 1); err != nil || v == nil || len(v) != 0 {
		t.Fatal("null value", err)
	}
	if _, err := r.Field(ctx, dtLogin, 2); !errors.Is(err, errTooLarge) {
		t.Fatal("too large", err)
	}
	if v, err := r.Field(ctx, dtLogin, 3); err != nil || len(v) != 4096 {
		t.Fatal("at limit", err)
	}
	if _, err := r.Field(ctx, dtLogin, 4); !errors.Is(err, errFieldNotFound) {
		t.Fatal("range", err)
	}
	if _, err := r.Field(ctx, dtLogin, -1); !errors.Is(err, errFieldNotFound) {
		t.Fatal("negative", err)
	}
	setRBWUnlocked(t, r.Command, false)
	if _, err := r.Field(ctx, dtLogin, 0); err == nil {
		t.Fatal("locked")
	}
	if _, err := r.Details(ctx, dtLogin); err == nil {
		t.Fatal("locked details")
	}
}

func TestDetailsEscapedLineOverCapIsTooLarge(t *testing.T) {
	// 24 KiB of control bytes escapes to 6 bytes each: over the 64 KiB cap.
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{details: func(context.Context, string) (ItemDetails, string) {
		return ItemDetails{Notes: strp(strings.Repeat("\x01", 24*1024))}, ""
	}})
	c := h.connect()
	c.send(reqDetails(exID1, dtLogin))
	if m := c.read(); m["code"] != "too-large" {
		t.Fatalf("got %v", m)
	}
}

func TestDetailsAndFieldErrorCodesPassThrough(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{
		details: func(context.Context, string) (ItemDetails, string) { return ItemDetails{}, "vault-locked" },
		field:   func(context.Context, string, int) ([]byte, string) { return nil, "field-not-found" },
	})
	c := h.connect()
	c.send(reqDetails(exID1, dtLogin))
	if m := c.read(); m["code"] != "vault-locked" || m["id"] != exID1 {
		t.Fatalf("got %v", m)
	}
	c.send(reqField(exID2, dtLogin, 0))
	if m := c.read(); m["code"] != "field-not-found" || m["id"] != exID2 {
		t.Fatalf("got %v", m)
	}
}

func TestDetailsFieldStrictDecode(t *testing.T) {
	p := `{"version":"passman-dux/8","type":"`
	i := `"id":"` + exID1 + `","itemId":"` + exUID + `"`
	bad := []string{
		p + `item-details",` + i + `,"x":1}`,
		p + `item-details",` + i + `,"index":0}`,
		p + `item-details","id":"` + exID1 + `"}`,
		p + `item-details","id":"` + exID1 + `","itemId":"nope"}`,
		p + `field",` + i + `}`,
		p + `field",` + i + `,"index":"1"}`,
		p + `field",` + i + `,"index":1.5}`,
		p + `field",` + i + `,"index":-1}`,
		p + `field",` + i + `,"index":10000}`,
		p + `field",` + i + `,"index":null}`,
		p + `field",` + i + `,"index":0,"x":1}`,
		p + `field",` + i + `,"index":0,"index":0}`,
	}
	for _, line := range bad {
		h := newDuxHarness(t)
		c := h.connect()
		c.send(line)
		c.expectClosed()
	}
}

func TestDetailsAndFieldShareBusyLimit(t *testing.T) {
	h := newDuxHarness(t)
	release := make(chan struct{})
	block := func(ctx context.Context) {
		select {
		case <-release:
		case <-ctx.Done():
		}
	}
	h.d.SetExplorer(&fakeExplorer{
		pw: func(ctx context.Context, _ string) ([]byte, string) { block(ctx); return []byte("p"), "" },
		details: func(ctx context.Context, _ string) (ItemDetails, string) {
			block(ctx)
			return ItemDetails{}, ""
		},
		field: func(ctx context.Context, _ string, _ int) ([]byte, string) { block(ctx); return []byte("v"), "" },
	})
	c := h.connect()
	ids := []string{exID1, exID2, exID3, "44444444444444444444444444444444", "55555555555555555555555555555555"}
	c.send(`{"version":"passman-dux/8","type":"password","id":"` + ids[0] + `","itemId":"` + exUID + `"}`)
	c.send(reqDetails(ids[1], exUID))
	c.send(reqField(ids[2], exUID, 0))
	c.send(reqDetails(ids[3], exUID))
	c.send(reqField(ids[4], exUID, 0))
	if m := c.read(); m["code"] != "busy" || m["id"] != ids[4] {
		t.Fatalf("got %v", m)
	}
	close(release)
	for range 4 {
		if m := c.read(); m["type"] == "explorer-error" {
			t.Fatalf("got %v", m)
		}
	}
}
