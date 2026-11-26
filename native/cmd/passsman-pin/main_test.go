package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	broker "passsman/native"
)

func fakeDeps(unlocked bool, pins ...string) deps {
	i := 0
	return deps{
		readPIN: func(string) ([]byte, error) {
			if i >= len(pins) {
				return nil, errors.New("no more input")
			}
			p := []byte(pins[i])
			i++
			return p, nil
		},
		rbwUnlocked: func(string) error {
			if unlocked {
				return nil
			}
			return errors.New("locked")
		},
		lookPath: func(string) (string, error) { return "/usr/bin/rbw", nil },
	}
}

func newStore(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "pin")
	return filepath.Join(dir, "store")
}

func doSet(store string, d deps) (int, string) {
	var errOut bytes.Buffer
	code := run([]string{"set", "--store", store}, strings.NewReader(""), &bytes.Buffer{}, &errOut, d)
	return code, errOut.String()
}

func doVerify(store, input string, extra ...string) (int, string, string) {
	var out, errOut bytes.Buffer
	args := append([]string{"verify"}, extra...)
	args = append(args, "--store", store)
	code := run(args, strings.NewReader(input), &out, &errOut, deps{})
	return code, out.String(), errOut.String()
}

func TestSetThenVerify(t *testing.T) {
	store := newStore(t)
	if code, msg := doSet(store, fakeDeps(true, "123456", "123456")); code != 0 {
		t.Fatal(code, msg)
	}
	if code, out, _ := doVerify(store, "123456"); code != 0 || out != "" {
		t.Fatal("match", code, out)
	}
	if code, _, _ := doVerify(store, "123456\n", "acct"); code != 0 {
		t.Fatal("newline and account", code)
	}
	if code, out, errOut := doVerify(store, "654321"); code != 1 || out != "" || errOut != "" {
		t.Fatal("wrong pin", code, out, errOut)
	}
	info, err := os.Stat(store)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("mode", err)
	}
	dirInfo, _ := os.Stat(filepath.Dir(store))
	if dirInfo.Mode().Perm() != 0700 {
		t.Fatal("parent mode")
	}
	var out bytes.Buffer
	if code := run([]string{"status", "--store", store}, nil, &out, &bytes.Buffer{}, deps{}); code != 0 || out.String() != "set\n" {
		t.Fatal("status", code, out.String())
	}
}

func TestStatusUnset(t *testing.T) {
	var out bytes.Buffer
	if code := run([]string{"status", "--store", newStore(t)}, nil, &out, &bytes.Buffer{}, deps{}); code != 0 || out.String() != "unset\n" {
		t.Fatal("status", code, out.String())
	}
}

func TestVerifyErrorsExitTwo(t *testing.T) {
	store := newStore(t)
	if code, out, _ := doVerify(store, "123456"); code != 2 || out != "" {
		t.Fatal("missing store", code)
	}
	if code, msg := doSet(store, fakeDeps(true, "123456", "123456")); code != 0 {
		t.Fatal(msg)
	}
	for _, in := range []string{"12345", "1234567", "abcdef", "", "123456\n\n", "123456789"} {
		if code, _, _ := doVerify(store, in); code != 2 {
			t.Fatalf("input %q gave %d", in, code)
		}
	}
	if err := os.WriteFile(store, []byte("{not json"), 0600); err != nil {
		t.Fatal(err)
	}
	if code, out, errOut := doVerify(store, "123456"); code != 2 || out != "" || errOut == "" {
		t.Fatal("corrupt store", code)
	}
	if err := os.WriteFile(store, []byte(`{"v":2,"alg":"scrypt","n":131072,"r":8,"p":1,"salt":"AAAAAAAAAAAAAAAAAAAAAA==","hash":"AAAA"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if code, _, _ := doVerify(store, "123456"); code != 2 {
		t.Fatal("bad version", code)
	}
}

func TestSetRejectsBadPINs(t *testing.T) {
	for _, bad := range []string{"12345", "1234567", "abcdef", "12345a", ""} {
		store := newStore(t)
		if code, _ := doSet(store, fakeDeps(true, bad, bad)); code != 2 {
			t.Fatalf("%q accepted", bad)
		}
		if _, err := os.Lstat(store); err == nil {
			t.Fatal("store written")
		}
	}
}

func TestSetMismatchRefused(t *testing.T) {
	store := newStore(t)
	if code, _ := doSet(store, fakeDeps(true, "123456", "123457")); code != 2 {
		t.Fatal("mismatch accepted")
	}
	if _, err := os.Lstat(store); err == nil {
		t.Fatal("store written")
	}
}

func TestSetNeedsUnlockedRBW(t *testing.T) {
	store := newStore(t)
	if code, _ := doSet(store, fakeDeps(false, "123456", "123456")); code != 2 {
		t.Fatal("locked rbw allowed set")
	}
	if _, err := os.Lstat(store); err == nil {
		t.Fatal("store written")
	}
}

func TestSetNoTTYFails(t *testing.T) {
	d := fakeDeps(true)
	if code, msg := doSet(newStore(t), d); code != 2 || msg == "" {
		t.Fatal("no input accepted")
	}
}

func TestSetReplacesAtomically(t *testing.T) {
	store := newStore(t)
	if code, msg := doSet(store, fakeDeps(true, "111111", "111111")); code != 0 {
		t.Fatal(msg)
	}
	before, _ := os.Stat(store)
	if code, msg := doSet(store, fakeDeps(true, "222222", "222222")); code != 0 {
		t.Fatal(msg)
	}
	after, _ := os.Stat(store)
	if os.SameFile(before, after) {
		t.Fatal("file not replaced by rename")
	}
	if after.Mode().Perm() != 0600 {
		t.Fatal("mode")
	}
	if code, _, _ := doVerify(store, "111111"); code != 1 {
		t.Fatal("old PIN still works")
	}
	if code, _, _ := doVerify(store, "222222"); code != 0 {
		t.Fatal("new PIN fails")
	}
	entries, _ := os.ReadDir(filepath.Dir(store))
	if len(entries) != 1 {
		t.Fatal("temp file left behind")
	}
}

func TestSetRefusesSymlinkTarget(t *testing.T) {
	store := newStore(t)
	if err := os.MkdirAll(filepath.Dir(store), 0700); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(filepath.Dir(store), "other")
	if err := os.WriteFile(other, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, store); err != nil {
		t.Fatal(err)
	}
	if code, _ := doSet(store, fakeDeps(true, "123456", "123456")); code != 2 {
		t.Fatal("symlink target allowed")
	}
	if data, _ := os.ReadFile(other); string(data) != "x" {
		t.Fatal("symlink target changed")
	}
	if code, _, _ := doVerify(store, "123456"); code != 2 {
		t.Fatal("verify followed symlink")
	}
}

func TestSetRefusesBadParent(t *testing.T) {
	store := newStore(t)
	if err := os.MkdirAll(filepath.Dir(store), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(store), 0755); err != nil {
		t.Fatal(err)
	}
	if code, _ := doSet(store, fakeDeps(true, "123456", "123456")); code != 2 {
		t.Fatal("open parent accepted")
	}
}

func TestRelativeStoreRefused(t *testing.T) {
	var errOut bytes.Buffer
	if code := run([]string{"status", "--store", "rel/store"}, nil, &bytes.Buffer{}, &errOut, deps{}); code != 2 {
		t.Fatal("relative store accepted")
	}
}

// The real broker adapter must work with the built helper.
func TestBrokerVaultPINAgainstBuiltHelper(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "passsman-pin")
	build := exec.Command("go", "build", "-o", bin, ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	store := newStore(t)
	if code, msg := doSet(store, fakeDeps(true, "123456", "123456")); code != 0 {
		t.Fatal(msg)
	}
	pin := broker.VaultPIN{
		Command:   broker.Command{Path: bin, Environment: []string{"PATH=/usr/bin"}},
		Account:   "acct",
		StorePath: store,
	}
	ctx := context.Background()
	if ok, err := pin.Verify(ctx, []byte("123456")); err != nil || !ok {
		t.Fatal("right PIN", ok, err)
	}
	if ok, err := pin.Verify(ctx, []byte("654321")); err != nil || ok {
		t.Fatal("wrong PIN", ok, err)
	}
	if _, err := pin.Version(ctx); err != nil {
		t.Fatal("store version", err)
	}
	pin.StorePath = filepath.Join(filepath.Dir(store), "missing")
	if ok, err := pin.Verify(ctx, []byte("123456")); err == nil || ok {
		t.Fatal("missing store must be an error", ok, err)
	}
	noAccount := pin
	noAccount.Account = ""
	noAccount.StorePath = store
	if ok, err := noAccount.Verify(ctx, []byte("123456")); err != nil || !ok {
		t.Fatal("no account", ok, err)
	}
}
