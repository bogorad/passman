package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSocketPathChecksDirectories(t *testing.T) {
	uid := uint32(os.Geteuid())
	base := t.TempDir()
	run := filepath.Join(base, "run")
	if err := os.Mkdir(run, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := socketPath(run, uid); err == nil {
		t.Fatal("missing passman directory accepted")
	}
	dir := filepath.Join(run, "passman")
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := socketPath(run, uid); err == nil {
		t.Fatal("loose passman directory accepted")
	}
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	got, err := socketPath(run, uid)
	if err != nil || got != filepath.Join(dir, "native.sock") {
		t.Fatal(got, err)
	}
	if _, err := socketPath(run, uid+1); err == nil {
		t.Fatal("wrong owner accepted")
	}
	for _, bad := range []string{"", "relative", run + "/../run"} {
		if _, err := socketPath(bad, uid); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}
