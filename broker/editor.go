package broker

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sync"
	"unicode/utf8"
)

// The broker side of vault editing. Dux sends the edit requests; this adapter
// holds the full item JSON for one edit session, asks for approval like a fill
// and writes with `rbw item edit`. It never logs a value.

type editBackend interface {
	ItemGet(context.Context, string) ([]byte, error)
	ItemEdit(context.Context, string, []byte) ([]byte, error)
	FolderList(context.Context) ([]byte, error)
	Generate(context.Context, int) ([]byte, error)
}

type indexRefresher interface {
	RefreshIndex()
}

// editSession is the broker memory of one edit. raw is the full item JSON with
// its secrets and exists for the session only.
type editSession struct {
	itemID       string
	name         string
	typ          string // login or note
	revisionDate string
	raw          []byte
	origURIs     []EditURI
	folders      map[string]string // folder id to name
	handles      map[string][]byte // generated passwords, cleared on drop
	order        []string
}

type editAdapter struct {
	b    *Broker
	mu   sync.Mutex
	sess *editSession
}

// AttachEditor lets the Dux socket serve vault editing from b.
func (b *Broker) AttachEditor(d *DuxServer) {
	a := &editAdapter{b: b}
	b.editor = a
	d.SetEditor(a)
}

// dropSessLocked clears the session buffers. The caller holds a.mu.
func (a *editAdapter) dropSessLocked() {
	s := a.sess
	if s == nil {
		return
	}
	clear(s.raw)
	for _, h := range s.order {
		clear(s.handles[h])
	}
	s.raw, s.handles, s.order = nil, nil, nil
	a.sess = nil
}

// Close drops the session on lock, sleep, disconnect, a new open or cancel.
func (a *editAdapter) Close() {
	a.mu.Lock()
	a.dropSessLocked()
	a.mu.Unlock()
}

// Cancel drops the session and generated handles.
func (a *editAdapter) Cancel() { a.Close() }

// editErrCode maps a read failure to a wire code.
func (a *editAdapter) editErrCode(ctx context.Context, err error) string {
	switch {
	case errors.Is(err, errRepromptRequired):
		return "reprompt-required"
	case errors.Is(err, errItemNotFound):
		return "item-not-found"
	case errors.Is(err, errVaultLocked):
		return "vault-locked"
	}
	if !a.b.backend.Ready(ctx) {
		return "vault-locked"
	}
	return "unavailable"
}

// editItemDoc decodes only the non-secret fields that the form needs. The raw
// document is kept separately in full.
type editItemDoc struct {
	ID           string            `json:"id"`
	Type         int               `json:"type"`
	Name         *string           `json:"name"`
	FolderID     *string           `json:"folderId"`
	RevisionDate *string           `json:"revisionDate"`
	Notes        *string           `json:"notes"`
	Reprompt     int               `json:"reprompt"`
	Edit         *bool             `json:"edit"`
	Fields       []editItemField   `json:"fields"`
	Login        *editItemLogin    `json:"login"`
}

type editItemField struct {
	Name  *string `json:"name"`
	Value *string `json:"value"`
	Type  *int    `json:"type"`
}

type editItemLogin struct {
	Username *string `json:"username"`
	Password *string `json:"password"`
	TOTP     *string `json:"totp"`
	HasTotp  *bool   `json:"hasTotp"`
	URIs     []struct {
		URI   *string `json:"uri"`
		Match *int    `json:"match"`
	} `json:"uris"`
}

func fieldTypeName(t int) (string, bool) {
	switch t {
	case 0:
		return "text", true
	case 1:
		return "hidden", true
	case 2:
		return "boolean", true
	}
	return "", false
}

// buildForm turns the full item JSON into the non-secret form. It returns a
// wire code on refusal.
func buildForm(raw []byte) (DuxEditForm, []EditURI, string) {
	var doc editItemDoc
	if json.Unmarshal(raw, &doc) != nil {
		return DuxEditForm{}, nil, "unavailable"
	}
	if doc.Reprompt != 0 {
		return DuxEditForm{}, nil, "reprompt-required"
	}
	var typ string
	switch doc.Type {
	case 1:
		typ = "login"
	case 2:
		typ = "note"
	default:
		return DuxEditForm{}, nil, "not-editable"
	}
	form := DuxEditForm{ItemID: doc.ID, Type: typ, HasPassword: false}
	if doc.RevisionDate != nil {
		form.RevisionDate = *doc.RevisionDate
	}
	if doc.Name != nil {
		form.Name = *doc.Name
	}
	form.FolderID = doc.FolderID
	form.Notes = doc.Notes
	if typ == "login" && doc.Login != nil {
		form.Username = doc.Login.Username
		if doc.Login.Password != nil && *doc.Login.Password != "" {
			form.HasPassword = true
		}
		for _, u := range doc.Login.URIs {
			if u.URI == nil || len(*u.URI) > editMaxURI || !validEditText(*u.URI, editMaxURI, false) {
				continue
			}
			if u.Match != nil && (*u.Match < 0 || *u.Match > 5) {
				continue
			}
			form.URIs = append(form.URIs, EditURI{URI: *u.URI, Match: u.Match})
		}
	}
	for i, f := range doc.Fields {
		t := 0
		if f.Type != nil {
			t = *f.Type
		}
		name, ok := fieldTypeName(t)
		if !ok {
			continue // linked or unknown fields stay read-only and are not shown
		}
		ff := EditFormField{Index: i, Name: f.Name, Type: name}
		if t == 1 {
			ff.HasValue = f.Value != nil && *f.Value != ""
		} else if f.Value != nil {
			v := *f.Value
			ff.Value = &v
		} else {
			empty := ""
			ff.Value = &empty
		}
		form.Fields = append(form.Fields, ff)
	}
	return form, form.URIs, ""
}

type folderWire struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// readFolders returns the folder list from `rbw folder list`, or an empty list
// when it fails. Folders hold no secret.
func (a *editAdapter) readFolders(ctx context.Context, r editBackend) ([]EditFolder, map[string]string) {
	data, err := r.FolderList(ctx)
	if err != nil {
		return nil, nil
	}
	defer clear(data)
	var wire []folderWire
	if json.Unmarshal(data, &wire) != nil {
		return nil, nil
	}
	folders := make([]EditFolder, 0, len(wire))
	byID := make(map[string]string, len(wire))
	for _, f := range wire {
		if !rbwID.MatchString(f.ID) || !validEditText(f.Name, editMaxName, false) {
			continue
		}
		folders = append(folders, EditFolder{ID: f.ID, Name: f.Name})
		byID[f.ID] = f.Name
	}
	return folders, byID
}

func (a *editAdapter) EditOpen(ctx context.Context, itemID string) (DuxEditForm, string) {
	if !a.b.backend.Ready(ctx) {
		return DuxEditForm{}, "vault-locked"
	}
	r, ok := a.b.backend.(editBackend)
	if !ok {
		return DuxEditForm{}, "unavailable"
	}
	raw, err := r.ItemGet(ctx, itemID)
	if err != nil {
		return DuxEditForm{}, a.editErrCode(ctx, err)
	}
	form, origURIs, code := buildForm(raw)
	if code != "" {
		clear(raw)
		return DuxEditForm{}, code
	}
	if form.ItemID == "" {
		form.ItemID = itemID
	}
	if form.ItemID != itemID {
		clear(raw)
		return DuxEditForm{}, "unavailable"
	}
	folders, byID := a.readFolders(ctx, r)
	form.Folders = folders
	a.mu.Lock()
	a.dropSessLocked()
	a.sess = &editSession{itemID: itemID, name: form.Name, typ: form.Type, revisionDate: form.RevisionDate, raw: raw, origURIs: origURIs, folders: byID, handles: map[string][]byte{}}
	a.mu.Unlock()
	return form, ""
}

func (a *editAdapter) Generate(ctx context.Context, length int) (string, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil {
		return "", "invalid-request"
	}
	r, ok := a.b.backend.(editBackend)
	if !ok {
		return "", "unavailable"
	}
	value, err := r.Generate(ctx, length)
	if err != nil {
		clear(value)
		return "", a.editErrCode(ctx, err)
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		clear(value)
		return "", "unavailable"
	}
	handle := hex.EncodeToString(raw[:])
	a.mu.Lock()
	if a.sess != sess {
		a.mu.Unlock()
		clear(value)
		return "", "cancelled"
	}
	if sess.handles == nil {
		sess.handles = map[string][]byte{}
	}
	sess.handles[handle] = value
	sess.order = append(sess.order, handle)
	a.mu.Unlock()
	return handle, ""
}

func (a *editAdapter) GeneratedReveal(handle string) ([]byte, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil {
		return nil, "invalid-request"
	}
	a.mu.Lock()
	v, ok := sess.handles[handle]
	var out []byte
	if ok {
		out = append([]byte(nil), v...)
	}
	a.mu.Unlock()
	if !ok {
		return nil, "generated-not-found"
	}
	return out, ""
}

// validEditText checks the byte bound and rejects control characters except a
// newline where allowed.
func validEditText(s string, max int, allowNewline bool) bool {
	if len(s) > max || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r == '\n' && allowNewline {
			continue
		}
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// validateChanges checks the byte lengths and that the parts fit the item type.
func validateChanges(ch EditChanges, typ string) string {
	if typ != "login" && (ch.SetUsername || ch.Password != nil || ch.SetURIs) {
		return "invalid-request"
	}
	if ch.SetName && (len(ch.Name) == 0 || !validEditText(ch.Name, editMaxName, false)) {
		return "invalid-request"
	}
	if ch.SetUsername && !validEditText(ch.Username, editMaxUsername, false) {
		return "invalid-request"
	}
	if ch.SetNotes && !validEditText(ch.Notes, editMaxNotes, true) {
		return "invalid-request"
	}
	if ch.Password != nil && ch.Password.Value != nil && !validEditText(*ch.Password.Value, editMaxPassword, false) {
		return "invalid-request"
	}
	if ch.SetFolder && ch.FolderID != nil && !validEditText(*ch.FolderID, editMaxName, false) {
		return "invalid-request"
	}
	if ch.SetURIs {
		if len(ch.URIs) > editMaxURIs {
			return "invalid-request"
		}
		for _, u := range ch.URIs {
			if !validEditText(u.URI, editMaxURI, false) || (u.Match != nil && (*u.Match < 0 || *u.Match > 5)) {
				return "invalid-request"
			}
		}
	}
	if ch.SetFields {
		if len(ch.Fields) > editMaxFields {
			return "invalid-request"
		}
		for _, f := range ch.Fields {
			if f.Keep != nil {
				continue
			}
			if !validEditText(f.Name, editMaxFieldName, false) || !validEditText(f.Value, editMaxFieldValue, false) {
				return "invalid-request"
			}
		}
	}
	return ""
}

// uriChangeLabels names the URIs that differ from the saved list.
func uriChangeLabels(orig, next []EditURI) []string {
	labels := []string{}
	n := len(orig)
	if len(next) > n {
		n = len(next)
	}
	for i := 0; i < n; i++ {
		label := "URI " + itoaSmall(i+1)
		if i >= len(orig) || i >= len(next) {
			labels = append(labels, label)
			continue
		}
		if orig[i].URI != next[i].URI {
			labels = append(labels, label)
		} else if !sameMatch(orig[i].Match, next[i].Match) {
			labels = append(labels, label+" match type")
		}
	}
	return labels
}

func sameMatch(a, b *int) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func itoaSmall(n int) string {
	if n < 10 {
		return string(rune('0' + n))
	}
	return string(rune('0'+n/10)) + string(rune('0'+n%10))
}

// changeLabels builds the approval prompt change list.
func changeLabels(sess *editSession, ch EditChanges) []string {
	labels := []string{}
	if ch.SetName {
		labels = append(labels, "name")
	}
	if ch.SetUsername {
		labels = append(labels, "username")
	}
	if ch.Password != nil {
		labels = append(labels, "password")
	}
	if ch.SetURIs {
		labels = append(labels, uriChangeLabels(sess.origURIs, ch.URIs)...)
	}
	if ch.SetFolder {
		labels = append(labels, "folder")
	}
	if ch.SetNotes {
		labels = append(labels, "notes")
	}
	if ch.SetFields {
		labels = append(labels, "custom fields")
	}
	if len(labels) == 0 {
		labels = append(labels, "nothing")
	}
	if len(labels) > 64 {
		labels = labels[:64]
	}
	return labels
}

// editPromptFor builds the Dux edit approval prompt. The PIN rule is the same
// as a fill: when the shield is amber the prompt asks for the PIN.
func (b *Broker) editPromptFor(name string, changes []string) DuxPrompt {
	b.mu.Lock()
	required := !b.pinAuthorized
	b.mu.Unlock()
	return DuxPrompt{Item: name, PINRequired: required, Kind: "edit", Changes: changes}
}

func (a *editAdapter) EditSave(ctx context.Context, itemID, revisionDate string, changes EditChanges) (ExplorerItem, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil || sess.itemID != itemID {
		return ExplorerItem{}, "invalid-request"
	}
	if revisionDate != sess.revisionDate {
		return ExplorerItem{}, "conflict"
	}
	if code := validateChanges(changes, sess.typ); code != "" {
		return ExplorerItem{}, code
	}
	var pw []byte
	if changes.Password != nil {
		if changes.Password.Handle != nil {
			a.mu.Lock()
			v, ok := sess.handles[*changes.Password.Handle]
			if ok {
				pw = append([]byte(nil), v...)
			}
			a.mu.Unlock()
			if !ok {
				return ExplorerItem{}, "generated-not-found"
			}
		} else {
			pw = []byte(*changes.Password.Value)
		}
	}
	defer clear(pw)

	if !a.b.dux.Connected() {
		return ExplorerItem{}, "dux-unavailable"
	}
	prompt := a.b.editPromptFor(sess.name, changeLabels(sess, changes))
	if code := a.b.duxApprove(ctx, prompt); code != "" {
		return ExplorerItem{}, editApprovalCode(code)
	}
	if ctx.Err() != nil {
		return ExplorerItem{}, "cancelled"
	}
	a.mu.Lock()
	current := a.sess == sess
	a.mu.Unlock()
	if !current {
		return ExplorerItem{}, "cancelled"
	}
	r, ok := a.b.backend.(editBackend)
	if !ok {
		return ExplorerItem{}, "unavailable"
	}
	fresh, err := r.ItemGet(ctx, itemID)
	if err != nil {
		return ExplorerItem{}, a.editErrCode(ctx, err)
	}
	freshRev, ok := itemRevision(fresh)
	if !ok || freshRev != revisionDate {
		clear(fresh)
		return ExplorerItem{}, "conflict"
	}
	applied, code := applyChanges(fresh, changes, pw, sess.typ)
	clear(fresh)
	if code != "" {
		return ExplorerItem{}, code
	}
	out, err := r.ItemEdit(ctx, itemID, applied)
	clear(out)
	if err != nil {
		code := a.editWriteCode(ctx, err)
		if code == "conflict-reload" {
			if sb, ok := a.b.backend.(syncBackend); ok {
				_ = sb.Sync(ctx)
			}
		}
		if code == "saved-with-warning" {
			clear(applied)
			a.mu.Lock()
			if a.sess == sess {
				a.dropSessLocked()
			}
			a.mu.Unlock()
			if ri, ok := a.b.backend.(indexRefresher); ok {
				ri.RefreshIndex()
			}
			return ExplorerItem{}, code
		}
		clear(applied)
		return ExplorerItem{}, code
	}
	row, ok := a.buildRow(applied, sess)
	clear(applied)
	a.mu.Lock()
	if a.sess == sess {
		a.dropSessLocked()
	}
	a.mu.Unlock()
	if ri, ok := a.b.backend.(indexRefresher); ok {
		ri.RefreshIndex()
	}
	if !ok {
		return ExplorerItem{ID: itemID}, ""
	}
	return row, ""
}

func editApprovalCode(code string) string {
	switch code {
	case "dux-busy":
		return "busy"
	}
	return code
}

// editWriteCode maps a failed `rbw item edit` to a wire code. local_state is a
// success that needs a sync and must never be retried.
func (a *editAdapter) editWriteCode(ctx context.Context, err error) string {
	switch {
	case errors.Is(err, errRepromptRequired):
		return "reprompt-required"
	case errors.Is(err, errItemNotFound):
		return "item-not-found"
	case errors.Is(err, errVaultLocked):
		return "vault-locked"
	}
	switch rbwCode(err) {
	case "conflict":
		return "conflict"
	case "missing_revision":
		return "conflict-reload"
	case "local_state":
		return "saved-with-warning"
	case "forbidden":
		return "forbidden"
	case "invalid_input", "unsupported":
		return "invalid-request"
	}
	return a.editErrCode(ctx, err)
}

func itemRevision(raw []byte) (string, bool) {
	var top struct {
		RevisionDate *string `json:"revisionDate"`
	}
	if json.Unmarshal(raw, &top) != nil || top.RevisionDate == nil {
		return "", false
	}
	return *top.RevisionDate, true
}

// applyChanges edits only the changed keys of the fresh item JSON and keeps
// every other key, including unknown ones.
func applyChanges(fresh []byte, ch EditChanges, pw []byte, typ string) ([]byte, string) {
	var top map[string]json.RawMessage
	if json.Unmarshal(fresh, &top) != nil || top == nil {
		return nil, "unavailable"
	}
	set := func(key string, v any) {
		raw, _ := json.Marshal(v)
		top[key] = raw
	}
	if ch.SetName {
		set("name", ch.Name)
	}
	if ch.SetNotes {
		set("notes", ch.Notes)
	}
	if ch.SetFolder {
		if ch.FolderID == nil {
			top["folderId"] = json.RawMessage("null")
		} else {
			set("folderId", *ch.FolderID)
		}
	}
	if typ == "login" && (ch.SetUsername || ch.Password != nil || ch.SetURIs) {
		login := map[string]json.RawMessage{}
		if raw, has := top["login"]; has && !jsonIsNull(raw) {
			if json.Unmarshal(raw, &login) != nil || login == nil {
				return nil, "unavailable"
			}
		}
		if ch.SetUsername {
			raw, _ := json.Marshal(ch.Username)
			login["username"] = raw
		}
		if ch.Password != nil {
			if len(pw) == 0 {
				login["password"] = json.RawMessage("null")
			} else {
				raw, _ := json.Marshal(string(pw))
				login["password"] = raw
			}
		}
		if ch.SetURIs {
			uris := make([]map[string]json.RawMessage, 0, len(ch.URIs))
			for _, u := range ch.URIs {
				m := map[string]json.RawMessage{}
				raw, _ := json.Marshal(u.URI)
				m["uri"] = raw
				if u.Match != nil {
					mraw, _ := json.Marshal(*u.Match)
					m["match"] = mraw
				} else {
					m["match"] = json.RawMessage("null")
				}
				uris = append(uris, m)
			}
			loginRaw, _ := json.Marshal(uris)
			login["uris"] = loginRaw
		}
		loginOut, _ := json.Marshal(login)
		top["login"] = loginOut
	}
	if ch.SetFields {
		var orig []json.RawMessage
		if raw, has := top["fields"]; has && !jsonIsNull(raw) {
			if json.Unmarshal(raw, &orig) != nil {
				return nil, "unavailable"
			}
		}
		fields, code := applyFields(orig, ch.Fields)
		if code != "" {
			return nil, code
		}
		raw, _ := json.Marshal(fields)
		top["fields"] = raw
	}
	out, err := json.Marshal(top)
	if err != nil {
		return nil, "unavailable"
	}
	return out, ""
}

type fieldType struct {
	Type *int `json:"type"`
}

func editableField(raw json.RawMessage) bool {
	var ft fieldType
	if json.Unmarshal(raw, &ft) != nil || ft.Type == nil {
		return false
	}
	_, ok := fieldTypeName(*ft.Type)
	return ok
}

func applyFields(orig []json.RawMessage, changes []EditField) ([]json.RawMessage, string) {
	used := make([]bool, len(orig))
	out := make([]json.RawMessage, 0, len(changes))
	for _, f := range changes {
		if f.Keep != nil {
			i := *f.Keep
			if i < 0 || i >= len(orig) || used[i] {
				return nil, "invalid-request"
			}
			used[i] = true
			out = append(out, orig[i])
			continue
		}
		typ := 0
		switch f.Type {
		case "text":
			typ = 0
		case "hidden":
			typ = 1
		case "boolean":
			typ = 2
		}
		field := map[string]json.RawMessage{}
		name, _ := json.Marshal(f.Name)
		value, _ := json.Marshal(f.Value)
		typeRaw, _ := json.Marshal(typ)
		field["name"] = name
		field["value"] = value
		field["type"] = typeRaw
		field["linkedId"] = json.RawMessage("null")
		raw, _ := json.Marshal(field)
		out = append(out, raw)
	}
	for i, raw := range orig {
		if used[i] {
			continue
		}
		if editableField(raw) {
			continue // an editable field that the new list dropped is removed
		}
		out = append(out, raw) // linked or unknown fields are kept
	}
	if len(out) > editMaxFields {
		return nil, "invalid-request"
	}
	return out, ""
}

// buildRow builds the explorer list row from the applied item JSON. It reads
// only non-secret fields and never keeps a value.
func (a *editAdapter) buildRow(applied []byte, sess *editSession) (ExplorerItem, bool) {
	var doc struct {
		ID       string  `json:"id"`
		Type     int     `json:"type"`
		Name     *string `json:"name"`
		FolderID *string `json:"folderId"`
		Login    *struct {
			Username *string `json:"username"`
			Password *string `json:"password"`
			HasTotp  *bool   `json:"hasTotp"`
			TOTP     *string `json:"totp"`
			URIs     []struct {
				URI *string `json:"uri"`
			} `json:"uris"`
		} `json:"login"`
	}
	if json.Unmarshal(applied, &doc) != nil || doc.Name == nil {
		return ExplorerItem{}, false
	}
	row := ExplorerItem{ID: doc.ID, Name: *doc.Name, URIs: []string{}}
	if doc.ID == "" {
		row.ID = sess.itemID
	}
	if doc.Type == 2 {
		row.Type = "note"
	} else {
		row.Type = "login"
	}
	if doc.FolderID != nil && sess.folders != nil {
		if name, ok := sess.folders[*doc.FolderID]; ok {
			n := name
			row.Folder = &n
		}
	}
	if doc.Login != nil {
		row.User = doc.Login.Username
		row.HasPassword = doc.Login.Password != nil && *doc.Login.Password != ""
		row.HasTotp = doc.Login.HasTotp != nil && *doc.Login.HasTotp
		if !row.HasTotp && doc.Login.TOTP != nil && *doc.Login.TOTP != "" {
			row.HasTotp = true
		}
		for _, u := range doc.Login.URIs {
			if u.URI != nil && len(row.URIs) < explorerMaxURIs {
				row.URIs = append(row.URIs, *u.URI)
			}
		}
	}
	return row, true
}
