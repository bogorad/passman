package broker

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"syscall"
)

// Field mappings live in one JSON file in the broker state directory. The
// extension reads and writes them through native messages. A mapping holds the
// site origin, a form signature and a field role. It never holds a value.

const (
	// MaxMappings bounds the number of stored mappings.
	MaxMappings = 400
	// MaxMappingsPerOrigin bounds the mappings of one site origin.
	MaxMappingsPerOrigin = 16
	// MaxMappingBytes bounds one mapping definition on the wire and on disk.
	MaxMappingBytes = 12_000
	// MaxMappingsFileBytes bounds the whole file.
	MaxMappingsFileBytes = 3 << 20
	mappingsVersion      = 1
)

// ErrMappingsUnavailable is returned when the file cannot be read, is corrupt,
// or the directory is not private. The broker never resets or replaces a
// corrupt file: the operator must look at it.
var ErrMappingsUnavailable = errors.New("mappings-unavailable")

// ErrMappingsFull means the write would pass a size or count bound.
var ErrMappingsFull = errors.New("mappings-full")

var mappingRoles = []string{"username", "email-identifier", "current-password", "new-password", "confirm-new-password", "otp", "otp-slot", "pin", "recovery-code", "other"}
var mappingFlows = []string{"login", "identifier-first", "reauthentication", "registration", "password-change", "password-reset", "otp-challenge", "recovery-challenge", "non-authentication", "ambiguous"}

// MappingRule mirrors the SiteRule contract of the extension.
type MappingRule struct {
	Version          int      `json:"version"`
	ExactOrigin      string   `json:"exactOrigin"`
	FrameOrigin      *string  `json:"frameOrigin,omitempty"`
	PathPrefix       *string  `json:"pathPrefix,omitempty"`
	ShadowHostChain  []string `json:"shadowHostChain,omitempty"`
	FieldFingerprint string   `json:"fieldFingerprint"`
	ExpectedRole     string   `json:"expectedRole"`
	UniqueMatch      bool     `json:"uniqueMatch"`
	Explanation      string   `json:"explanation"`
	ExpiresAt        *int64   `json:"expiresAt"`
}

// MappingFixtures mirrors the fixture names of the extension rule.
type MappingFixtures struct {
	Positive string `json:"positive"`
	Negative string `json:"negative"`
}

// MappingDefinition mirrors the RuleDefinition contract of the extension. It
// has selectors and fingerprints only. It has no field value.
type MappingDefinition struct {
	ID            string          `json:"id"`
	Rule          MappingRule     `json:"rule"`
	Selector      string          `json:"selector"`
	OwnerSelector *string         `json:"ownerSelector"`
	ExpectedFlow  *string         `json:"expectedFlow"`
	Fixtures      MappingFixtures `json:"fixtures"`
	ReviewedAt    int64           `json:"reviewedAt"`
	Enabled       bool            `json:"enabled"`
}

func noControl(s string, max int) bool {
	if s == "" || len(s) > max || !validText(s, max) {
		return false
	}
	for _, r := range s {
		if r < 0x20 {
			return false
		}
	}
	return true
}

// Valid checks the definition strictly. It is the same rule set as
// parseRuleDefinition in the extension.
func (m MappingDefinition) Valid() bool {
	r := m.Rule
	if !noControl(m.ID, 96) || r.Version != 1 || !r.UniqueMatch || !ValidOrigin(r.ExactOrigin) || r.ExpiresAt == nil {
		return false
	}
	if r.FrameOrigin != nil && !ValidOrigin(*r.FrameOrigin) {
		return false
	}
	if r.PathPrefix != nil && (len(*r.PathPrefix) == 0 || len(*r.PathPrefix) > 512 || (*r.PathPrefix)[0] != '/' || bytes.HasPrefix([]byte(*r.PathPrefix), []byte("//")) || bytes.ContainsAny([]byte(*r.PathPrefix), "?#\\ \x00\r\n")) {
		return false
	}
	if len(r.ShadowHostChain) > 8 {
		return false
	}
	for _, host := range r.ShadowHostChain {
		if !noControl(host, 256) {
			return false
		}
	}
	if !noControl(r.FieldFingerprint, 512) || !noControl(r.Explanation, 512) || !slices.Contains(mappingRoles, r.ExpectedRole) {
		return false
	}
	if m.ReviewedAt < 0 || *r.ExpiresAt <= m.ReviewedAt {
		return false
	}
	if !noControl(m.Selector, 256) || (m.OwnerSelector != nil && !noControl(*m.OwnerSelector, 256)) {
		return false
	}
	if m.ExpectedFlow != nil && !slices.Contains(mappingFlows, *m.ExpectedFlow) {
		return false
	}
	return noControl(m.Fixtures.Positive, 160) && noControl(m.Fixtures.Negative, 160)
}

// DecodeMappingDefinition parses one definition with the strict rules of the
// native protocol: no duplicate key, no unknown field, no missing field.
func DecodeMappingDefinition(data []byte) (MappingDefinition, error) {
	var m MappingDefinition
	if len(data) == 0 || len(data) > MaxMappingBytes {
		return m, errInvalid
	}
	if checkJSON(json.NewDecoder(bytes.NewReader(data)), 0) != nil {
		return m, errInvalid
	}
	if requireObject(data, "id", "rule", "selector", "fixtures", "reviewedAt", "enabled") != nil || requireNullable(data, "ownerSelector") != nil || requireNullable(data, "expectedFlow") != nil {
		return m, errInvalid
	}
	var top map[string]json.RawMessage
	_ = json.Unmarshal(data, &top)
	if requireObject(top["rule"], "version", "exactOrigin", "fieldFingerprint", "expectedRole", "uniqueMatch", "explanation", "expiresAt") != nil || requireObject(top["fixtures"], "positive", "negative") != nil {
		return m, errInvalid
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&m) != nil || d.Decode(new(any)) != io.EOF || !m.Valid() {
		return MappingDefinition{}, errInvalid
	}
	return m, nil
}

type mappingsFile struct {
	Version  int                 `json:"version"`
	Mappings []MappingDefinition `json:"mappings"`
}

// MappingStore keeps the mappings in one private JSON file. A nil store means
// the feature is off. Every operation reads the file again, so an outside edit
// is seen at once, and a corrupt file stops every operation.
type MappingStore struct {
	Path string
	// Logf writes one fixed-reason line. Nil is silent.
	Logf func(format string, args ...any)
	mu   sync.Mutex
}

// MemoryMappings is for fixture hosts. It has the same limits and no file.
type MemoryMappings struct {
	mu    sync.Mutex
	items []MappingDefinition
}

// Mappings is the storage the broker needs. Both stores satisfy it.
type Mappings interface {
	// List returns the definitions of one origin (all when origin is empty)
	// whose ID sorts after the cursor, in ID order, at most mappingsPageBytes
	// of JSON. next is the cursor of the next page, or "" at the end.
	List(origin, after string) (items []MappingDefinition, next string, err error)
	Put(MappingDefinition) error
	Delete(id string) error
}

func (f *MappingStore) logf(reason string) {
	if f.Logf != nil {
		f.Logf("mappings: %s", reason)
	}
}

func (f *MappingStore) parent() error { return FileAttempts{Path: f.Path}.parent() }

// load reads and checks the file. A missing file is an empty set.
func (f *MappingStore) load() ([]MappingDefinition, error) {
	if err := f.parent(); err != nil {
		f.logf("directory-not-private")
		return nil, ErrMappingsUnavailable
	}
	fd, err := syscall.Open(f.Path, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		f.logf("read-failed")
		return nil, ErrMappingsUnavailable
	}
	file := os.NewFile(uintptr(fd), f.Path)
	defer file.Close()
	info, err := file.Stat()
	stat, ok := info.Sys().(*syscall.Stat_t)
	if err != nil || !ok || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || stat.Uid != uint32(os.Geteuid()) || info.Size() > MaxMappingsFileBytes {
		f.logf("file-not-private-or-too-large")
		return nil, ErrMappingsUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(file, MaxMappingsFileBytes+1))
	if err != nil {
		f.logf("read-failed")
		return nil, ErrMappingsUnavailable
	}
	items, err := decodeMappingsFile(data)
	if err != nil {
		f.logf("corrupt-file")
		return nil, ErrMappingsUnavailable
	}
	return items, nil
}

func decodeMappingsFile(data []byte) ([]MappingDefinition, error) {
	if len(data) > MaxMappingsFileBytes || !jsonStrict(data) {
		return nil, errInvalid
	}
	var top map[string]json.RawMessage
	if json.Unmarshal(data, &top) != nil || len(top) != 2 || top["version"] == nil || top["mappings"] == nil {
		return nil, errInvalid
	}
	var version int
	var raws []json.RawMessage
	if json.Unmarshal(top["version"], &version) != nil || version != mappingsVersion || json.Unmarshal(top["mappings"], &raws) != nil || len(raws) > MaxMappings {
		return nil, errInvalid
	}
	items := make([]MappingDefinition, 0, len(raws))
	ids := map[string]bool{}
	perOrigin := map[string]int{}
	for _, raw := range raws {
		m, err := DecodeMappingDefinition(raw)
		if err != nil || ids[m.ID] {
			return nil, errInvalid
		}
		ids[m.ID] = true
		perOrigin[m.Rule.ExactOrigin]++
		if perOrigin[m.Rule.ExactOrigin] > MaxMappingsPerOrigin {
			return nil, errInvalid
		}
		items = append(items, m)
	}
	return items, nil
}

func jsonStrict(data []byte) bool {
	d := json.NewDecoder(bytes.NewReader(data))
	if checkJSON(d, 0) != nil {
		return false
	}
	_, err := d.Token()
	return err == io.EOF
}

// save writes the whole set: temporary file, sync, rename, directory sync.
func (f *MappingStore) save(items []MappingDefinition) error {
	data, err := json.Marshal(mappingsFile{Version: mappingsVersion, Mappings: items})
	if err != nil || len(data) > MaxMappingsFileBytes {
		return ErrMappingsFull
	}
	file, err := os.CreateTemp(filepath.Dir(f.Path), ".mappings-")
	if err != nil {
		f.logf("write-failed")
		return ErrMappingsUnavailable
	}
	name := file.Name()
	defer os.Remove(name)
	err = file.Chmod(0600)
	if err == nil {
		_, err = file.Write(data)
	}
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		f.logf("write-failed")
		return ErrMappingsUnavailable
	}
	if err = os.Rename(name, f.Path); err != nil {
		f.logf("write-failed")
		return ErrMappingsUnavailable
	}
	dir, err := os.Open(filepath.Dir(f.Path))
	if err != nil {
		f.logf("write-failed")
		return ErrMappingsUnavailable
	}
	defer dir.Close()
	if dir.Sync() != nil {
		f.logf("write-failed")
		return ErrMappingsUnavailable
	}
	return nil
}

// Check loads the file once. The host calls it at start, to log a corrupt file
// early. It never changes the file.
func (f *MappingStore) Check() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, err := f.load()
	return err
}

func (f *MappingStore) List(origin, after string) ([]MappingDefinition, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	items, err := f.load()
	if err != nil {
		return nil, "", err
	}
	return page(items, origin, after)
}

func (f *MappingStore) Put(m MappingDefinition) error {
	if !m.Valid() {
		return errInvalid
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	items, err := f.load()
	if err != nil {
		return err
	}
	next, err := withMapping(items, m)
	if err != nil {
		return err
	}
	return f.save(next)
}

func (f *MappingStore) Delete(id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	items, err := f.load()
	if err != nil {
		return err
	}
	next := slices.DeleteFunc(slices.Clone(items), func(m MappingDefinition) bool { return m.ID == id })
	if len(next) == len(items) {
		return nil
	}
	return f.save(next)
}

// withMapping replaces the mapping with the same ID, or adds one. It keeps the
// bounds.
func withMapping(items []MappingDefinition, m MappingDefinition) ([]MappingDefinition, error) {
	next := make([]MappingDefinition, 0, len(items)+1)
	perOrigin := 0
	for _, item := range items {
		if item.ID == m.ID {
			continue
		}
		if item.Rule.ExactOrigin == m.Rule.ExactOrigin {
			perOrigin++
		}
		next = append(next, item)
	}
	if len(next) >= MaxMappings || perOrigin >= MaxMappingsPerOrigin {
		return nil, ErrMappingsFull
	}
	return append(next, m), nil
}

// page returns the definitions of the origin after the cursor, in ID order.
func page(items []MappingDefinition, origin, after string) ([]MappingDefinition, string, error) {
	sorted := make([]MappingDefinition, 0, len(items))
	for _, m := range items {
		if (origin == "" || m.Rule.ExactOrigin == origin) && m.ID > after {
			sorted = append(sorted, m)
		}
	}
	slices.SortFunc(sorted, func(a, b MappingDefinition) int {
		switch {
		case a.ID < b.ID:
			return -1
		case a.ID > b.ID:
			return 1
		}
		return 0
	})
	out := []MappingDefinition{}
	size := 0
	for _, m := range sorted {
		data, err := json.Marshal(m)
		if err != nil {
			return nil, "", ErrMappingsUnavailable
		}
		if len(out) > 0 && size+len(data)+1 > mappingsPageBytes {
			return out, out[len(out)-1].ID, nil
		}
		size += len(data) + 1
		out = append(out, m)
	}
	return out, "", nil
}

func (m *MemoryMappings) List(origin, after string) ([]MappingDefinition, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return page(m.items, origin, after)
}

func (m *MemoryMappings) Put(d MappingDefinition) error {
	if !d.Valid() {
		return errInvalid
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	next, err := withMapping(m.items, d)
	if err != nil {
		return err
	}
	m.items = next
	return nil
}

func (m *MemoryMappings) Delete(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.items = slices.DeleteFunc(slices.Clone(m.items), func(d MappingDefinition) bool { return d.ID == id })
	return nil
}

// mappingsPageBytes bounds the definitions in one native-mappings reply. The
// native frame limit is 64,000 bytes. A variable so a test can use a small page.
var mappingsPageBytes = 40_000
