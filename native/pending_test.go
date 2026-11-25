package broker

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func pendingTestBinding() PendingBinding {
	document := "synthetic-document"
	return PendingBinding{Principal: Principal{Room: "internet", Profile: "synthetic-profile", ExtensionOrigin: "chrome-extension://synthetic-installation/"},
		Context:   BrowserContext{DocumentIdentity: DocumentIdentity{DocumentID: &document, RegisteredNonce: "synthetic-nonce", NavigationEpoch: 1, TopOrigin: "https://example.test", FrameOrigin: "https://example.test"}, TabID: 1, FrameID: 0},
		Operation: OperationIdentity{OperationID: "synthetic-operation", PlanDigest: "synthetic-digest"}, ItemID: "synthetic-account", ItemRevision: "1"}
}

func pendingTestStore(t *testing.T) (*FilePendingStore, string, []byte) {
	t.Helper()
	directory := t.TempDir()
	// The test harness chooses TempDir child permissions. The production store
	// requires an explicitly owner-only parent, independent of the host umask.
	if err := os.Chmod(directory, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(directory, "pending.enc")
	key := bytes.Repeat([]byte{0x42}, 32) // Synthetic fixture key; never a deployed key.
	store, err := NewFilePendingStore(path, key, func() time.Time { return time.Unix(1000, 0) })
	if err != nil {
		t.Fatal(err)
	}
	return store, path, key
}

func TestPendingEncryptedRestartAndScope(t *testing.T) {
	store, path, key := pendingTestStore(t)
	binding := pendingTestBinding()
	metadata, err := store.Create(binding, "password-change", "generated", "synthetic-username", "Synthetic-Only-Value", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, plaintext := range []string{"Synthetic-Only-Value", "synthetic-username", "synthetic-account", "https://example.test"} {
		if bytes.Contains(data, []byte(plaintext)) {
			t.Fatal("plaintext in pending file")
		}
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("pending file must be owner-only")
	}
	restarted, err := NewFilePendingStore(path, key, store.now)
	if err != nil {
		t.Fatal(err)
	}
	record, err := restarted.Get(metadata.ID)
	if err != nil {
		t.Fatal(err)
	}
	if record.Password != "Synthetic-Only-Value" || !samePendingBinding(record.Binding, binding) {
		t.Fatal("restart did not restore exact candidate")
	}
	rows, err := restarted.List(binding.Principal, false)
	if err != nil || len(rows) != 1 {
		t.Fatal("expected one scoped pending")
	}
	other := binding.Principal
	other.Room = "developer"
	rows, err = restarted.List(other, false)
	if err != nil || len(rows) != 0 {
		t.Fatal("room scope crossed")
	}
	rows, err = restarted.List(binding.Principal, true)
	if err != nil || len(rows) != 0 {
		t.Fatal("private context crossed")
	}
}

func TestPendingWrongKeyAndTamperDoNotResetStore(t *testing.T) {
	store, path, _ := pendingTestStore(t)
	metadata, err := store.Create(pendingTestBinding(), "login", "captured", "", "Synthetic-Only-Value", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bad, err := NewFilePendingStore(path, bytes.Repeat([]byte{0x24}, 32), store.now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = bad.Get(metadata.ID); !errors.Is(err, ErrPendingUnavailable) {
		t.Fatal("wrong key accepted")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	data[len(data)-1] ^= 1
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Get(metadata.ID); !errors.Is(err, ErrPendingUnavailable) {
		t.Fatal("modified ciphertext accepted")
	}
	binding := pendingTestBinding()
	binding.Operation.OperationID = "new-operation"
	if _, err = store.Create(binding, "login", "captured", "", "Another-Synthetic-Value", time.Hour); !errors.Is(err, ErrPendingUnavailable) {
		t.Fatal("corruption was silently reset")
	}
}

func TestPendingRejectsInsecurePathsAndKeys(t *testing.T) {
	store, path, key := pendingTestStore(t)
	if _, err := NewFilePendingStore(path, key[:16], store.now); err == nil {
		t.Fatal("short key accepted")
	}
	if _, err := NewFilePendingStore("relative", key, store.now); err == nil {
		t.Fatal("relative path accepted")
	}
	if err := os.Chmod(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Create(pendingTestBinding(), "login", "captured", "", "Synthetic-Value", time.Hour); err == nil {
		t.Fatal("open directory accepted")
	}
	if err := os.Chmod(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(filepath.Dir(path), "target")
	if err := os.WriteFile(target, []byte("not a pending store"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get("unknown"); err == nil {
		t.Fatal("symlink accepted")
	}
}

func TestPendingReplayAndIndependentStoreSerialization(t *testing.T) {
	store, path, key := pendingTestStore(t)
	second, err := NewFilePendingStore(path, key, store.now)
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	var workers sync.WaitGroup
	for _, candidate := range []*FilePendingStore{store, second} {
		workers.Add(1)
		go func(s *FilePendingStore) {
			defer workers.Done()
			_, err := s.Create(pendingTestBinding(), "login", "captured", "", "Synthetic-Value", time.Hour)
			results <- err
		}(candidate)
	}
	workers.Wait()
	close(results)
	success, conflict := 0, 0
	for err := range results {
		if err == nil {
			success++
		} else if errors.Is(err, ErrPendingConflict) {
			conflict++
		} else {
			t.Fatal(err)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatal("concurrent operation replay was not rejected")
	}
}

func TestPendingExpiryAndDiscardTombstone(t *testing.T) {
	store, path, key := pendingTestStore(t)
	metadata, err := store.Create(pendingTestBinding(), "login", "captured", "", "Synthetic-Value", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.change(metadata.ID, func(record *PendingRecord) error {
		record.State = "discarded"
		record.Username = ""
		record.Password = ""
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Create(pendingTestBinding(), "login", "captured", "", "Synthetic-Value", time.Second); !errors.Is(err, ErrPendingConflict) {
		t.Fatal("discarded operation replay accepted")
	}
	expired, err := NewFilePendingStore(path, key, func() time.Time { return time.Unix(1002, 0) })
	if err != nil {
		t.Fatal(err)
	}
	if _, err = expired.Get(metadata.ID); !errors.Is(err, ErrPendingExpired) {
		t.Fatal("expired pending returned")
	}
	if err = expired.Prune(); err != nil {
		t.Fatal(err)
	}
	if _, err = expired.Get(metadata.ID); !errors.Is(err, ErrPendingUnavailable) {
		t.Fatal("expired pending remained after prune")
	}
}

func TestPendingBindingAndRecordValidation(t *testing.T) {
	store, _, _ := pendingTestStore(t)
	for _, mutate := range []func(*PendingBinding){
		func(b *PendingBinding) { b.Principal.Room = "corporate" },
		func(b *PendingBinding) { b.Context.FrameOrigin = "https://example.test/path" },
		func(b *PendingBinding) { b.ItemID = "" },
		func(b *PendingBinding) { b.ItemRevision = "" },
	} {
		binding := pendingTestBinding()
		mutate(&binding)
		if _, err := store.Create(binding, "login", "captured", "", "Synthetic-Value", time.Hour); err == nil {
			t.Fatal("invalid binding accepted")
		}
	}
	if _, err := store.Create(pendingTestBinding(), "otp-challenge", "captured", "", "012345", time.Hour); err == nil {
		t.Fatal("OTP pending accepted")
	}
}

func TestPendingOversizedEscapedSnapshotPreservesExistingRecords(t *testing.T) {
	store, path, _ := pendingTestStore(t)
	first, err := store.Create(pendingTestBinding(), "login", "captured", "", "Synthetic-Original", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	rejected := false
	for index := 0; index < 128; index++ {
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		binding := pendingTestBinding()
		binding.Operation.OperationID = "escaped-" + strconv.Itoa(index)
		_, err = store.Create(binding, "login", "captured", strings.Repeat("<", 4096), strings.Repeat("\x01", 4096), time.Hour)
		if err != nil {
			after, readErr := os.ReadFile(path)
			if readErr != nil || !bytes.Equal(before, after) {
				t.Fatal("oversized update replaced good snapshot")
			}
			rejected = true
			break
		}
	}
	if !rejected {
		t.Fatal("snapshot limit was not enforced")
	}
	record, err := store.Get(first.ID)
	if err != nil || record.Password != "Synthetic-Original" {
		t.Fatal("existing recovery record was lost")
	}
}
