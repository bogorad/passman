package broker

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAttemptStateSurvivesBrokerRestart(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	r := setup(t)
	file := FileAttempts{Path: filepath.Join(dir, "attempts.json")}
	r.b.config.Attempts = file
	r.pin.allow = false
	if out := r.s.Handle(context.Background(), request("native-unlock")); out.Code != "denied" {
		t.Fatalf("first attempt: %s", out.Code)
	}
	b, err := New(r.b.config, r.backend, r.pin, r.approval)
	if err != nil {
		t.Fatal(err)
	}
	s, err := b.NewSession(Principal{Room: "internet", ExtensionOrigin: extension, Profile: "replacement-process"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(context.Background(), request("native-associate"))
	if out := s.Handle(context.Background(), request("native-unlock")); out.Code != "rate-limited" {
		t.Fatal("restart bypassed delay")
	}
	if r.pin.prompts != 1 {
		t.Fatal("restart invoked verifier")
	}
	r.clock.add(time.Second)
	if out := s.Handle(context.Background(), request("native-unlock")); out.Code != "denied" {
		t.Fatal("next attempt")
	}
	state, err := file.Load()
	if err != nil || state.Failures != 2 {
		t.Fatal("escalation not persisted")
	}
}
func TestAttemptFilePermissionsCorruptionAndSymlink(t *testing.T) {
	dir := t.TempDir()
	file := FileAttempts{Path: filepath.Join(dir, "attempts")}
	want := AttemptState{Failures: 3, NextAttempt: 1000}
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := file.Save(want); err != nil {
		t.Fatal(err)
	}
	got, err := file.Load()
	if err != nil || got != want {
		t.Fatal("roundtrip")
	}
	info, err := os.Stat(file.Path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("wrong file mode")
	}
	if err := os.Chmod(file.Path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := file.Load(); err == nil {
		t.Fatal("permissive counter accepted")
	}
	if err := os.Chmod(file.Path, 0600); err != nil {
		t.Fatal(err)
	}
	for _, data := range []string{`{}`, `{"failures":-1,"nextAttempt":0}`, `{"failures":1,"nextAttempt":1,"failures":0}`, `{"failures":1,"nextAttempt":0,"extra":true}`, `truncated`} {
		if err := os.WriteFile(file.Path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := file.Load(); err == nil {
			t.Fatalf("corrupt state accepted: %s", data)
		}
	}
	if err := os.Remove(file.Path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(dir, "elsewhere"), file.Path); err != nil {
		t.Fatal(err)
	}
	if _, err := file.Load(); err == nil {
		t.Fatal("symlink accepted")
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := file.Save(want); err == nil {
		t.Fatal("public counter directory accepted")
	}
}

type failedAttemptStore struct{}

func (failedAttemptStore) Load() (AttemptState, error) { return AttemptState{}, nil }
func (failedAttemptStore) Save(AttemptState) error     { return errors.New("disk unavailable") }
func TestAttemptWriteFailurePreventsVerifier(t *testing.T) {
	r := setup(t)
	r.b.config.Attempts = failedAttemptStore{}
	if out := r.s.Handle(context.Background(), request("native-unlock")); out.Code != "unavailable" {
		t.Fatal("counter failure ignored")
	}
	if r.pin.prompts != 0 {
		t.Fatal("verifier ran before persistence")
	}
}
func TestPINStoreMetadataRevokesWithoutCopyingVerifier(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("installed PIN store is root-owned; exercise on HPE root test lane")
	}
	dir := filepath.Join(t.TempDir(), ".hp-elite")
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(dir, "screen-unlock-pin")
	if err := os.WriteFile(store, []byte("synthetic non-verifier"), 0600); err != nil {
		t.Fatal(err)
	}
	pin := HelperPIN{StorePath: store}
	before, err := pin.Version(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	newStore := filepath.Join(dir, "replacement")
	if err := os.WriteFile(newStore, []byte("synthetic replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(newStore, store); err != nil {
		t.Fatal(err)
	}
	after, err := pin.Version(context.Background())
	if err != nil || before == after {
		t.Fatal("atomic replacement not detected")
	}
	if err := os.Remove(store); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("replacement", store); err != nil {
		t.Fatal(err)
	}
	if _, err := pin.Version(context.Background()); err == nil {
		t.Fatal("symlink accepted")
	}
}
