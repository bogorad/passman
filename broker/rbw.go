package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

// RBWBackend reads an already configured per-person rbw account. The rbw
// agent's configured pinentry owns delivery of the pre-generated master secret.
// This adapter never configures, provisions, syncs, rotates or logs that secret.
type RBWBackend struct {
	Command Command
	// CachePath is the host-configured encrypted rbw cache. Only file identity
	// metadata is inspected to invalidate approval on local cache replacement.
	CachePath string
	mu        sync.Mutex
	active    context.Context
	cancel    context.CancelFunc

	// DefaultMatch applies to a saved URI that has no match type.
	DefaultMatch MatchType

	// Match index for native-match and native-count; see matchindex.go.
	imu             sync.Mutex
	index           *matchIndex
	build           *indexBuild
	indexGeneration uint64
	buildFailed     string
	buildFailedAt   time.Time

	// IndexWait bounds how long a lookup waits for the index build. Zero
	// means 30 s.
	IndexWait time.Duration
	// WarmIndex makes Ready start the index build in the background.
	WarmIndex bool
}

var rbwID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type rbwEntry struct {
	ID     string  `json:"id"`
	Name   *string `json:"name"`
	User   *string `json:"user"`
	Folder *string `json:"folder"`
	// Org and Collections arrive with rbw-ng's next release. They are accepted
	// and ignored so the strict list decode keeps working; the broker reads
	// no value from them.
	Org         *string  `json:"org"`
	Collections []string `json:"collections"`
	URIs        []string `json:"uris"`
	Type        *string  `json:"type"`
}

// itemName is the one place that decides the label shown to the user: the
// item's rbw .name, exactly as rbw returns it. No username or other suffix.
// The caller must have checked entry.Name is not nil.
func itemName(entry rbwEntry) string { return *entry.Name }

// guarded returns a context that Revoke cancels. The gate is open from
// construction: the first call creates it.
func (r *RBWBackend) guarded(ctx context.Context) (context.Context, context.CancelFunc, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.active == nil || r.active.Err() != nil {
		r.active, r.cancel = context.WithCancel(context.Background())
	}
	child, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(r.active, cancel)
	return child, func() { stop(); cancel() }, nil
}

// Revoke cancels every in-flight rbw call and at once opens a fresh gate for
// later calls. It never runs rbw lock: rbw and its agent own the lock.
func (r *RBWBackend) Revoke() {
	r.mu.Lock()
	if r.cancel != nil {
		r.cancel()
	}
	r.active, r.cancel = context.WithCancel(context.Background())
	r.mu.Unlock()
	r.dropIndex()
}

// Ready reports whether rbw is unlocked: `rbw unlocked` exits zero.
func (r *RBWBackend) Ready(ctx context.Context) bool {
	ready, _ := r.ReadyState(ctx)
	return ready
}

// ReadyState reports whether rbw is unlocked. cancelled is true when the check
// was cancelled by Revoke or by an ended context, so the result is not a lock
// change.
func (r *RBWBackend) ReadyState(ctx context.Context) (ready, cancelled bool) {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return false, true
	}
	defer cancel()
	_, err = r.run(guard, []string{"unlocked"}, nil, 4096)
	if err != nil {
		if guard.Err() != nil {
			// Cancelled, not a lock change. Keep the index.
			return false, true
		}
		r.dropIndex()
		return false, false
	} else {
		r.warm()
	}
	return true, false
}
func (r *RBWBackend) cacheRevision() (string, error) {
	info, err := os.Lstat(r.CachePath)
	if err != nil {
		return "", err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || stat.Uid != uint32(os.Geteuid()) || info.Mode().Perm()&0037 != 0 {
		return "", errInvalid
	}
	return fmt.Sprintf("%d:%d:%d:%d:%d:%d", stat.Dev, stat.Ino, stat.Size, stat.Mtim.Sec, stat.Mtim.Nsec, stat.Ctim.Nsec), nil
}
func (r *RBWBackend) Extract(ctx context.Context, id string, sources []string) (map[string]string, error) {
	if !rbwID.MatchString(id) || len(sources) == 0 || len(sources) > 2 {
		return nil, errInvalid
	}
	fields := map[string]string{"username": "username", "saved-password": "password"}
	for _, source := range sources {
		if fields[source] == "" {
			return nil, fmt.Errorf("unsupported-source")
		}
	}
	data, err := r.getRaw(ctx, id)
	if err != nil {
		return nil, err
	}
	var doc rbwLoginDoc
	err = json.Unmarshal(data, &doc)
	clear(data)
	defer doc.clear()
	if err != nil {
		return nil, errInvalid
	}
	values := map[string]string{}
	for _, source := range sources {
		raw, empty := doc.username, errNoUsername
		if source == "saved-password" {
			raw, empty = doc.password, errNoPassword
		}
		v, err := loginValue(raw, empty)
		if err != nil {
			clear(values)
			return nil, err
		}
		values[source] = v
	}
	return values, nil
}

const (
	explorerMaxURIs     = 16
	explorerMaxURIBytes = 1024
	explorerMaxItemJSON = 16 * 1024
)

// List returns the Login and Note items for the vault explorer from
// `rbw list --raw`.
// The output holds no password. An item with a bad name is skipped; a bad
// user, folder or URI is dropped from that item only.
func (r *RBWBackend) List(ctx context.Context) ([]ExplorerItem, error) {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err := r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.run(guard, []string{"list", "--raw"}, nil, 8_000_000)
	if err != nil {
		return nil, err
	}
	defer clear(data)
	var entries []rbwEntry
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&entries) != nil || len(entries) > 10_000 {
		return nil, errInvalid
	}
	items := make([]ExplorerItem, 0, len(entries))
	seen := map[string]bool{}
	for _, entry := range entries {
		if !rbwID.MatchString(entry.ID) || seen[entry.ID] {
			return nil, errInvalid
		}
		seen[entry.ID] = true
		if entry.Type == nil || (*entry.Type != "Login" && *entry.Type != "Note") || entry.Name == nil || !validText(itemName(entry), 512) {
			continue
		}
		kind := "login"
		if *entry.Type == "Note" {
			kind = "note"
		}
		item := ExplorerItem{ID: entry.ID, Name: itemName(entry), URIs: []string{}, Type: kind}
		if entry.User != nil && validText(*entry.User, 512) {
			item.User = entry.User
		}
		if entry.Folder != nil && validText(*entry.Folder, 512) {
			item.Folder = entry.Folder
		}
		for _, uri := range entry.URIs {
			if len(item.URIs) < explorerMaxURIs && validText(uri, explorerMaxURIBytes) {
				item.URIs = append(item.URIs, uri)
			}
		}
		if encoded, err := json.Marshal(item); err != nil || len(encoded) > explorerMaxItemJSON {
			continue
		}
		items = append(items, item)
	}
	return items, nil
}

// Password returns only the password field of one item, as a buffer the caller
// clears. It reads `rbw get --raw` and never trims the value. A null or empty
// password gives errNoPassword.
func (r *RBWBackend) Password(ctx context.Context, id string) ([]byte, error) {
	data, err := r.getRaw(ctx, id)
	if err != nil {
		return nil, err
	}
	var doc rbwLoginDoc
	err = json.Unmarshal(data, &doc)
	clear(data)
	defer doc.clear()
	if err != nil {
		return nil, errInvalid
	}
	v, err := loginValue(doc.password, errNoPassword)
	if err != nil {
		return nil, err
	}
	return []byte(v), nil
}

var (
	errTooLarge      = errors.New("too-large")
	errFieldNotFound = errors.New("field-not-found")
	// errNoUsername and errNoPassword say that the item has an empty or null
	// value. They are clear results, not failures of the broker.
	errNoUsername = errors.New("no-username")
	errNoPassword = errors.New("no-password")
	// errNoTOTP says that the item has no TOTP secret.
	errNoTOTP = errors.New("no-totp")
	// errRepromptRequired says that the item asks for the master password
	// again. rbw-ng reports it as reprompt_required when the broker runs with
	// a non-interactive child environment, so it never blocks on pinentry.
	errRepromptRequired = errors.New("reprompt-required")
	// errItemNotFound says that rbw has no item with this ID.
	errItemNotFound = errors.New("item-not-found")
	// errVaultLocked says that rbw reports the vault as locked.
	errVaultLocked = errors.New("vault-locked")
)

const (
	// The broker runs rbw commands without a terminal. RBW_NONINTERACTIVE
	// makes rbw fail at once instead of opening pinentry, and
	// RBW_ERROR_FORMAT=json prints one error object with a stable code on
	// stderr. Only these two variables are added to the filtered environment.
	rbwNonInteractive = "RBW_NONINTERACTIVE=1"
	rbwErrorFormat    = "RBW_ERROR_FORMAT=json"
)

// command returns the configured command with the two rbw-ng variables added
// to the already filtered environment. A nil environment stays nil so the
// "explicit environment required" check still holds.
func (r *RBWBackend) command() Command {
	c := r.Command
	if c.Environment == nil {
		return c
	}
	c.Environment = append(append([]string{}, c.Environment...), rbwNonInteractive, rbwErrorFormat)
	return c
}

// run starts one rbw command with the filtered environment and maps a stable
// rbw-ng error code to a broker sentinel. The stderr text is never returned,
// logged or kept: only the fixed code crosses this boundary.
func (r *RBWBackend) run(ctx context.Context, args []string, input []byte, limit int) ([]byte, error) {
	data, err := r.command().Run(ctx, args, input, limit)
	if err == nil {
		return data, nil
	}
	var ce *CommandError
	if !errors.As(err, &ce) {
		return data, err
	}
	switch ce.Code {
	case "reprompt_required":
		return data, errRepromptRequired
	case "not_found":
		return data, errItemNotFound
	case "locked", "vault_locked":
		return data, errVaultLocked
	}
	return data, err
}

// syncTimeout bounds one `rbw sync` run.
const syncTimeout = 2 * time.Minute

// rbwLoginDoc is all that Extract and Password decode from `rbw get --raw`: the
// username and the password of a Login item. The values stay raw bytes so that
// the caller can clear them. A missing or null data gives empty values.
type rbwLoginDoc struct {
	username, password json.RawMessage
}

// UnmarshalJSON decodes the document and fills username and password.
func (d *rbwLoginDoc) UnmarshalJSON(b []byte) error {
	var wire struct {
		Data *struct {
			Username json.RawMessage `json:"username"`
			Password json.RawMessage `json:"password"`
		} `json:"data"`
	}
	err := json.Unmarshal(b, &wire)
	if wire.Data != nil {
		d.username, d.password = wire.Data.Username, wire.Data.Password
	}
	return err
}

// clear zeroes the raw value bytes.
func (d *rbwLoginDoc) clear() {
	clear(d.username)
	clear(d.password)
}

// loginValue decodes one raw JSON value into a string and clears raw. A
// missing, null or empty value gives empty. A value over 4096 bytes, with a
// NUL, or not UTF-8 gives errInvalid.
func loginValue(raw json.RawMessage, empty error) (string, error) {
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return "", empty
	}
	var s string
	err := json.Unmarshal(raw, &s)
	clear(raw)
	if err != nil {
		return "", errInvalid
	}
	if s == "" {
		return "", empty
	}
	if len(s) > 4096 || strings.ContainsRune(s, 0) || !utf8.ValidString(s) {
		return "", errInvalid
	}
	return s, nil
}

const (
	explorerMaxNotes      = 24 * 1024
	explorerMaxFieldValue = 4096
	explorerMaxFieldName  = 512
	explorerMaxRawGet     = 4_000_000
)

// rbwDetailsDoc is all that Details decodes from `rbw get --raw`. It has no
// field for the password, the TOTP, the history or any field value.
type rbwDetailsDoc struct {
	Notes  *string `json:"notes"`
	Fields []struct {
		Name *string `json:"name"`
	} `json:"fields"`
}

// rbwNotesDoc is all that Notes decodes. It holds no password, TOTP, history
// or field value.
type rbwNotesDoc struct {
	Notes *string `json:"notes"`
}

// Notes returns the notes of one item as a buffer the caller clears. A null or
// empty note gives an empty buffer.
func (r *RBWBackend) Notes(ctx context.Context, id string) ([]byte, error) {
	data, err := r.getRaw(ctx, id)
	if err != nil {
		return nil, err
	}
	var doc rbwNotesDoc
	err = json.Unmarshal(data, &doc)
	clear(data)
	if err != nil {
		return nil, errInvalid
	}
	if doc.Notes == nil || *doc.Notes == "" {
		return []byte{}, nil
	}
	if len(*doc.Notes) > explorerMaxNotes {
		return nil, errTooLarge
	}
	return []byte(*doc.Notes), nil
}

// rbwFieldDoc is all that Field decodes. Value stays raw bytes so that the
// caller can clear them.
type rbwFieldDoc struct {
	Fields []struct {
		Value json.RawMessage `json:"value"`
	} `json:"fields"`
}

// getRaw runs `rbw get --raw -- <id>` and returns the raw JSON. The caller
// clears it at once: it holds the password, the TOTP and the history.
func (r *RBWBackend) getRaw(ctx context.Context, id string) ([]byte, error) {
	if !rbwID.MatchString(id) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.run(guard, []string{"get", "--raw", "--", id}, nil, explorerMaxRawGet)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(data)
		return nil, guard.Err()
	}
	return data, nil
}

// Details returns the notes and the field names of one item. It never keeps
// a field value, the password, the TOTP or the history.
func (r *RBWBackend) Details(ctx context.Context, id string) (ItemDetails, error) {
	data, err := r.getRaw(ctx, id)
	if err != nil {
		return ItemDetails{}, err
	}
	var doc rbwDetailsDoc
	err = json.Unmarshal(data, &doc)
	clear(data)
	if err != nil {
		return ItemDetails{}, errInvalid
	}
	if doc.Notes != nil && len(*doc.Notes) > explorerMaxNotes {
		return ItemDetails{}, errTooLarge
	}
	det := ItemDetails{Notes: doc.Notes, FieldNames: make([]*string, len(doc.Fields))}
	for i, f := range doc.Fields {
		if f.Name != nil && len(*f.Name) <= explorerMaxFieldName {
			det.FieldNames[i] = f.Name
		}
	}
	return det, nil
}

// Field returns the value of one custom field as a buffer the caller clears.
// A null value is an empty buffer.
func (r *RBWBackend) Field(ctx context.Context, id string, index int) ([]byte, error) {
	data, err := r.getRaw(ctx, id)
	if err != nil {
		return nil, err
	}
	var doc rbwFieldDoc
	err = json.Unmarshal(data, &doc)
	clear(data)
	defer func() {
		for _, f := range doc.Fields {
			clear(f.Value)
		}
	}()
	if err != nil {
		return nil, errInvalid
	}
	if index < 0 || index >= len(doc.Fields) {
		return nil, errFieldNotFound
	}
	raw := doc.Fields[index].Value
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return []byte{}, nil
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return nil, errInvalid
	}
	if len(s) > explorerMaxFieldValue {
		return nil, errTooLarge
	}
	return []byte(s), nil
}

// NonSecretEnvironment filters ambient credential channels and process-control
// overrides. Runtime/profile paths belong to trusted daemon configuration.
func NonSecretEnvironment(env []string) []string {
	allowed := map[string]bool{"PATH": true, "HOME": true, "XDG_RUNTIME_DIR": true, "XDG_CONFIG_HOME": true, "XDG_DATA_HOME": true, "XDG_CACHE_HOME": true, "WAYLAND_DISPLAY": true, "DISPLAY": true, "XAUTHORITY": true, "DBUS_SESSION_BUS_ADDRESS": true, "LANG": true, "LC_ALL": true}
	out := []string{}
	for _, value := range env {
		key, _, ok := strings.Cut(value, "=")
		if ok && allowed[key] {
			out = append(out, value)
		}
	}
	return out
}

// Code returns the current one-time code of one item from `rbw code`, as a
// buffer that the caller clears. It runs `rbw code -- <id>`. rbw prints the code
// and one LF. The code must be 6 to 10 ASCII digits, else the call fails. The
// code is never logged and never enters a browser reply.
func (r *RBWBackend) Code(ctx context.Context, id string) ([]byte, error) {
	if !rbwID.MatchString(id) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.run(guard, []string{"code", "--", id}, nil, 64)
	if err != nil {
		return nil, err
	}
	code, ok := parseTOTPCode(data)
	if !ok {
		clear(data)
		return nil, errInvalid
	}
	if guard.Err() != nil {
		clear(data)
		return nil, guard.Err()
	}
	return code, nil
}

// parseTOTPCode removes the one LF that rbw prints and checks that 6 to 10
// ASCII digits remain. The result is a sub-slice of data.
func parseTOTPCode(data []byte) ([]byte, bool) {
	if len(data) > 0 && data[len(data)-1] == '\n' {
		data = data[:len(data)-1]
	}
	if len(data) < 6 || len(data) > 10 {
		return nil, false
	}
	for _, b := range data {
		if b < '0' || b > '9' {
			return nil, false
		}
	}
	return data, true
}

// ExplorerFlags returns the copy affordances of every Login item from the match
// index. A Note is never in the index, so it gets no entry and stays false. An
// item that was not read with `rbw get --raw` (it has no saved URI) gets no
// entry either: the flag is left unknown rather than guessed.
func (r *RBWBackend) ExplorerFlags(ctx context.Context) (map[string]ExplorerFlags, error) {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err := r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	revision, err := r.cacheRevision()
	if err != nil {
		return nil, err
	}
	idx, err := r.indexFor(guard, revision)
	if err != nil {
		return nil, err
	}
	out := make(map[string]ExplorerFlags, len(idx.items))
	for _, it := range idx.items {
		if !it.flagsRead {
			continue
		}
		out[it.ID] = ExplorerFlags{HasPassword: !it.NoPassword, HasTotp: it.HasTOTP}
	}
	return out, nil
}

// ExplorerFlagsReady returns the copy flags only when the current match index
// is already built. It never starts or waits for a build, so explorer-open
// stays off the index path. ready is false when the index is missing or stale.
func (r *RBWBackend) ExplorerFlagsReady() (map[string]ExplorerFlags, bool) {
	revision, err := r.cacheRevision()
	if err != nil {
		return nil, false
	}
	r.imu.Lock()
	idx := r.index
	ready := idx != nil && idx.revision == revision
	r.imu.Unlock()
	if !ready {
		return nil, false
	}
	out := make(map[string]ExplorerFlags, len(idx.items))
	for _, it := range idx.items {
		if !it.flagsRead {
			continue
		}
		out[it.ID] = ExplorerFlags{HasPassword: !it.NoPassword, HasTotp: it.HasTOTP}
	}
	return out, true
}

// totpPeriodValue parses data.totp of `rbw get --raw` and keeps only the
// period. The value is an otpauth URI with a period= parameter, or a bare
// secret (period 30). The secret never leaves this decode.
type totpPeriodValue struct {
	present bool
	period  int
}

func (t *totpPeriodValue) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if len(trimmed) < 2 || trimmed[0] != '"' || trimmed[len(trimmed)-1] != '"' {
		return errInvalid
	}
	t.present = true
	t.period = periodFromRawTOTP(trimmed[1 : len(trimmed)-1])
	return nil
}

// periodFromRawTOTP scans the raw JSON-string bytes of the totp value for a
// period= parameter without unquoting the secret into a Go string. A bare
// secret, or a value without a valid period, is 30.
func periodFromRawTOTP(raw []byte) int {
	const key = "period="
	i := bytes.Index(raw, []byte(key))
	if i < 0 {
		return 30
	}
	j := i + len(key)
	n, digits := 0, 0
	for ; j < len(raw); j++ {
		c := raw[j]
		if c < '0' || c > '9' {
			break
		}
		digits++
		if digits > 6 {
			return 30
		}
		n = n*10 + int(c-'0')
	}
	if digits == 0 || n <= 0 || n > 86400 {
		return 30
	}
	return n
}

// TOTPPeriod reads the period of one item's TOTP from `rbw get --raw` and drops
// the secret at once. A missing TOTP gives errNoTOTP.
func (r *RBWBackend) TOTPPeriod(ctx context.Context, id string) (int, error) {
	if !rbwID.MatchString(id) {
		return 0, errInvalid
	}
	data, err := r.getRaw(ctx, id)
	if err != nil {
		return 0, err
	}
	defer clear(data)
	var wire struct {
		Data struct {
			TOTP totpPeriodValue `json:"totp"`
		} `json:"data"`
	}
	if json.Unmarshal(data, &wire) != nil {
		return 0, errInvalid
	}
	if !wire.Data.TOTP.present {
		return 0, errNoTOTP
	}
	return wire.Data.TOTP.period, nil
}

// Sync runs `rbw sync` with a bounded timeout, then drops the match index and
// rebuilds it in the background. Sync returns nil as soon as rbw sync succeeds.
func (r *RBWBackend) Sync(ctx context.Context) error {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return err
	}
	defer cancel()
	if _, err := r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return err
	}
	syncCtx, syncCancel := context.WithTimeout(guard, syncTimeout)
	defer syncCancel()
	if _, err := r.run(syncCtx, []string{"sync"}, nil, 4096); err != nil {
		return err
	}
	// Success is rbw sync alone. Rebuild the index in the background so the
	// explorer reopens at once; a slow or failed rebuild is not a sync failure.
	r.dropIndex()
	r.startBackgroundBuild()
	return nil
}
