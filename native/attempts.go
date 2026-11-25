package broker

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sync"
	"syscall"
)

// AttemptState contains no PIN or verifier. Reserve a failed attempt durably
// before prompting/verifying so terminating the broker cannot reset the limit.
type AttemptState struct {
	Failures    int   `json:"failures"`
	NextAttempt int64 `json:"nextAttempt"`
}
type AttemptStore interface {
	Load() (AttemptState, error)
	Save(AttemptState) error
}

// MemoryAttempts is for explicit disposable fixtures. Host packaging must use
// FileAttempts in a protected persistent directory shared by both room endpoints.
type MemoryAttempts struct {
	mu    sync.Mutex
	state AttemptState
}

func (m *MemoryAttempts) Load() (AttemptState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state, nil
}
func (m *MemoryAttempts) Save(s AttemptState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state = s
	return nil
}

type FileAttempts struct{ Path string }

func (f FileAttempts) parent() error {
	if !filepath.IsAbs(f.Path) {
		return errInvalid
	}
	info, err := os.Lstat(filepath.Dir(f.Path))
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || info.Mode().Perm() != 0700 || stat.Uid != uint32(os.Geteuid()) {
		return errInvalid
	}
	return nil
}
func (f FileAttempts) Load() (AttemptState, error) {
	var state AttemptState
	if err := f.parent(); err != nil {
		return state, err
	}
	fd, err := syscall.Open(f.Path, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if os.IsNotExist(err) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	file := os.NewFile(uintptr(fd), f.Path)
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return state, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || stat.Uid != uint32(os.Geteuid()) || info.Size() > 1024 {
		return state, errInvalid
	}
	data, err := io.ReadAll(io.LimitReader(file, 1025))
	if err != nil {
		return state, err
	}
	if requireObject(data, "failures", "nextAttempt") != nil {
		return state, errInvalid
	}
	check := json.NewDecoder(bytes.NewReader(data))
	if checkJSON(check, 0) != nil {
		return state, errInvalid
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&state) != nil || state.Failures < 0 || state.Failures > 1_000_000 || state.NextAttempt < 0 {
		return AttemptState{}, errInvalid
	}
	if d.Decode(new(any)) != io.EOF {
		return AttemptState{}, errInvalid
	}
	return state, nil
}
func (f FileAttempts) Save(state AttemptState) error {
	if err := f.parent(); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(f.Path), ".attempt-")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if err = json.NewEncoder(file).Encode(state); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(name, f.Path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(f.Path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
