// passsman-pin sets, checks, and reports the vault PIN verifier.
//
//	passsman-pin set --store <abs path> [--rbw <abs path>]
//	passsman-pin verify [account] --store <abs path>
//	passsman-pin status --store <abs path>
//
// The store holds only a salted scrypt hash. The PIN is never printed or logged.
package main

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/crypto/scrypt"
	"golang.org/x/term"
)

const (
	exitMatch   = 0
	exitNoMatch = 1
	exitError   = 2

	pinLength = 6
	saltBytes = 16
	keyBytes  = 32
	scryptN   = 1 << 17
	scryptR   = 8
	scryptP   = 1
	maxStore  = 4096
)

type record struct {
	V    int    `json:"v"`
	Alg  string `json:"alg"`
	N    int    `json:"n"`
	R    int    `json:"r"`
	P    int    `json:"p"`
	Salt string `json:"salt"`
	Hash string `json:"hash"`
}

// deps holds the parts that need a terminal or rbw. Tests replace them.
type deps struct {
	readPIN     func(prompt string) ([]byte, error)
	rbwUnlocked func(rbwPath string) error
	lookPath    func(name string) (string, error)
}

func realDeps() deps {
	return deps{readPIN: readTTY, rbwUnlocked: rbwUnlocked, lookPath: exec.LookPath}
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr, realDeps()))
}

func fail(stderr io.Writer, msg string) int {
	fmt.Fprintln(stderr, "passsman-pin: "+msg)
	return exitError
}

type options struct {
	store      string
	rbw        string
	positional []string
}

func parseArgs(args []string) (options, error) {
	var o options
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--store" || a == "--rbw":
			if i+1 >= len(args) {
				return o, errors.New("missing value for " + a)
			}
			i++
			if a == "--store" {
				o.store = args[i]
			} else {
				o.rbw = args[i]
			}
		case len(a) > 8 && a[:8] == "--store=":
			o.store = a[8:]
		case len(a) > 6 && a[:6] == "--rbw=":
			o.rbw = a[6:]
		case len(a) > 0 && a[0] == '-':
			return o, errors.New("unknown option")
		default:
			o.positional = append(o.positional, a)
		}
	}
	if !filepath.IsAbs(o.store) || filepath.Clean(o.store) != o.store {
		return o, errors.New("--store must be a clean absolute path")
	}
	return o, nil
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer, d deps) int {
	if len(args) == 0 {
		return fail(stderr, "usage: passsman-pin set|verify|status --store <abs path>")
	}
	o, err := parseArgs(args[1:])
	if err != nil {
		return fail(stderr, err.Error())
	}
	switch args[0] {
	case "set":
		if len(o.positional) != 0 {
			return fail(stderr, "unexpected argument")
		}
		return cmdSet(o, stderr, d)
	case "verify":
		if len(o.positional) > 1 || o.rbw != "" {
			return fail(stderr, "usage: passsman-pin verify [account] --store <abs path>")
		}
		return cmdVerify(o, stdin, stderr)
	case "status":
		if len(o.positional) != 0 || o.rbw != "" {
			return fail(stderr, "unexpected argument")
		}
		return cmdStatus(o, stdout, stderr)
	}
	return fail(stderr, "unknown command")
}

func validPIN(pin []byte) bool {
	if len(pin) != pinLength {
		return false
	}
	for _, c := range pin {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

func derive(pin, salt []byte, n, r, p int) ([]byte, error) {
	return scrypt.Key(pin, salt, n, r, p, keyBytes)
}

func cmdSet(o options, stderr io.Writer, d deps) int {
	rbwPath := o.rbw
	if rbwPath == "" {
		found, err := d.lookPath("rbw")
		if err != nil {
			return fail(stderr, "rbw not found in PATH")
		}
		rbwPath = found
	}
	if !filepath.IsAbs(rbwPath) {
		return fail(stderr, "rbw path must be absolute")
	}
	if err := d.rbwUnlocked(rbwPath); err != nil {
		return fail(stderr, "rbw is locked or unavailable; unlock rbw first")
	}
	if err := checkTarget(o.store); err != nil {
		return fail(stderr, err.Error())
	}
	first, err := d.readPIN("New vault PIN (6 digits): ")
	if err != nil {
		return fail(stderr, err.Error())
	}
	defer clear(first)
	if !validPIN(first) {
		return fail(stderr, "PIN must be exactly 6 digits")
	}
	second, err := d.readPIN("Repeat vault PIN: ")
	if err != nil {
		return fail(stderr, err.Error())
	}
	defer clear(second)
	if subtle.ConstantTimeCompare(first, second) != 1 {
		return fail(stderr, "PINs do not match")
	}
	salt := make([]byte, saltBytes)
	if _, err = rand.Read(salt); err != nil {
		return fail(stderr, "no random data")
	}
	key, err := derive(first, salt, scryptN, scryptR, scryptP)
	if err != nil {
		return fail(stderr, "hash failed")
	}
	defer clear(key)
	rec := record{V: 1, Alg: "scrypt", N: scryptN, R: scryptR, P: scryptP,
		Salt: base64.StdEncoding.EncodeToString(salt), Hash: base64.StdEncoding.EncodeToString(key)}
	if err = writeStore(o.store, rec); err != nil {
		return fail(stderr, "cannot write store: "+err.Error())
	}
	return exitMatch
}

// checkTarget checks the parent directory and the target. It makes a missing
// parent with mode 0700.
func checkTarget(store string) error {
	dir := filepath.Dir(store)
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		if err = os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		info, err = os.Lstat(dir)
	}
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || stat.Uid != uint32(os.Geteuid()) {
		return errors.New("store parent is not a directory owned by you")
	}
	if info.Mode().Perm() != 0700 {
		return errors.New("store parent mode must be 0700")
	}
	target, err := os.Lstat(store)
	if err == nil {
		if target.Mode()&os.ModeSymlink != 0 {
			return errors.New("store is a symlink")
		}
		if !target.Mode().IsRegular() {
			return errors.New("store is not a regular file")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func writeStore(store string, rec record) error {
	if err := checkTarget(store); err != nil {
		return err
	}
	data, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	dir := filepath.Dir(store)
	file, err := os.CreateTemp(dir, ".pin-")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if err = file.Chmod(0600); err == nil {
		_, err = file.Write(data)
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(name, store); err != nil {
		return err
	}
	dh, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer dh.Close()
	return dh.Sync()
}

var errMissing = errors.New("store missing")

func loadStore(store string) (rec record, salt, hash []byte, err error) {
	fd, err := syscall.Open(store, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return rec, nil, nil, errMissing
		}
		return rec, nil, nil, errors.New("cannot open store")
	}
	file := os.NewFile(uintptr(fd), store)
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxStore+1))
	if err != nil || len(data) > maxStore {
		return rec, nil, nil, errors.New("bad store")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err = dec.Decode(&rec); err != nil {
		return rec, nil, nil, errors.New("corrupt store")
	}
	salt, e1 := base64.StdEncoding.DecodeString(rec.Salt)
	hash, e2 := base64.StdEncoding.DecodeString(rec.Hash)
	n := rec.N
	if rec.V != 1 || rec.Alg != "scrypt" || e1 != nil || e2 != nil || len(salt) != saltBytes || len(hash) != keyBytes ||
		n < 1<<14 || n > 1<<20 || n&(n-1) != 0 || rec.R < 1 || rec.R > 16 || rec.P < 1 || rec.P > 4 {
		return rec, nil, nil, errors.New("corrupt store")
	}
	return rec, salt, hash, nil
}

func cmdVerify(o options, stdin io.Reader, stderr io.Writer) int {
	buf, err := io.ReadAll(io.LimitReader(stdin, 8))
	defer clear(buf)
	if err != nil {
		return fail(stderr, "cannot read PIN")
	}
	if len(buf) == pinLength+1 && buf[pinLength] == '\n' {
		buf = buf[:pinLength]
	}
	if !validPIN(buf) {
		return fail(stderr, "bad PIN input")
	}
	rec, salt, hash, err := loadStore(o.store)
	if err != nil {
		return fail(stderr, err.Error())
	}
	key, err := derive(buf, salt, rec.N, rec.R, rec.P)
	if err != nil {
		return fail(stderr, "hash failed")
	}
	defer clear(key)
	if subtle.ConstantTimeCompare(key, hash) == 1 {
		return exitMatch
	}
	return exitNoMatch
}

func cmdStatus(o options, stdout, stderr io.Writer) int {
	_, _, _, err := loadStore(o.store)
	switch {
	case err == nil:
		fmt.Fprintln(stdout, "set")
		return exitMatch
	case errors.Is(err, errMissing):
		fmt.Fprintln(stdout, "unset")
		return exitMatch
	}
	return fail(stderr, err.Error())
}

func rbwUnlocked(path string) error {
	cmd := exec.Command(path, "unlocked")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	return cmd.Run()
}

func readTTY(prompt string) ([]byte, error) {
	tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return nil, errors.New("no terminal; run this command in a terminal")
	}
	defer tty.Close()
	fmt.Fprint(tty, prompt)
	pin, err := term.ReadPassword(int(tty.Fd()))
	fmt.Fprintln(tty)
	if err != nil {
		clear(pin)
		return nil, errors.New("cannot read PIN from terminal")
	}
	return pin, nil
}
