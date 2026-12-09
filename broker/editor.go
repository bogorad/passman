package broker

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

// The broker side of vault editing. Dux sends the edit requests; this adapter
// holds the full item JSON for one edit session, asks for approval like a fill
// and writes with `rbw item edit`. It never logs a value.

type editBackend interface {
	ItemGet(context.Context, string) ([]byte, error)
	ItemEdit(context.Context, string, []byte) ([]byte, error)
	ItemCreate(context.Context, []byte) ([]byte, error)
	ItemDelete(context.Context, string) ([]byte, error)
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
	creating     bool   // the session is a new item, not an edit
	revisionDate string
	raw          []byte
	origURIs     []EditURI
	folders      map[string]string // folder id to name
	foldersOK    bool              // false when `rbw folder list` failed
	handles      map[string][]byte // generated passwords, cleared on drop
	order        []string
	// Non-secret originals for no-op detection.
	origName     string
	origUsername *string
	origNotes    *string
	origFolderID *string
	origFields   []EditFormField
	origHasTotp  bool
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
	ID           string          `json:"id"`
	Type         int             `json:"type"`
	Name         *string         `json:"name"`
	FolderID     *string         `json:"folderId"`
	RevisionDate *string         `json:"revisionDate"`
	Notes        *string         `json:"notes"`
	Reprompt     int             `json:"reprompt"`
	Edit         *bool           `json:"edit"`
	Fields       []editItemField `json:"fields"`
	Login        *editItemLogin  `json:"login"`
}

type editItemField struct {
	Name  *string         `json:"name"`
	Value json.RawMessage `json:"value"`
	Type  *int            `json:"type"`
}

type editItemLogin struct {
	Username *string         `json:"username"`
	Password json.RawMessage `json:"password"`
	TOTP     json.RawMessage `json:"totp"`
	HasTotp  *bool           `json:"hasTotp"`
	URIs     []editItemURI   `json:"uris"`
}

type editItemURI struct {
	URI   *string `json:"uri"`
	Match *int    `json:"match"`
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

// rawEmpty reports a nil, JSON null or empty JSON string value. It never turns
// a secret into a Go string.
func rawEmpty(raw json.RawMessage) bool {
	if len(raw) == 0 || jsonIsNull(raw) {
		return true
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s == ""
	}
	return false
}

// rawString decodes a non-secret string value; null becomes "".
func rawString(raw json.RawMessage) string {
	if len(raw) == 0 || jsonIsNull(raw) {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	return ""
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
	if doc.Edit != nil && !*doc.Edit {
		return DuxEditForm{}, nil, "not-editable"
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
		form.HasPassword = !rawEmpty(doc.Login.Password)
		form.HasTotp = (doc.Login.HasTotp != nil && *doc.Login.HasTotp) || !rawEmpty(doc.Login.TOTP)
		for i := range doc.Login.URIs {
			u := doc.Login.URIs[i]
			idx := i
			e := EditURI{Index: &idx}
			if u.URI != nil && len(*u.URI) <= editMaxURI && validEditText(*u.URI, editMaxURI, false) &&
				(u.Match == nil || (*u.Match >= 0 && *u.Match <= 5)) {
				e.URI = *u.URI
				e.Match = u.Match
			} else {
				// Cannot be shown safely: keep it read-only and unchanged.
				e.ReadOnly = true
			}
			form.URIs = append(form.URIs, e)
		}
	}
	for i := range doc.Fields {
		f := doc.Fields[i]
		ff := EditFormField{Index: i, Name: f.Name}
		switch {
		case f.Type == nil:
			// A null type shows as text and keeps its stored value unless edited.
			ff.Type = "text"
			ff.FixedType = true
			v := rawString(f.Value)
			ff.Value = &v
		case *f.Type == 0:
			ff.Type = "text"
			v := rawString(f.Value)
			ff.Value = &v
		case *f.Type == 1:
			ff.Type = "hidden"
			ff.HasValue = !rawEmpty(f.Value)
		case *f.Type == 2:
			ff.Type = "boolean"
			v := rawString(f.Value)
			ff.Value = &v
		default:
			// Linked or unknown fields are kept in place and never edited.
			ff.Type = "text"
			ff.ReadOnly = true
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
	// An item without a revisionDate (an older server) gets one sync and one
	// re-read; if it still has none, refuse so the caller reloads.
	if form.RevisionDate == "" {
		clear(raw)
		if sb, ok := a.b.backend.(syncBackend); ok {
			_ = sb.Sync(ctx)
		}
		raw, err = r.ItemGet(ctx, itemID)
		if err != nil {
			return DuxEditForm{}, a.editErrCode(ctx, err)
		}
		form, origURIs, code = buildForm(raw)
		if code != "" {
			clear(raw)
			return DuxEditForm{}, code
		}
		if form.RevisionDate == "" {
			clear(raw)
			return DuxEditForm{}, "conflict-reload"
		}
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
	form.FolderListFailed = folders == nil && byID == nil
	a.mu.Lock()
	a.dropSessLocked()
	a.sess = &editSession{
		itemID: itemID, name: form.Name, typ: form.Type, revisionDate: form.RevisionDate,
		raw: raw, origURIs: origURIs, folders: byID, foldersOK: byID != nil,
		handles:  map[string][]byte{},
		origName: form.Name, origUsername: copyStringPtr(form.Username),
		origNotes: copyStringPtr(form.Notes), origFolderID: copyStringPtr(form.FolderID),
		origFields: append([]EditFormField(nil), form.Fields...), origHasTotp: form.HasTotp,
	}
	a.mu.Unlock()
	return form, ""
}

func copyStringPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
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
// tab in any text and a newline or carriage return in notes.
func validEditText(s string, max int, allowNewline bool) bool {
	if len(s) > max || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r == '\t' {
			continue
		}
		if allowNewline && (r == '\n' || r == '\r') {
			continue
		}
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// validURI follows Bitwarden: http, https or androidapp schemes, or a
// scheme-less host. A space or a foreign scheme is refused.
func validURI(u string) bool {
	if u == "" || len(u) > editMaxURI || !validEditText(u, editMaxURI, false) {
		return false
	}
	if i := strings.Index(u, "://"); i >= 0 {
		switch strings.ToLower(u[:i]) {
		case "http", "https", "androidapp":
			return true
		}
		return false
	}
	return !strings.ContainsAny(u, " \t")
}

// validateChanges checks the byte lengths and that the parts fit the item type.
func validateChanges(ch EditChanges, typ string) string {
	if typ != "login" && (ch.SetUsername || ch.Password != nil || ch.SetURIs || ch.TOTP != nil) {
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
			if u.Keep != nil {
				continue
			}
			if !validURI(u.URI) || (u.Match != nil && (*u.Match < 0 || *u.Match > 5)) {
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
				if f.HasName && !validEditText(f.Name, editMaxFieldName, false) {
					return "invalid-request"
				}
				continue
			}
			if !validEditText(f.Name, editMaxFieldName, false) || !validEditText(f.Value, editMaxFieldValue, false) {
				return "invalid-request"
			}
		}
	}
	if ch.TOTP != nil {
		if ch.TOTP.Set {
			if ch.TOTP.Value != nil || ch.TOTP.Clear {
				return "invalid-request"
			}
		} else if ch.TOTP.Clear {
			if ch.TOTP.Value != nil {
				return "invalid-request"
			}
		} else if ch.TOTP.Value == nil {
			return "invalid-request"
		} else if _, ok := cleanTOTPSecret(*ch.TOTP.Value); !ok {
			return "invalid-request"
		}
	}
	return ""
}

// cleanTOTPSecret returns the value to store in login.totp and whether it is
// valid. Only a bare base32 secret is normalized (whitespace removed, upper-
// cased, padding trimmed). An otpauth://totp/... URI or a steam:// secret is
// validated and kept byte-for-byte, so its digits, period and algorithm
// survive. Anything else, or a bad base32 core outside 16..128, is refused.
func cleanTOTPSecret(in string) (string, bool) {
	s := strings.TrimSpace(in)
	if len(s) == 0 {
		return "", false
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "otpauth://totp/") {
		if !validOtpAuthTOTP(s) {
			return "", false
		}
		return in, true
	}
	if strings.HasPrefix(lower, "steam://") {
		if !validBase32Secret(s[len("steam://"):]) {
			return "", false
		}
		return in, true
	}
	return normalizeBase32Secret(s)
}

// validOtpAuthTOTP checks an otpauth://totp/ URI: a base32 secret and, when
// present, a 6- or 8-digit code, a positive period and a SHA1/256/512 hash.
func validOtpAuthTOTP(s string) bool {
	u, err := url.Parse(s)
	if err != nil || !strings.EqualFold(u.Scheme, "otpauth") || !strings.EqualFold(u.Host, "totp") {
		return false
	}
	q := u.Query()
	if !validBase32Secret(q.Get("secret")) {
		return false
	}
	if v := q.Get("digits"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || (n != 6 && n != 8) {
			return false
		}
	}
	if v := q.Get("period"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 86400 {
			return false
		}
	}
	if v := q.Get("algorithm"); v != "" {
		switch strings.ToUpper(v) {
		case "SHA1", "SHA256", "SHA512":
		default:
			return false
		}
	}
	return true
}

// validBase32Secret reports whether s is a base32 secret of 16..128 chars.
func validBase32Secret(s string) bool {
	_, ok := normalizeBase32Secret(s)
	return ok
}

// normalizeBase32Secret removes whitespace, uppercases, trims padding and
// checks the base32 alphabet and the 16..128 core length.
func normalizeBase32Secret(s string) (string, bool) {
	s = strings.ToUpper(strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', '\r', '\n':
			return -1
		}
		return r
	}, s))
	core := strings.TrimRight(s, "=")
	if len(core) < 16 || len(core) > 128 {
		return "", false
	}
	for _, r := range core {
		if !((r >= 'A' && r <= 'Z') || (r >= '2' && r <= '7')) {
			return "", false
		}
	}
	return core, true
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
func ptrEq(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func ptrVal(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// normNotes collapses CRLF and lone CR to LF so a line-end change is no change.
func normNotes(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.ReplaceAll(s, "\r", "\n")
}

// effectiveURI resolves a keep entry to the stored uri and match.
func effectiveURI(sess *editSession, u EditURI) (string, *int) {
	if u.Keep != nil {
		i := *u.Keep
		if i >= 0 && i < len(sess.origURIs) {
			return sess.origURIs[i].URI, sess.origURIs[i].Match
		}
	}
	return u.URI, u.Match
}

func sameURIList(sess *editSession, next []EditURI) bool {
	if len(next) != len(sess.origURIs) {
		return false
	}
	for i := range next {
		uri, m := effectiveURI(sess, next[i])
		if uri != sess.origURIs[i].URI || !sameMatch(m, sess.origURIs[i].Match) {
			return false
		}
	}
	return true
}

// fieldsNoop is true when every entry keeps the same original field, in order,
// without a rename.
func fieldsNoop(sess *editSession, changes []EditField) bool {
	if len(changes) != len(sess.origFields) {
		return false
	}
	for i, f := range changes {
		if f.Keep == nil || *f.Keep != i || i >= len(sess.origFields) {
			return false
		}
		if f.HasName {
			orig := sess.origFields[i].Name
			if orig == nil || *orig != f.Name {
				return false
			}
		}
	}
	return true
}

// prepareChanges drops empty new URIs, checks the folder against the session
// list, and strips the parts that are no real change. It returns "nothing-changed"
// when no part remains.
func prepareChanges(sess *editSession, ch EditChanges) (EditChanges, string) {
	if ch.SetFolder {
		if ch.FolderID != nil {
			if !sess.foldersOK {
				return ch, "invalid-request"
			}
			if _, ok := sess.folders[*ch.FolderID]; !ok {
				return ch, "invalid-request"
			}
		}
		if ptrEq(ch.FolderID, sess.origFolderID) {
			ch.SetFolder = false
		}
	}
	if ch.SetURIs {
		clean := make([]EditURI, 0, len(ch.URIs))
		for _, u := range ch.URIs {
			if u.Keep == nil && u.URI == "" {
				continue // drop an empty URI
			}
			if u.Keep != nil && (*u.Keep < 0 || *u.Keep >= len(sess.origURIs)) {
				return ch, "invalid-request"
			}
			if u.Index != nil && (*u.Index < 0 || *u.Index >= len(sess.origURIs)) {
				return ch, "invalid-request"
			}
			clean = append(clean, u)
		}
		ch.URIs = clean
		if sameURIList(sess, ch.URIs) {
			ch.SetURIs = false
		}
	}
	if ch.SetName && ch.Name == sess.origName {
		ch.SetName = false
	}
	if ch.SetUsername && ptrEq(&ch.Username, sess.origUsername) {
		ch.SetUsername = false
	}
	if ch.SetNotes && normNotes(ch.Notes) == normNotes(ptrVal(sess.origNotes)) {
		ch.SetNotes = false
	}
	if ch.SetFields && fieldsNoop(sess, ch.Fields) {
		ch.SetFields = false
	}
	if ch.TOTP != nil && ch.TOTP.Clear && !sess.origHasTotp {
		ch.TOTP = nil
	}
	if !ch.SetName && !ch.SetUsername && ch.Password == nil && !ch.SetURIs && !ch.SetFolder && !ch.SetNotes && !ch.SetFields && ch.TOTP == nil {
		return ch, "nothing-changed"
	}
	return ch, ""
}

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
	if ch.TOTP != nil {
		labels = append(labels, "TOTP secret")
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

// EditSummary returns the approval labels for a pending save without writing.
func (a *editAdapter) EditSummary(itemID string, changes EditChanges) ([]string, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil || sess.itemID != itemID {
		return nil, "invalid-request"
	}
	if code := validateChanges(changes, sess.typ); code != "" {
		return nil, code
	}
	ch, code := prepareChanges(sess, changes)
	if code == "nothing-changed" {
		return []string{"nothing"}, ""
	}
	if code != "" {
		return nil, code
	}
	return changeLabels(sess, ch), ""
}

func (a *editAdapter) EditSave(ctx context.Context, itemID, revisionDate string, changes EditChanges) (ExplorerItem, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil || sess.itemID != itemID {
		return ExplorerItem{}, "invalid-request"
	}
	// An empty or wrong revision is a stale base, never a protocol error.
	if revisionDate == "" || revisionDate != sess.revisionDate {
		a.syncOnce(ctx)
		return ExplorerItem{}, "conflict"
	}
	if code := validateChanges(changes, sess.typ); code != "" {
		return ExplorerItem{}, code
	}
	changes, code := prepareChanges(sess, changes)
	if code != "" {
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
		a.syncOnce(ctx)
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
		if code == "conflict-reload" || code == "conflict" {
			a.syncOnce(ctx)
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

// syncOnce runs rbw sync once so a reload after a conflict reads fresh data.
func (a *editAdapter) syncOnce(ctx context.Context) {
	if sb, ok := a.b.backend.(syncBackend); ok {
		_ = sb.Sync(ctx)
	}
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
	if typ == "login" && (ch.SetUsername || ch.Password != nil || ch.SetURIs || ch.TOTP != nil) {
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
			var freshURIs []json.RawMessage
			if raw, has := login["uris"]; has && !jsonIsNull(raw) {
				if json.Unmarshal(raw, &freshURIs) != nil {
					return nil, "unavailable"
				}
			}
			uris := make([]json.RawMessage, 0, len(ch.URIs))
			for _, u := range ch.URIs {
				if u.Keep != nil {
					i := *u.Keep
					if i < 0 || i >= len(freshURIs) {
						return nil, "invalid-request"
					}
					uris = append(uris, freshURIs[i])
					continue
				}
				// Merge uri and match into the stored URI object so its other
				// keys (uriChecksum and any the server adds) survive.
				var m map[string]json.RawMessage
				if u.Index != nil {
					i := *u.Index
					if i < 0 || i >= len(freshURIs) {
						return nil, "invalid-request"
					}
					if json.Unmarshal(freshURIs[i], &m) != nil || m == nil {
						return nil, "unavailable"
					}
				} else {
					m = map[string]json.RawMessage{}
				}
				raw, _ := json.Marshal(u.URI)
				m["uri"] = raw
				if u.Match != nil {
					mraw, _ := json.Marshal(*u.Match)
					m["match"] = mraw
				} else {
					m["match"] = json.RawMessage("null")
				}
				b, _ := json.Marshal(m)
				uris = append(uris, b)
			}
			loginRaw, _ := json.Marshal(uris)
			login["uris"] = loginRaw
		}
		if ch.TOTP != nil && !ch.TOTP.Set {
			if ch.TOTP.Clear {
				login["totp"] = json.RawMessage("null")
				if _, has := login["hasTotp"]; has {
					login["hasTotp"] = json.RawMessage("false")
				}
			} else if ch.TOTP.Value != nil {
				secret, ok := cleanTOTPSecret(*ch.TOTP.Value)
				if !ok {
					return nil, "invalid-request"
				}
				raw, _ := json.Marshal(secret)
				login["totp"] = raw
				if _, has := login["hasTotp"]; has {
					login["hasTotp"] = json.RawMessage("true")
				}
			}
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
	if json.Unmarshal(raw, &ft) != nil {
		return false
	}
	if ft.Type == nil {
		return true // a null type is editable text, so it can be removed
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
			if !f.HasName {
				out = append(out, orig[i])
				continue
			}
			// Rename in place, keeping the stored value, type and other keys.
			var m map[string]json.RawMessage
			if json.Unmarshal(orig[i], &m) != nil || m == nil {
				return nil, "unavailable"
			}
			name, _ := json.Marshal(f.Name)
			m["name"] = name
			raw, _ := json.Marshal(m)
			out = append(out, raw)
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
		out = append(out, raw) // a linked or unknown field missing from the list is kept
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
			Username *string         `json:"username"`
			Password json.RawMessage `json:"password"`
			HasTotp  *bool           `json:"hasTotp"`
			TOTP     json.RawMessage `json:"totp"`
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
		row.HasPassword = !rawEmpty(doc.Login.Password)
		row.HasTotp = doc.Login.HasTotp != nil && *doc.Login.HasTotp
		if !row.HasTotp && !rawEmpty(doc.Login.TOTP) {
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

// editPromptForKind builds a Dux prompt of the given kind (create or delete)
// with the same PIN rule as a fill: the PIN is asked while the shield is amber.
func (b *Broker) editPromptForKind(name, kind string, changes []string) DuxPrompt {
	b.mu.Lock()
	required := !b.pinAuthorized
	b.mu.Unlock()
	return DuxPrompt{Item: name, PINRequired: required, Kind: kind, Changes: changes}
}

// CreateOpen starts a new-item session. It reads the folder list and returns an
// empty form; there is no item JSON and no revisionDate.
func (a *editAdapter) CreateOpen(ctx context.Context, itemType string) (DuxEditForm, string) {
	if itemType != "login" && itemType != "note" {
		return DuxEditForm{}, "invalid-request"
	}
	if !a.b.backend.Ready(ctx) {
		return DuxEditForm{}, "vault-locked"
	}
	r, ok := a.b.backend.(editBackend)
	if !ok {
		return DuxEditForm{}, "unavailable"
	}
	folders, byID := a.readFolders(ctx, r)
	a.mu.Lock()
	a.dropSessLocked()
	a.sess = &editSession{
		typ: itemType, creating: true, folders: byID, foldersOK: byID != nil,
		handles: map[string][]byte{},
	}
	a.mu.Unlock()
	return DuxEditForm{
		Type: itemType, URIs: []EditURI{}, Fields: []EditFormField{},
		Folders: folders, FolderListFailed: byID == nil,
	}, ""
}

// cleanCreateChanges drops empty new URIs and empty new fields, as the edit
// path does, so an empty row is not a change.
func cleanCreateChanges(ch EditChanges) EditChanges {
	if ch.SetURIs {
		clean := make([]EditURI, 0, len(ch.URIs))
		for _, u := range ch.URIs {
			if u.Keep == nil && u.URI == "" {
				continue
			}
			clean = append(clean, u)
		}
		ch.URIs = clean
	}
	if ch.SetFields {
		clean := make([]EditField, 0, len(ch.Fields))
		for _, f := range ch.Fields {
			if f.Keep == nil && f.Name == "" && f.Value == "" {
				continue
			}
			clean = append(clean, f)
		}
		ch.Fields = clean
	}
	return ch
}

// validateCreate checks a new item's changes. A name is required. The URI and
// field lists are all new entries; keep and index are refused.
func validateCreate(ch EditChanges, typ string, sess *editSession) string {
	if !ch.SetName || ch.Name == "" {
		return "invalid-request"
	}
	if code := validateChanges(ch, typ); code != "" {
		return code
	}
	// A new item has no saved secret to clear; only a value (or a summary
	// set-marker) is meaningful.
	if ch.TOTP != nil && ch.TOTP.Clear {
		return "invalid-request"
	}
	if ch.SetURIs {
		for _, u := range ch.URIs {
			if u.Keep != nil || u.Index != nil {
				return "invalid-request"
			}
		}
	}
	if ch.SetFields {
		for _, f := range ch.Fields {
			if f.Keep != nil {
				return "invalid-request"
			}
		}
	}
	if ch.SetFolder && ch.FolderID != nil {
		if !sess.foldersOK {
			return "invalid-request"
		}
		if _, ok := sess.folders[*ch.FolderID]; !ok {
			return "invalid-request"
		}
	}
	return ""
}

// createLabels is the approval change list of a new item.
func createLabels(ch EditChanges) []string {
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
		for i := range ch.URIs {
			labels = append(labels, "URI "+itoaSmall(i+1))
		}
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
	if ch.TOTP != nil && !ch.TOTP.Clear {
		labels = append(labels, "TOTP secret")
	}
	if len(labels) == 0 {
		labels = append(labels, "nothing")
	}
	if len(labels) > 64 {
		labels = labels[:64]
	}
	return labels
}

// buildNewItem builds the Bitwarden item JSON for `rbw item create`: type 1
// login or 2 secureNote, with login.totp for a code secret and a secureNote
// marker for a note. The caller clears the returned buffer.
func buildNewItem(typ string, ch EditChanges, pw []byte) ([]byte, string) {
	top := map[string]json.RawMessage{}
	if typ == "note" {
		top["type"] = json.RawMessage("2")
		top["secureNote"] = json.RawMessage(`{"type":0}`)
	} else {
		top["type"] = json.RawMessage("1")
	}
	name, _ := json.Marshal(ch.Name)
	top["name"] = name
	if ch.SetNotes {
		n, _ := json.Marshal(ch.Notes)
		top["notes"] = n
	} else {
		top["notes"] = json.RawMessage("null")
	}
	if ch.SetFolder && ch.FolderID != nil {
		f, _ := json.Marshal(*ch.FolderID)
		top["folderId"] = f
	} else {
		top["folderId"] = json.RawMessage("null")
	}
	fields := make([]json.RawMessage, 0)
	if ch.SetFields {
		for _, f := range ch.Fields {
			ft := 0
			switch f.Type {
			case "hidden":
				ft = 1
			case "boolean":
				ft = 2
			}
			field := map[string]json.RawMessage{}
			nm, _ := json.Marshal(f.Name)
			v, _ := json.Marshal(f.Value)
			t, _ := json.Marshal(ft)
			field["name"] = nm
			field["value"] = v
			field["type"] = t
			field["linkedId"] = json.RawMessage("null")
			raw, _ := json.Marshal(field)
			fields = append(fields, raw)
		}
	}
	fr, _ := json.Marshal(fields)
	top["fields"] = fr
	if typ == "login" {
		login := map[string]json.RawMessage{}
		if ch.SetUsername {
			u, _ := json.Marshal(ch.Username)
			login["username"] = u
		} else {
			login["username"] = json.RawMessage("null")
		}
		if pw != nil && len(pw) > 0 {
			p, _ := json.Marshal(string(pw))
			login["password"] = p
		} else {
			login["password"] = json.RawMessage("null")
		}
		uris := make([]json.RawMessage, 0)
		if ch.SetURIs {
			for _, u := range ch.URIs {
				m := map[string]json.RawMessage{}
				ur, _ := json.Marshal(u.URI)
				m["uri"] = ur
				if u.Match != nil {
					mr, _ := json.Marshal(*u.Match)
					m["match"] = mr
				} else {
					m["match"] = json.RawMessage("null")
				}
				raw, _ := json.Marshal(m)
				uris = append(uris, raw)
			}
		}
		ura, _ := json.Marshal(uris)
		login["uris"] = ura
		if ch.TOTP != nil && !ch.TOTP.Clear && !ch.TOTP.Set && ch.TOTP.Value != nil {
			secret, ok := cleanTOTPSecret(*ch.TOTP.Value)
			if !ok {
				return nil, "invalid-request"
			}
			r, _ := json.Marshal(secret)
			login["totp"] = r
		} else {
			login["totp"] = json.RawMessage("null")
		}
		lr, _ := json.Marshal(login)
		top["login"] = lr
	}
	out, err := json.Marshal(top)
	if err != nil {
		return nil, "unavailable"
	}
	return out, ""
}

// ItemCreate builds a new item from the changes, asks for approval (kind
// create) and writes it with `rbw item create`. It returns the new list row.
func (a *editAdapter) ItemCreate(ctx context.Context, itemType string, changes EditChanges) (ExplorerItem, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil || !sess.creating || sess.typ != itemType {
		return ExplorerItem{}, "invalid-request"
	}
	changes = cleanCreateChanges(changes)
	if code := validateCreate(changes, sess.typ, sess); code != "" {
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
		} else if changes.Password.Value != nil {
			pw = []byte(*changes.Password.Value)
		}
	}
	defer clear(pw)
	if !a.b.dux.Connected() {
		return ExplorerItem{}, "dux-unavailable"
	}
	prompt := a.b.editPromptForKind(changes.Name, "create", createLabels(changes))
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
	doc, code := buildNewItem(sess.typ, changes, pw)
	if code != "" {
		return ExplorerItem{}, code
	}
	out, err := r.ItemCreate(ctx, doc)
	clear(doc)
	if err != nil {
		code := a.editWriteCode(ctx, err)
		if code != "saved-with-warning" {
			clear(out)
			return ExplorerItem{}, code
		}
		// local_state: `rbw item create` wrote the item. Drop the create
		// session, refresh the index and report success so Dux closes the form;
		// no path may let a second Save create a second item.
		row, ok := a.buildRow(out, sess)
		clear(out)
		a.mu.Lock()
		if a.sess == sess {
			a.dropSessLocked()
		}
		a.mu.Unlock()
		if ri, ok2 := a.b.backend.(indexRefresher); ok2 {
			ri.RefreshIndex()
		}
		if ok && row.ID != "" {
			if a.b.explorer != nil {
				a.b.explorer.addItem(row.ID, sess.typ)
			}
			return row, "saved-with-warning"
		}
		return ExplorerItem{}, "saved-with-warning"
	}
	row, ok := a.buildRow(out, sess)
	clear(out)
	a.mu.Lock()
	if a.sess == sess {
		a.dropSessLocked()
	}
	a.mu.Unlock()
	if ri, ok := a.b.backend.(indexRefresher); ok {
		ri.RefreshIndex()
	}
	if !ok || row.ID == "" {
		// The item was created but no usable row came back. Finish the save
		// with a warning instead of sending an empty-ID row.
		return ExplorerItem{}, "created-no-row"
	}
	if a.b.explorer != nil {
		a.b.explorer.addItem(row.ID, sess.typ)
	}
	return row, ""
}

// ItemDelete asks for approval (kind delete) and moves the item to the trash
// with `rbw item delete`. It returns a wire code only.
func (a *editAdapter) ItemDelete(ctx context.Context, itemID string) string {
	if !rbwID.MatchString(itemID) {
		return "invalid-request"
	}
	if !a.b.backend.Ready(ctx) {
		return "vault-locked"
	}
	r, ok := a.b.backend.(editBackend)
	if !ok {
		return "unavailable"
	}
	raw, err := r.ItemGet(ctx, itemID)
	if err != nil {
		return a.editErrCode(ctx, err)
	}
	var doc struct {
		Name     *string `json:"name"`
		Reprompt int     `json:"reprompt"`
		Type     int     `json:"type"`
	}
	bad := json.Unmarshal(raw, &doc) != nil || doc.Name == nil
	clear(raw)
	if bad {
		return "unavailable"
	}
	// Only a Login or a Secure Note can be deleted (ADR scope).
	var typ string
	switch doc.Type {
	case 1:
		typ = "login"
	case 2:
		typ = "note"
	}
	if typ == "" {
		return "invalid-request"
	}
	if a.b.explorer != nil {
		if _, isExplorer := a.b.backend.(explorerBackend); isExplorer {
			if _, code := a.b.explorer.checkItem(ctx, itemID, "login", "note"); code != "" {
				return code
			}
		}
	}
	if doc.Reprompt != 0 {
		return "reprompt-required"
	}
	if !a.b.dux.Connected() {
		return "dux-unavailable"
	}
	prompt := a.b.editPromptForKind(*doc.Name, "delete", nil)
	if code := a.b.duxApprove(ctx, prompt); code != "" {
		return editApprovalCode(code)
	}
	if ctx.Err() != nil {
		return "cancelled"
	}
	out, err := r.ItemDelete(ctx, itemID)
	clear(out)
	if err != nil {
		code := a.editWriteCode(ctx, err)
		if code != "saved-with-warning" {
			return code
		}
		// local_state: the item is moved to the trash. Refresh, drop the row
		// and report success with the delete-warning code.
		a.finishDelete(itemID)
		return "deleted-with-warning"
	}
	a.finishDelete(itemID)
	return ""
}

// finishDelete refreshes the index, drops the item from the open explorer
// session and drops an open edit session that holds it.
func (a *editAdapter) finishDelete(itemID string) {
	if ri, ok := a.b.backend.(indexRefresher); ok {
		ri.RefreshIndex()
	}
	if a.b.explorer != nil {
		a.b.explorer.removeItem(itemID)
	}
	a.mu.Lock()
	if a.sess != nil && a.sess.itemID == itemID {
		a.dropSessLocked()
	}
	a.mu.Unlock()
}

// CreateSummary returns the approval labels of a new item without writing. It
// reads the create session only.
func (a *editAdapter) CreateSummary(itemType string, changes EditChanges) ([]string, string) {
	a.mu.Lock()
	sess := a.sess
	a.mu.Unlock()
	if sess == nil || !sess.creating || sess.typ != itemType {
		return nil, "invalid-request"
	}
	changes = cleanCreateChanges(changes)
	if code := validateCreate(changes, sess.typ, sess); code != "" {
		return nil, code
	}
	return createLabels(changes), ""
}
