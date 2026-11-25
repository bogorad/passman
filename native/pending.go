package broker

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

var ErrPendingUnavailable = errors.New("pending-unavailable")
var ErrPendingExpired = errors.New("pending-expired")
var ErrPendingConflict = errors.New("pending-conflict")

const maxPendingSnapshotBytes = 2_000_000

// PendingBinding is constructed by the broker after host account selection.
// Origin is the exact recipient origin in Context, not a page-provided URL.
type PendingBinding struct {
	Principal    Principal         `json:"principal"`
	Context      BrowserContext    `json:"context"`
	Operation    OperationIdentity `json:"operation"`
	ItemID       string            `json:"itemId"`
	ItemRevision string            `json:"itemRevision"`
}
type PendingMetadata struct {
	ID        string         `json:"id"`
	Binding   PendingBinding `json:"binding"`
	Flow      string         `json:"flow"`
	Kind      string         `json:"kind"`
	CreatedAt int64          `json:"createdAt"`
	ExpiresAt int64          `json:"expiresAt"`
	State     string         `json:"state"`
	Validated bool           `json:"validated"`
}

// PendingRecord never enters a browser response or log. Only Metadata may be
// exposed through an authenticated host UI. Password is encrypted at rest.
type PendingRecord struct {
	PendingMetadata
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
}

type pendingEnvelope struct {
	Version string                   `json:"version"`
	Records map[string]PendingRecord `json:"records"`
}

// FilePendingStore requires a provisioned 32-byte host key and an existing
// owner-only directory. It never creates, derives, or stores that key. One
// encrypted snapshot and an OS lock make record updates atomic across brokers.
type FilePendingStore struct {
	path string
	aead cipher.AEAD
	now  func() time.Time
	mu   sync.Mutex
}

func NewFilePendingStore(path string, key []byte, now func() time.Time) (*FilePendingStore, error) {
	if len(key) != 32 || !filepath.IsAbs(path) {
		return nil, ErrPendingUnavailable
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, ErrPendingUnavailable
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, ErrPendingUnavailable
	}
	if now == nil {
		now = time.Now
	}
	store := &FilePendingStore{path: path, aead: aead, now: now}
	if err := store.parent(); err != nil {
		return nil, err
	}
	return store, nil
}

func (s *FilePendingStore) parent() error {
	info, err := os.Lstat(filepath.Dir(s.path))
	if err != nil {
		return ErrPendingUnavailable
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || info.Mode().Perm() != 0700 || stat.Uid != uint32(os.Geteuid()) {
		return ErrPendingUnavailable
	}
	return nil
}

func protectedFile(path string, flags int) (*os.File, error) {
	fd, err := syscall.Open(path, flags|syscall.O_CLOEXEC|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), path)
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, ErrPendingUnavailable
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || stat.Uid != uint32(os.Geteuid()) || stat.Nlink != 1 {
		file.Close()
		return nil, ErrPendingUnavailable
	}
	return file, nil
}

func (s *FilePendingStore) transaction(change bool, fn func(map[string]PendingRecord) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.parent(); err != nil {
		return err
	}
	lock, err := protectedFile(s.path+".lock", syscall.O_RDWR|syscall.O_CREAT)
	if err != nil {
		return ErrPendingUnavailable
	}
	defer lock.Close()
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX) != nil {
		return ErrPendingUnavailable
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	records, err := s.load()
	if err != nil {
		return err
	}
	defer func() {
		for id, record := range records {
			record.Password = ""
			record.Username = ""
			records[id] = record
		}
		clear(records)
	}()
	if err = fn(records); err != nil {
		return err
	}
	if change {
		return s.save(records)
	}
	return nil
}

func (s *FilePendingStore) load() (map[string]PendingRecord, error) {
	file, err := protectedFile(s.path, syscall.O_RDONLY)
	if os.IsNotExist(err) {
		return map[string]PendingRecord{}, nil
	}
	if err != nil {
		return nil, ErrPendingUnavailable
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxPendingSnapshotBytes+1))
	if err != nil || len(data) > maxPendingSnapshotBytes {
		return nil, ErrPendingUnavailable
	}
	if len(data) < s.aead.NonceSize()+s.aead.Overhead() {
		return nil, ErrPendingUnavailable
	}
	plaintext, err := s.aead.Open(nil, data[:s.aead.NonceSize()], data[s.aead.NonceSize():], []byte(Version+"/pending-v1"))
	if err != nil {
		return nil, ErrPendingUnavailable
	}
	defer clear(plaintext)
	var envelope pendingEnvelope
	decoder := json.NewDecoder(bytes.NewReader(plaintext))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&envelope) != nil || decoder.Decode(new(any)) != io.EOF || envelope.Version != Version || envelope.Records == nil || len(envelope.Records) > 128 {
		return nil, ErrPendingUnavailable
	}
	for id, record := range envelope.Records {
		if id != record.ID || validatePending(record) != nil {
			return nil, ErrPendingUnavailable
		}
	}
	return envelope.Records, nil
}

func (s *FilePendingStore) save(records map[string]PendingRecord) error {
	// Refuse an existing symlink/hardlink even though rename would replace it.
	old, err := protectedFile(s.path, syscall.O_RDONLY)
	if err == nil {
		old.Close()
	} else if !os.IsNotExist(err) {
		return ErrPendingUnavailable
	}
	plaintext, err := json.Marshal(pendingEnvelope{Version: Version, Records: records})
	if err != nil {
		return ErrPendingUnavailable
	}
	defer clear(plaintext)
	nonce := make([]byte, s.aead.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return ErrPendingUnavailable
	}
	sealed := s.aead.Seal(nonce, nonce, plaintext, []byte(Version+"/pending-v1"))
	if len(sealed) > maxPendingSnapshotBytes {
		return ErrPendingUnavailable
	}
	file, err := os.CreateTemp(filepath.Dir(s.path), ".pending-")
	if err != nil {
		return ErrPendingUnavailable
	}
	name := file.Name()
	defer os.Remove(name)
	if err = writeAll(file, sealed); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		return ErrPendingUnavailable
	}
	if os.Rename(name, s.path) != nil {
		return ErrPendingUnavailable
	}
	dir, err := os.Open(filepath.Dir(s.path))
	if err != nil {
		return ErrPendingUnavailable
	}
	defer dir.Close()
	if dir.Sync() != nil {
		return ErrPendingUnavailable
	}
	return nil
}

func validatePending(record PendingRecord) error {
	b := record.Binding
	if len(record.ID) != 64 || !validText(b.ItemID, 512) || !validText(b.ItemRevision, 512) ||
		!validText(b.Operation.OperationID, 512) || !validText(b.Operation.PlanDigest, 128) ||
		!validDocument(b.Context.DocumentIdentity) || b.Context.TabID < 0 || b.Context.FrameID < 0 ||
		(b.Principal.Room != "internet" && b.Principal.Room != "developer") || !validText(b.Principal.Profile, 512) ||
		!validText(b.Principal.ExtensionOrigin, 512) || record.CreatedAt < 0 || record.ExpiresAt <= record.CreatedAt {
		return ErrPendingUnavailable
	}
	if _, err := hex.DecodeString(record.ID); err != nil {
		return ErrPendingUnavailable
	}
	if record.Kind != "generated" && record.Kind != "captured" {
		return ErrPendingUnavailable
	}
	switch record.Flow {
	case "login", "reauthentication", "registration", "password-change", "password-reset":
	default:
		return ErrPendingUnavailable
	}
	switch record.State {
	case "pending", "confirming", "committing", "commit-unknown":
		if !validPendingValue(record.Password) {
			return ErrPendingUnavailable
		}
	case "committed", "discarded":
		if record.Password != "" || record.Username != "" {
			return ErrPendingUnavailable
		}
	default:
		return ErrPendingUnavailable
	}
	if len(record.Username) > 4096 || !utf8.ValidString(record.Username) {
		return ErrPendingUnavailable
	}
	return nil
}

func validPendingValue(value string) bool {
	return len(value) > 0 && len(value) <= 4096 && utf8.ValidString(value)
}

func samePendingBinding(a, b PendingBinding) bool {
	return a.Principal == b.Principal && sameContext(a.Context, b.Context) && a.Operation == b.Operation && a.ItemID == b.ItemID && a.ItemRevision == b.ItemRevision
}

// Create writes the encrypted record before returning. Operation replay is
// rejected, including after commit or discard, while its tombstone is retained.
func (s *FilePendingStore) Create(binding PendingBinding, flow, kind, username, password string, lifetime time.Duration) (PendingMetadata, error) {
	var result PendingMetadata
	if lifetime <= 0 {
		return result, ErrPendingUnavailable
	}
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		return result, ErrPendingUnavailable
	}
	timeNow := s.now()
	record := PendingRecord{PendingMetadata: PendingMetadata{ID: hex.EncodeToString(token[:]), Binding: binding, Flow: flow, Kind: kind, CreatedAt: timeNow.UnixMilli(), ExpiresAt: timeNow.Add(lifetime).UnixMilli(), State: "pending", Validated: kind == "captured"}, Username: username, Password: password}
	if err := validatePending(record); err != nil {
		return result, err
	}
	err := s.transaction(true, func(records map[string]PendingRecord) error {
		for _, existing := range records {
			if existing.Binding.Principal == binding.Principal && existing.Binding.Operation.OperationID == binding.Operation.OperationID {
				return ErrPendingConflict
			}
		}
		if len(records) >= 128 {
			return ErrPendingUnavailable
		}
		records[record.ID] = record
		result = record.PendingMetadata
		return nil
	})
	return result, err
}

func (s *FilePendingStore) Get(id string) (PendingRecord, error) {
	var result PendingRecord
	err := s.transaction(false, func(records map[string]PendingRecord) error {
		record, ok := records[id]
		if !ok {
			return ErrPendingUnavailable
		}
		if s.now().UnixMilli() >= record.ExpiresAt {
			return ErrPendingExpired
		}
		result = record
		return nil
	})
	return result, err
}

func (s *FilePendingStore) change(id string, fn func(*PendingRecord) error) error {
	return s.transaction(true, func(records map[string]PendingRecord) error {
		record, ok := records[id]
		if !ok {
			return ErrPendingUnavailable
		}
		if s.now().UnixMilli() >= record.ExpiresAt {
			return ErrPendingExpired
		}
		if err := fn(&record); err != nil {
			return err
		}
		if err := validatePending(record); err != nil {
			return err
		}
		records[id] = record
		return nil
	})
}

// Prune follows the configured expiry, including abandoned generated records.
// Call from the authenticated host lifecycle; it emits no record contents.
func (s *FilePendingStore) Prune() error {
	return s.transaction(true, func(records map[string]PendingRecord) error {
		for id, record := range records {
			if s.now().UnixMilli() >= record.ExpiresAt {
				delete(records, id)
			}
		}
		return nil
	})
}

// List returns only metadata, scoped to the authenticated principal and private
// context. Recovery of a value is a separate explicit host-approved operation.
func (s *FilePendingStore) List(principal Principal, private bool) ([]PendingMetadata, error) {
	result := []PendingMetadata{}
	err := s.transaction(false, func(records map[string]PendingRecord) error {
		for _, record := range records {
			if record.Binding.Principal == principal && record.Binding.Context.PrivateContext == private && record.ExpiresAt > s.now().UnixMilli() && record.State != "discarded" && record.State != "committed" {
				result = append(result, record.PendingMetadata)
			}
		}
		return nil
	})
	return result, err
}
