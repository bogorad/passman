package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"unicode/utf8"
)

// Dux socket: vault editing messages (passman-dux/9). Dux sends edit-open,
// create-open, generate, generated-reveal, edit-summary, edit-save,
// item-create, item-delete and edit-cancel. The broker answers edit-form,
// generated, generated-value, edit-summary, edit-saved, item-created,
// item-deleted or edit-error. A typed password or a TOTP secret travels once,
// in edit-save or item-create. The broker keeps the item JSON for the session
// only and never logs a value.

// EditURI is one URI. In the form, Index is the original position and ReadOnly
// marks a URI the broker could not put in the form. In a save, Keep copies the
// stored URI object by index; Index merges uri and match into the stored object;
// a nil Index is a new URI. A nil Match is the default match type.
type EditURI struct {
	URI      string `json:"uri"`
	Match    *int   `json:"match"`
	Index    *int   `json:"index,omitempty"`
	ReadOnly bool   `json:"readOnly,omitempty"`
	Keep     *int   `json:"keep,omitempty"`
}

// EditPassword is a new password: a typed value or a generated handle. Set is
// the edit-summary marker: a password is set but its value is not sent.
type EditPassword struct {
	Value  *string `json:"value,omitempty"`
	Handle *string `json:"handle,omitempty"`
	Set    bool    `json:"set,omitempty"`
}

// EditField is one custom field in the full new list. {keep: index} copies a
// stored field; {keep: index, name: "..."} renames it while keeping its value.
type EditField struct {
	Keep    *int
	Name    string
	HasName bool
	Type    string // text, hidden or boolean
	Value   string
}

// EditTOTP is a TOTP secret change: a new base32 secret (or otpauth URI), a
// clear, or the edit-summary marker Set (a secret is set, value not sent).
type EditTOTP struct {
	Value *string
	Clear bool
	Set   bool
}

// EditChanges holds only the changed parts of one edit.
type EditChanges struct {
	SetName     bool
	Name        string
	SetUsername bool
	Username    string
	Password    *EditPassword
	SetURIs     bool
	URIs        []EditURI
	SetNotes    bool
	Notes       string
	SetFolder   bool
	FolderID    *string
	SetFields   bool
	Fields      []EditField
	TOTP        *EditTOTP
}

// DuxEditForm is the non-secret edit form that Dux shows. It never holds the
// password or a hidden field value.
type DuxEditForm struct {
	ItemID       string
	RevisionDate string
	Type         string // login or note
	Name         string
	Username     *string
	URIs         []EditURI
	Notes        *string
	FolderID     *string
	Folders      []EditFolder
	Fields       []EditFormField
	HasPassword  bool
	HasTotp      bool
	// FolderListFailed is true when `rbw folder list` failed, so the picker is
	// disabled rather than showing a misleading empty list.
	FolderListFailed bool
}

// EditFolder is one folder the picker shows.
type EditFolder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// EditFormField is one custom field. Value is set only for text and boolean
// fields. A hidden field reports HasValue and keeps its value. ReadOnly fields
// (linked or unknown) are kept in place and never edited; FixedType fields (a
// null type) display as text and cannot change type.
type EditFormField struct {
	Index     int     `json:"index"`
	Name      *string `json:"name"`
	Type      string  `json:"type"`
	Value     *string `json:"value,omitempty"`
	HasValue  bool    `json:"hasValue"`
	ReadOnly  bool    `json:"readOnly,omitempty"`
	FixedType bool    `json:"fixedType,omitempty"`
}

// DuxEditor is the broker side of vault editing. The code is empty on success,
// else a fixed edit error code. The caller clears a generated value buffer.
type DuxEditor interface {
	EditOpen(ctx context.Context, itemID string) (DuxEditForm, string)
	// CreateOpen starts a new-item form; ItemCreate writes the new item after
	// approval. ItemDelete moves an item to the trash after approval.
	CreateOpen(ctx context.Context, itemType string) (DuxEditForm, string)
	ItemCreate(ctx context.Context, itemType string, changes EditChanges) (ExplorerItem, string)
	ItemDelete(ctx context.Context, itemID string) string
	Generate(ctx context.Context, length int) (handle, code string)
	GeneratedReveal(handle string) (value []byte, code string)
	// EditSummary returns the same human change labels the approval prompt
	// shows, so a summary the user confirms matches what the broker approves.
	EditSummary(itemID string, changes EditChanges) ([]string, string)
	// CreateSummary returns the change labels of a new item without writing.
	CreateSummary(itemType string, changes EditChanges) ([]string, string)
	EditSave(ctx context.Context, itemID, revisionDate string, changes EditChanges) (ExplorerItem, string)
	// Cancel drops the session copy and generated handles.
	Cancel()
	// Close drops the session on lock, sleep, disconnect or a new open.
	Close()
}

// duxEditReq is one decoded edit request.
type duxEditReq struct {
	kind         string
	id           string
	itemID       string
	itemType     string
	revisionDate string
	length       int
	handle       string
	changes      EditChanges
}

const (
	editMaxRevisionBytes = 64
	editMaxURIs          = 50
	editMaxURI           = 2048
	editMaxName          = 512
	editMaxUsername      = 512
	editMaxPassword      = 1024
	editMaxNotes         = 24 * 1024
	editMaxFields        = 50
	editMaxFieldName     = 512
	editMaxFieldValue    = 4096
	editMinGenerate      = 8
	editMaxGenerate      = 128
	editDefaultGenerate  = 20
)

// parseDuxEditRequest strictly decodes one edit line. A duplicate key, an
// unknown field or a wrong type is a bad line.
func parseDuxEditRequest(line []byte) (req duxEditReq, ok bool) {
	if len(line) == 0 || len(line) > duxMaxEditLine || !utf8.Valid(line) {
		return
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return
	}
	if _, err := dec.Token(); err != io.EOF {
		return
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil {
		return
	}
	if required(f, "version", "type") != nil {
		return
	}
	var version string
	if json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &req.kind) != nil {
		return duxEditReq{}, false
	}
	if required(f, "id") != nil || json.Unmarshal(f["id"], &req.id) != nil || !validDuxID(req.id) {
		return duxEditReq{}, false
	}
	switch req.kind {
	case "edit-open":
		if len(f) != 4 || required(f, "itemId") != nil || json.Unmarshal(f["itemId"], &req.itemID) != nil || !rbwID.MatchString(req.itemID) {
			return duxEditReq{}, false
		}
	case "create-open":
		if len(f) != 4 || required(f, "itemType") != nil ||
			json.Unmarshal(f["itemType"], &req.itemType) != nil || (req.itemType != "login" && req.itemType != "note") {
			return duxEditReq{}, false
		}
	case "item-delete":
		if len(f) != 4 || required(f, "itemId") != nil || json.Unmarshal(f["itemId"], &req.itemID) != nil || !rbwID.MatchString(req.itemID) {
			return duxEditReq{}, false
		}
	case "generate":
		if len(f) != 3 && len(f) != 4 {
			return duxEditReq{}, false
		}
		for k := range f {
			switch k {
			case "version", "type", "id", "length":
			default:
				return duxEditReq{}, false
			}
		}
		req.length = editDefaultGenerate
		if raw, has := f["length"]; has {
			if json.Unmarshal(raw, &req.length) != nil {
				return duxEditReq{}, false
			}
		}
	case "generated-reveal":
		if len(f) != 4 || required(f, "handle") != nil || json.Unmarshal(f["handle"], &req.handle) != nil || !validDuxID(req.handle) {
			return duxEditReq{}, false
		}
	case "edit-summary":
		if required(f, "changes") != nil {
			return duxEditReq{}, false
		}
		var hasItem, hasType bool
		if _, hasItem = f["itemId"]; hasItem {
			if json.Unmarshal(f["itemId"], &req.itemID) != nil || !rbwID.MatchString(req.itemID) {
				return duxEditReq{}, false
			}
		}
		if _, hasType = f["itemType"]; hasType {
			if json.Unmarshal(f["itemType"], &req.itemType) != nil || (req.itemType != "login" && req.itemType != "note") {
				return duxEditReq{}, false
			}
		}
		if hasItem == hasType {
			return duxEditReq{}, false // exactly one of itemId and itemType
		}
		want := 5
		for k := range f {
			switch k {
			case "version", "type", "id", "itemId", "itemType", "changes":
			default:
				return duxEditReq{}, false
			}
		}
		if len(f) != want {
			return duxEditReq{}, false
		}
		var okSummary bool
		req.changes, okSummary = parseSummaryChanges(f["changes"])
		if !okSummary {
			return duxEditReq{}, false
		}
	case "item-create":
		if len(f) != 5 || required(f, "itemType", "changes") != nil ||
			json.Unmarshal(f["itemType"], &req.itemType) != nil || (req.itemType != "login" && req.itemType != "note") {
			return duxEditReq{}, false
		}
		for k := range f {
			switch k {
			case "version", "type", "id", "itemType", "changes":
			default:
				return duxEditReq{}, false
			}
		}
		var okCreate bool
		req.changes, okCreate = parseEditChanges(f["changes"])
		if !okCreate {
			return duxEditReq{}, false
		}
	case "edit-save":
		if len(f) != 6 || required(f, "itemId", "revisionDate", "changes") != nil ||
			json.Unmarshal(f["itemId"], &req.itemID) != nil || !rbwID.MatchString(req.itemID) ||
			json.Unmarshal(f["revisionDate"], &req.revisionDate) != nil ||
			len(req.revisionDate) > editMaxRevisionBytes || !utf8.ValidString(req.revisionDate) {
			return duxEditReq{}, false
		}
		for k := range f {
			switch k {
			case "version", "type", "id", "itemId", "revisionDate", "changes":
			default:
				return duxEditReq{}, false
			}
		}
		var okChanges bool
		req.changes, okChanges = parseEditChanges(f["changes"])
		if !okChanges {
			return duxEditReq{}, false
		}
	case "edit-cancel":
		if len(f) != 3 {
			return duxEditReq{}, false
		}
	default:
		return duxEditReq{}, false
	}
	return req, true
}

func jsonIsNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

// parseEditChanges strictly decodes the changes object of a real write. It
// checks the shape only; the adapter checks the byte lengths and the item type.
func parseEditChanges(raw json.RawMessage) (EditChanges, bool) {
	return parseChanges(raw, false)
}

// parseSummaryChanges decodes an edit-summary changes object. It accepts the
// {set:true} marker for a password or a TOTP secret in place of the value, so a
// summary never carries a secret. The other parts match a real write.
func parseSummaryChanges(raw json.RawMessage) (EditChanges, bool) {
	return parseChanges(raw, true)
}

func parseChanges(raw json.RawMessage, summary bool) (EditChanges, bool) {
	var ch EditChanges
	if len(raw) == 0 || jsonIsNull(raw) {
		return EditChanges{}, false
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return EditChanges{}, false
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(raw, &f) != nil || f == nil {
		return EditChanges{}, false
	}
	allowed := map[string]bool{"name": true, "username": true, "password": true, "uris": true, "notes": true, "folderId": true, "fields": true, "totp": true}
	for k := range f {
		if !allowed[k] {
			return EditChanges{}, false
		}
	}
	if r, has := f["name"]; has {
		if json.Unmarshal(r, &ch.Name) != nil {
			return EditChanges{}, false
		}
		ch.SetName = true
	}
	if r, has := f["username"]; has {
		if json.Unmarshal(r, &ch.Username) != nil {
			return EditChanges{}, false
		}
		ch.SetUsername = true
	}
	if r, has := f["notes"]; has {
		if json.Unmarshal(r, &ch.Notes) != nil {
			return EditChanges{}, false
		}
		ch.SetNotes = true
	}
	if r, has := f["password"]; has {
		var pw struct {
			Value  *string `json:"value"`
			Handle *string `json:"handle"`
			Set    *bool   `json:"set"`
		}
		if json.Unmarshal(r, &pw) != nil {
			return EditChanges{}, false
		}
		if pw.Set != nil && *pw.Set {
			if !summary || pw.Value != nil || pw.Handle != nil {
				return EditChanges{}, false
			}
			ch.Password = &EditPassword{Set: true}
		} else {
			if (pw.Value == nil) == (pw.Handle == nil) {
				return EditChanges{}, false
			}
			if pw.Handle != nil && !validDuxID(*pw.Handle) {
				return EditChanges{}, false
			}
			ch.Password = &EditPassword{Value: pw.Value, Handle: pw.Handle}
		}
	}
	if r, has := f["folderId"]; has {
		ch.SetFolder = true
		if !jsonIsNull(r) {
			var id string
			if json.Unmarshal(r, &id) != nil {
				return EditChanges{}, false
			}
			ch.FolderID = &id
		}
	}
	if r, has := f["uris"]; has {
		var uris []struct {
			URI   *string `json:"uri"`
			Match *int    `json:"match"`
			Index *int    `json:"index"`
			Keep  *int    `json:"keep"`
		}
		if json.Unmarshal(r, &uris) != nil {
			return EditChanges{}, false
		}
		ch.SetURIs = true
		ch.URIs = make([]EditURI, 0, len(uris))
		for _, u := range uris {
			if u.Match != nil && (*u.Match < 0 || *u.Match > 5) {
				return EditChanges{}, false
			}
			if u.Keep != nil {
				if u.URI != nil || u.Index != nil || u.Match != nil {
					return EditChanges{}, false
				}
				ch.URIs = append(ch.URIs, EditURI{Keep: u.Keep, Match: nil})
				continue
			}
			if u.URI == nil {
				return EditChanges{}, false
			}
			if u.Index != nil && *u.Index < 0 {
				return EditChanges{}, false
			}
			ch.URIs = append(ch.URIs, EditURI{URI: *u.URI, Match: u.Match, Index: u.Index})
		}
	}
	if r, has := f["fields"]; has {
		var entries []map[string]json.RawMessage
		if json.Unmarshal(r, &entries) != nil {
			return EditChanges{}, false
		}
		ch.SetFields = true
		ch.Fields = make([]EditField, 0, len(entries))
		for _, e := range entries {
			field, ok := parseEditField(e)
			if !ok {
				return EditChanges{}, false
			}
			ch.Fields = append(ch.Fields, field)
		}
	}
	if r, has := f["totp"]; has {
		var t map[string]json.RawMessage
		if json.Unmarshal(r, &t) != nil || t == nil {
			return EditChanges{}, false
		}
		var value, clear, set *json.RawMessage
		if v, ok := t["value"]; ok {
			value = &v
		}
		if c, ok := t["clear"]; ok {
			clear = &c
		}
		if s, ok := t["set"]; ok {
			set = &s
		}
		for k := range t {
			if k == "value" || k == "clear" {
				continue
			}
			if k == "set" && summary {
				continue
			}
			return EditChanges{}, false
		}
		count := 0
		if value != nil {
			count++
		}
		if clear != nil {
			count++
		}
		if set != nil {
			count++
		}
		if count != 1 {
			return EditChanges{}, false
		}
		switch {
		case value != nil:
			var s string
			if json.Unmarshal(*value, &s) != nil {
				return EditChanges{}, false
			}
			ch.TOTP = &EditTOTP{Value: &s}
		case clear != nil:
			var b bool
			if json.Unmarshal(*clear, &b) != nil || !b {
				return EditChanges{}, false
			}
			ch.TOTP = &EditTOTP{Clear: true}
		default:
			var b bool
			if json.Unmarshal(*set, &b) != nil || !b {
				return EditChanges{}, false
			}
			ch.TOTP = &EditTOTP{Set: true}
		}
	}
	return ch, true
}

func parseEditField(e map[string]json.RawMessage) (EditField, bool) {
	if raw, has := e["keep"]; has {
		for k := range e {
			if k != "keep" && k != "name" {
				return EditField{}, false
			}
		}
		var idx int
		if json.Unmarshal(raw, &idx) != nil || idx < 0 || idx > duxMaxFieldIndex {
			return EditField{}, false
		}
		field := EditField{Keep: &idx}
		if nameRaw, hasName := e["name"]; hasName {
			if json.Unmarshal(nameRaw, &field.Name) != nil {
				return EditField{}, false
			}
			field.HasName = true
		}
		return field, true
	}
	allowed := map[string]bool{"name": true, "type": true, "value": true}
	for k := range e {
		if !allowed[k] {
			return EditField{}, false
		}
	}
	if required(e, "name", "type", "value") != nil {
		return EditField{}, false
	}
	var field EditField
	if json.Unmarshal(e["name"], &field.Name) != nil || json.Unmarshal(e["type"], &field.Type) != nil || json.Unmarshal(e["value"], &field.Value) != nil {
		return EditField{}, false
	}
	if field.Type != "text" && field.Type != "hidden" && field.Type != "boolean" {
		return EditField{}, false
	}
	return field, true
}

// startEdit runs one edit request off the read loop. edit-cancel is immediate;
// the others take an in-flight slot so a flood cannot pin the broker.
func (d *DuxServer) startEdit(c *duxConn, req duxEditReq) {
	d.mu.Lock()
	ed := d.editor
	d.mu.Unlock()
	if ed == nil {
		d.writeEditErr(c, req.id, "unavailable")
		return
	}
	if req.kind == "edit-cancel" {
		ed.Cancel()
		return
	}
	if c.inflight.Add(1) > duxMaxPasswordIO {
		c.inflight.Add(-1)
		d.writeEditErr(c, req.id, "busy")
		return
	}
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		defer c.inflight.Add(-1)
		switch req.kind {
		case "edit-open":
			d.runEditOpen(c, ed, req)
		case "create-open":
			d.runCreateOpen(c, ed, req)
		case "generate":
			d.runGenerate(c, ed, req)
		case "generated-reveal":
			d.runGeneratedReveal(c, ed, req)
		case "edit-summary":
			d.runEditSummary(c, ed, req)
		case "edit-save":
			d.runEditSave(c, ed, req)
		case "item-create":
			d.runItemCreate(c, ed, req)
		case "item-delete":
			d.runItemDelete(c, ed, req)
		}
	}()
}

type editFormMsg struct {
	Version          string          `json:"version"`
	Type             string          `json:"type"`
	ID               string          `json:"id"`
	ItemID           string          `json:"itemId"`
	RevisionDate     string          `json:"revisionDate"`
	ItemType         string          `json:"itemType"`
	Name             string          `json:"name"`
	Username         *string         `json:"username"`
	URIs             []EditURI       `json:"uris"`
	Notes            *string         `json:"notes"`
	FolderID         *string         `json:"folderId"`
	Folders          []EditFolder    `json:"folders"`
	Fields           []EditFormField `json:"fields"`
	HasPassword      bool            `json:"hasPassword"`
	HasTotp          bool            `json:"hasTotp"`
	FolderListFailed bool            `json:"folderListFailed,omitempty"`
}

type generatedMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
	Handle  string `json:"handle"`
}

type generatedValueMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
	Value   string `json:"value"`
}

type editSummaryMsg struct {
	Version string   `json:"version"`
	Type    string   `json:"type"`
	ID      string   `json:"id"`
	Labels  []string `json:"labels"`
}

type editSavedMsg struct {
	Version string       `json:"version"`
	Type    string       `json:"type"`
	ID      string       `json:"id"`
	ItemID  string       `json:"itemId"`
	Item    ExplorerItem `json:"item"`
}

type itemCreatedMsg struct {
	Version string        `json:"version"`
	Type    string        `json:"type"`
	ID      string        `json:"id"`
	Item    *ExplorerItem `json:"item,omitempty"`
	Warning string        `json:"warning,omitempty"`
}

type itemDeletedMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
	ItemID  string `json:"itemId"`
	Warning string `json:"warning,omitempty"`
}

type editErrMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
	Code    string `json:"code"`
}

func (d *DuxServer) writeEditErr(c *duxConn, id, code string) {
	c.wmu.Lock()
	_ = c.write(editErrMsg{duxVersion, "edit-error", id, code})
	c.wmu.Unlock()
}

func (d *DuxServer) runEditOpen(c *duxConn, ed DuxEditor, req duxEditReq) {
	form, code := ed.EditOpen(c.ctx, req.itemID)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeEditErr(c, req.id, code)
		return
	}
	d.writeEditForm(c, req.id, form)
}

func (d *DuxServer) runCreateOpen(c *duxConn, ed DuxEditor, req duxEditReq) {
	form, code := ed.CreateOpen(c.ctx, req.itemType)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeEditErr(c, req.id, code)
		return
	}
	d.writeEditForm(c, req.id, form)
}

// writeEditForm sends the non-secret edit or create form to Dux.
func (d *DuxServer) writeEditForm(c *duxConn, id string, form DuxEditForm) {
	uris := form.URIs
	if uris == nil {
		uris = []EditURI{}
	}
	folders := form.Folders
	if folders == nil {
		folders = []EditFolder{}
	}
	fields := form.Fields
	if fields == nil {
		fields = []EditFormField{}
	}
	msg := editFormMsg{Version: duxVersion, Type: "edit-form", ID: id, ItemID: form.ItemID, RevisionDate: form.RevisionDate, ItemType: form.Type, Name: form.Name, Username: form.Username, URIs: uris, Notes: form.Notes, FolderID: form.FolderID, Folders: folders, Fields: fields, HasPassword: form.HasPassword, HasTotp: form.HasTotp, FolderListFailed: form.FolderListFailed}
	c.wmu.Lock()
	_ = c.write(msg)
	c.wmu.Unlock()
}

func (d *DuxServer) runGenerate(c *duxConn, ed DuxEditor, req duxEditReq) {
	if req.length < editMinGenerate || req.length > editMaxGenerate {
		d.writeEditErr(c, req.id, "invalid-request")
		return
	}
	handle, code := ed.Generate(c.ctx, req.length)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeEditErr(c, req.id, code)
		return
	}
	c.wmu.Lock()
	_ = c.write(generatedMsg{duxVersion, "generated", req.id, handle})
	c.wmu.Unlock()
}

func (d *DuxServer) runGeneratedReveal(c *duxConn, ed DuxEditor, req duxEditReq) {
	value, code := ed.GeneratedReveal(req.handle)
	defer clear(value)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeEditErr(c, req.id, code)
		return
	}
	line := make([]byte, 0, len(value)*6+160)
	line = append(line, `{"version":"`+duxVersion+`","type":"generated-value","id":"`+req.id+`","value":`...)
	line = appendJSONBytes(line, value)
	line = append(line, '}', '\n')
	c.wmu.Lock()
	_ = c.writeLine(line)
	c.wmu.Unlock()
	clear(line)
}

func (d *DuxServer) runEditSummary(c *duxConn, ed DuxEditor, req duxEditReq) {
	var labels []string
	var code string
	if req.itemType != "" {
		labels, code = ed.CreateSummary(req.itemType, req.changes)
	} else {
		labels, code = ed.EditSummary(req.itemID, req.changes)
	}
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeEditErr(c, req.id, code)
		return
	}
	if labels == nil {
		labels = []string{}
	}
	c.wmu.Lock()
	_ = c.write(editSummaryMsg{duxVersion, "edit-summary", req.id, labels})
	c.wmu.Unlock()
}

func (d *DuxServer) runEditSave(c *duxConn, ed DuxEditor, req duxEditReq) {
	item, code := ed.EditSave(c.ctx, req.itemID, req.revisionDate, req.changes)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeEditErr(c, req.id, code)
		return
	}
	c.wmu.Lock()
	_ = c.write(editSavedMsg{duxVersion, "edit-saved", req.id, item.ID, item})
	c.wmu.Unlock()
}

func (d *DuxServer) runItemCreate(c *duxConn, ed DuxEditor, req duxEditReq) {
	item, code := ed.ItemCreate(c.ctx, req.itemType, req.changes)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" && !isEditWarning(code) {
		d.writeEditErr(c, req.id, code)
		return
	}
	var itemPtr *ExplorerItem
	if item.ID != "" {
		it := item
		itemPtr = &it
	}
	c.wmu.Lock()
	_ = c.write(itemCreatedMsg{Version: duxVersion, Type: "item-created", ID: req.id, Item: itemPtr, Warning: code})
	c.wmu.Unlock()
}

func (d *DuxServer) runItemDelete(c *duxConn, ed DuxEditor, req duxEditReq) {
	code := ed.ItemDelete(c.ctx, req.itemID)
	if code != "" && !isEditWarning(code) {
		if c.ctx.Err() != nil {
			return
		}
		d.writeEditErr(c, req.id, code)
		return
	}
	if c.ctx.Err() != nil {
		return
	}
	c.wmu.Lock()
	_ = c.write(itemDeletedMsg{Version: duxVersion, Type: "item-deleted", ID: req.id, ItemID: req.itemID, Warning: code})
	c.wmu.Unlock()
}

// isEditWarning reports whether a create or delete code is a success that the
// user must be warned about (the write happened but the vault did not refresh,
// or the new item produced no row). These are not errors.
func isEditWarning(code string) bool {
	switch code {
	case "saved-with-warning", "created-no-row", "deleted-with-warning":
		return true
	}
	return false
}
