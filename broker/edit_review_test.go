package broker

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// authorize marks the vault PIN as given so a save needs no prompt.
func authorize(r *editRig) {
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

// Fix 1: an amber save still writes after the PIN turns green. The rig attaches
// the editor, so syncState would close the session if the fix were missing.
func TestEditAmberSaveWritesAfterPINSuccess(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	row, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "Renamed"})
	if code != "" {
		t.Fatalf("amber save code %q", code)
	}
	if row.Name != "Renamed" || r.be.itemCount() != 1 {
		t.Fatalf("write did not happen: row %+v calls %d", row, r.be.itemCount())
	}
}

// Fix 18: an item in a read-only collection is refused.
func TestEditOpenRefusesReadOnlyCollection(t *testing.T) {
	r := newEditRig(t)
	doc := strings.Replace(syntheticItemJSON(r.id), `"edit":true`, `"edit":false`, 1)
	r.be.setItem(r.id, doc)
	if _, code := r.a.EditOpen(context.Background(), r.id); code != "not-editable" {
		t.Fatalf("code %q", code)
	}
}

// Fix 3: every URI is sent with its index; unshowable ones are read-only; a save
// merges uri and match into the stored object and keeps its other keys.
func TestEditURIsKeptAndMerged(t *testing.T) {
	r := newEditRig(t)
	big := strings.Repeat("x", 2100)
	doc := mustJSON(map[string]any{
		"id": r.id, "type": 1, "name": "N", "revisionDate": r.rev, "reprompt": 0, "edit": true,
		"folderId": nil, "notes": "", "fields": []any{},
		"login": map[string]any{
			"username": "u", "password": "p",
			"uris": []any{
				map[string]any{"uri": "https://a.example", "match": nil, "uriChecksum": "sum-a"},
				map[string]any{"uri": big, "match": nil},
				map[string]any{"uri": "https://c.example", "match": 2, "uriChecksum": "sum-c"},
			},
		},
	})
	r.be.setItem(r.id, doc)
	form := r.open(t)
	if len(form.URIs) != 3 || form.URIs[0].ReadOnly || !form.URIs[1].ReadOnly || form.URIs[2].ReadOnly {
		t.Fatalf("form uris %+v", form.URIs)
	}
	for i := range form.URIs {
		if form.URIs[i].Index == nil || *form.URIs[i].Index != i {
			t.Fatalf("uri %d missing index: %+v", i, form.URIs[i])
		}
	}
	authorize(r)
	changes := EditChanges{SetURIs: true, URIs: []EditURI{
		{URI: "https://a.example", Match: intp(3), Index: intp(0)},
		{Keep: intp(1)},
		{URI: "https://c.example", Match: intp(2), Index: intp(2)},
		{URI: "https://d.example"},
	}}
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, changes); code != "" {
		t.Fatalf("save code %q", code)
	}
	var top struct {
		Login struct {
			URIs []map[string]json.RawMessage `json:"uris"`
		} `json:"login"`
	}
	if err := json.Unmarshal(r.be.lastApplied, &top); err != nil || len(top.Login.URIs) != 4 {
		t.Fatalf("applied uris %s", r.be.lastApplied)
	}
	str := func(m map[string]json.RawMessage, k string) string {
		var s string
		_ = json.Unmarshal(m[k], &s)
		return s
	}
	if str(top.Login.URIs[0], "uriChecksum") != "sum-a" || string(top.Login.URIs[0]["match"]) != "3" {
		t.Fatalf("uri0 lost checksum or match: %v", top.Login.URIs[0])
	}
	if str(top.Login.URIs[1], "uri") != big {
		t.Fatal("read-only uri changed or dropped")
	}
	if str(top.Login.URIs[2], "uriChecksum") != "sum-c" {
		t.Fatal("uri2 lost checksum")
	}
	if len(top.Login.URIs[3]) != 2 || str(top.Login.URIs[3], "uri") != "https://d.example" {
		t.Fatalf("new uri got extra keys: %v", top.Login.URIs[3])
	}
}

// Fix 6: a kept hidden field can be renamed while keeping its stored value.
func TestEditFieldKeepRename(t *testing.T) {
	r := newEditRig(t)
	authorize(r)
	r.open(t)
	changes := EditChanges{SetFields: true, Fields: []EditField{
		{Keep: intp(0), HasName: true, Name: "CODE"},
		{Keep: intp(1)},
	}}
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, changes); code != "" {
		t.Fatalf("code %q", code)
	}
	var top struct {
		Fields []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
			Type  int    `json:"type"`
		} `json:"fields"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || len(top.Fields) != 2 {
		t.Fatalf("fields %s", r.be.lastApplied)
	}
	if top.Fields[0].Name != "CODE" || top.Fields[0].Value != "1234" || top.Fields[0].Type != 1 {
		t.Fatalf("rename lost value or type: %+v", top.Fields[0])
	}
}

// Fix 10: tab is allowed in text and CR only in notes; CRLF notes are no change.
func TestEditTextTabAndCRLFNotes(t *testing.T) {
	tab := newEditRig(t)
	authorize(tab)
	tab.open(t)
	if _, code := tab.a.EditSave(context.Background(), tab.id, tab.rev, EditChanges{SetName: true, Name: "a\tb"}); code != "" {
		t.Fatalf("tab name code %q", code)
	}
	cr := newEditRig(t)
	authorize(cr)
	cr.open(t)
	if _, code := cr.a.EditSave(context.Background(), cr.id, cr.rev, EditChanges{SetName: true, Name: "a\rb"}); code != "invalid-request" {
		t.Fatalf("CR name code %q", code)
	}
	crlf := newEditRig(t)
	crlf.be.setItem(crlf.id, mustJSON(map[string]any{
		"id": crlf.id, "type": 1, "name": "N", "revisionDate": crlf.rev, "reprompt": 0, "edit": true,
		"folderId": nil, "notes": "line1\nline2", "fields": []any{},
		"login": map[string]any{"username": "u", "password": "p", "uris": []any{}},
	}))
	authorize(crlf)
	crlf.open(t)
	if _, code := crlf.a.EditSave(context.Background(), crlf.id, crlf.rev, EditChanges{SetNotes: true, Notes: "line1\r\nline2"}); code != "nothing-changed" {
		t.Fatalf("CRLF notes code %q", code)
	}
}

// Fix 15: a save with no real change is refused, including an identical URI list.
func TestEditNoChangeRefused(t *testing.T) {
	r := newEditRig(t)
	authorize(r)
	r.open(t)
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "Synthetic account"}); code != "nothing-changed" {
		t.Fatalf("same name code %q", code)
	}
	uris := []EditURI{{URI: fixtureOrigin + "/login", Index: intp(0)}, {URI: fixtureOrigin + "/two", Match: intp(3), Index: intp(1)}}
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetURIs: true, URIs: uris}); code != "nothing-changed" {
		t.Fatalf("same uris code %q", code)
	}
	if r.be.itemCount() != 0 {
		t.Fatal("no-op wrote")
	}
}

// Fix 11: a missing revisionDate syncs once and is refused if still missing.
func TestEditOpenMissingRevision(t *testing.T) {
	r := newEditRig(t)
	doc := strings.Replace(syntheticItemJSON(r.id), `"revisionDate":"2024-01-01T00:00:00.000Z"`, `"revisionDate":""`, 1)
	r.be.setItem(r.id, doc)
	if _, code := r.a.EditOpen(context.Background(), r.id); code != "conflict-reload" {
		t.Fatalf("code %q", code)
	}
	if r.be.syncCount() != 1 {
		t.Fatalf("sync count %d", r.be.syncCount())
	}
}

// Fix 12: a conflict runs rbw sync once so a reload reads fresh data.
func TestEditConflictSyncs(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	r.be.setItem(r.id, strings.Replace(syntheticItemJSON(r.id), "2024-01-01T00:00:00.000Z", "2024-09-09T09:09:09.000Z", 1))
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "x"}); code != "conflict" {
		t.Fatalf("code %q", code)
	}
	if r.be.syncCount() != 1 {
		t.Fatalf("sync count %d", r.be.syncCount())
	}
}

// Fix 16: folder is checked, the picker is disabled on failure, empty new URIs
// are dropped, and the URI scheme is limited.
func TestEditFolderAndURIChecks(t *testing.T) {
	r := newEditRig(t)
	authorize(r)
	r.open(t)
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetFolder: true, FolderID: strp("dddddddd-dddd-dddd-dddd-dddddddddddd")}); code != "invalid-request" {
		t.Fatalf("unknown folder code %q", code)
	}
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetURIs: true, URIs: []EditURI{{URI: "ftp://x"}}}); code != "invalid-request" {
		t.Fatalf("ftp uri code %q", code)
	}
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetURIs: true, URIs: []EditURI{{URI: "example.com"}, {URI: "androidapp://com.x"}, {URI: "https://ok"}}}); code != "" {
		t.Fatalf("valid schemes code %q", code)
	}

	r2 := newEditRig(t)
	r2.be.mu.Lock()
	r2.be.folders = nil
	r2.be.mu.Unlock()
	authorize(r2)
	form := r2.open(t)
	if !form.FolderListFailed {
		t.Fatal("folder list failure not reported")
	}
	if _, code := r2.a.EditSave(context.Background(), r2.id, r2.rev, EditChanges{SetFolder: true, FolderID: strp("whatever")}); code != "invalid-request" {
		t.Fatalf("folder change with list failed: %q", code)
	}
}

// Fix 17: a null-type field shows as text and is removable; a linked field keeps
// its position.
func TestEditNullTypeAndLinkedFields(t *testing.T) {
	r := newEditRig(t)
	doc := mustJSON(map[string]any{
		"id": r.id, "type": 1, "name": "N", "revisionDate": r.rev, "reprompt": 0, "edit": true,
		"folderId": nil, "notes": "",
		"fields": []any{
			map[string]any{"name": "A", "value": "x", "type": nil},
			map[string]any{"name": "L", "value": "", "type": 3, "linkedId": 42},
			map[string]any{"name": "T", "value": "v", "type": 0},
		},
		"login": map[string]any{"username": "u", "password": "p", "uris": []any{}},
	})
	r.be.setItem(r.id, doc)
	form := r.open(t)
	if len(form.Fields) != 3 {
		t.Fatalf("form fields %+v", form.Fields)
	}
	if form.Fields[0].Type != "text" || !form.Fields[0].FixedType || form.Fields[0].ReadOnly {
		t.Fatalf("null type field %+v", form.Fields[0])
	}
	if !form.Fields[1].ReadOnly {
		t.Fatalf("linked field not read-only: %+v", form.Fields[1])
	}
	authorize(r)
	// Keeping every field is no change.
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetFields: true, Fields: []EditField{{Keep: intp(0)}, {Keep: intp(1)}, {Keep: intp(2)}}}); code != "nothing-changed" {
		t.Fatalf("keep all code %q", code)
	}
	// Removing the null-type field keeps the linked field in position.
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetFields: true, Fields: []EditField{{Keep: intp(1)}, {Keep: intp(2)}}}); code != "" {
		t.Fatalf("remove null field code %q", code)
	}
	var top struct {
		Fields []struct {
			Name string `json:"name"`
		} `json:"fields"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || len(top.Fields) != 2 {
		t.Fatalf("fields %s", r.be.lastApplied)
	}
	if top.Fields[0].Name != "L" || top.Fields[1].Name != "T" {
		t.Fatalf("linked field moved: %+v", top.Fields)
	}
}

// Fix 7: a 20 KiB note arrives over the Dux socket without killing it.
func TestDuxEditSaveLongNote(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{row: ExplorerItem{ID: syntheticItemID, Name: "N", Type: "login", URIs: []string{}}}
	h.d.SetEditor(fe)
	c := h.connect()
	note := strings.Repeat("n", 20*1024)
	c.send(`{"version":"` + duxVersion + `","type":"edit-save","id":"` + exID1 + `","itemId":"` + syntheticItemID + `","revisionDate":"r1","changes":{"notes":"` + note + `"}}`)
	m := c.read()
	if m["type"] != "edit-saved" {
		t.Fatalf("long note reply %v", m)
	}
	if got := fe.lastChange.Notes; got != note {
		t.Fatalf("note length %d", len(got))
	}
	// The connection still works after the large line.
	c.send(`{"version":"` + duxVersion + `","type":"edit-cancel","id":"` + exID1 + `"}`)
	waitFor(t, func() bool { _, cancelled := fe.counts(); return cancelled == 1 })
}

// Fix 9: explorer-close drops the edit session.
func TestExplorerCloseDropsEdit(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{form: DuxEditForm{ItemID: syntheticItemID, RevisionDate: "r1", Type: "login", Name: "n"}}
	h.d.SetEditor(fe)
	h.d.SetExplorer(&fakeExplorer{open: func(context.Context) ([]ExplorerItem, *string, string) { return nil, nil, "" }})
	c := h.connect()
	c.send(`{"version":"` + duxVersion + `","type":"edit-open","id":"` + exID1 + `","itemId":"` + syntheticItemID + `"}`)
	if m := c.read(); m["type"] != "edit-form" {
		t.Fatalf("edit-form %v", m)
	}
	c.send(`{"version":"` + duxVersion + `","type":"explorer-close","id":"` + exID2 + `"}`)
	waitFor(t, func() bool { closed, _ := fe.counts(); return closed >= 1 })
}
