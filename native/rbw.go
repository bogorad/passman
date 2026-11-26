package broker

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"syscall"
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

	// Origin-count index for native-count; see count.go.
	rebuild         sync.Mutex
	imu             sync.Mutex
	index           *originIndex
	indexGeneration uint64
}

var rbwID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type rbwEntry struct {
	ID     string   `json:"id"`
	Name   *string  `json:"name"`
	User   *string  `json:"user"`
	Folder *string  `json:"folder"`
	URIs   []string `json:"uris"`
	Type   *string  `json:"type"`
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
	r.imu.Lock()
	r.index = nil
	r.indexGeneration++
	r.imu.Unlock()
}

// Ready reports whether rbw is unlocked: `rbw unlocked` exits zero.
func (r *RBWBackend) Ready(ctx context.Context) bool {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return false
	}
	defer cancel()
	_, err = r.Command.Run(guard, []string{"unlocked"}, nil, 4096)
	return err == nil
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
func (r *RBWBackend) Matches(ctx context.Context, origin string) ([]Item, error) {
	if !ValidOrigin(origin) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.Command.Run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	revision, err := r.cacheRevision()
	if err != nil {
		return nil, err
	}
	data, err := r.Command.Run(guard, []string{"list", "--raw"}, nil, 2_000_000)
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
	items := []Item{}
	seen := map[string]bool{}
	for _, entry := range entries {
		if !rbwID.MatchString(entry.ID) || seen[entry.ID] {
			return nil, errInvalid
		}
		seen[entry.ID] = true
		if entry.Type == nil || *entry.Type != "Login" || entry.Name == nil {
			continue
		}
		match := false
		for _, uri := range entry.URIs {
			u, err := url.Parse(uri)
			if err != nil || u.User != nil {
				continue
			}
			candidate := u.Scheme + "://" + u.Host
			if ValidOrigin(candidate) && candidate == origin {
				match = true
				break
			}
		}
		if !match {
			continue
		}
		// A bad name hides only this item; it does not fail the whole list.
		label := itemName(entry)
		if !validText(label, 512) {
			continue
		}
		encoded, _ := json.Marshal(entry)
		digest := sha256.Sum256(append(encoded, []byte(revision)...))
		clear(encoded)
		items = append(items, Item{ID: entry.ID, Label: label, Origin: origin, Revision: hex.EncodeToString(digest[:])})
	}
	current, err := r.cacheRevision()
	if err != nil || current != revision {
		return nil, fmt.Errorf("backend-changed")
	}
	return items, nil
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
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	values := map[string]string{}
	for _, source := range sources {
		if _, err = r.Command.Run(guard, []string{"unlocked"}, nil, 4096); err != nil {
			clear(values)
			return nil, err
		}
		data, err := r.Command.Run(guard, []string{"get", "--field=" + fields[source], "--", id}, nil, 4097)
		if err != nil {
			clear(values)
			return nil, err
		}
		// rbw prints exactly one terminal LF. Remove only that protocol byte;
		// whitespace that belongs to the saved value is never trimmed.
		if len(data) == 0 || data[len(data)-1] != '\n' {
			clear(data)
			clear(values)
			return nil, errInvalid
		}
		data = data[:len(data)-1]
		if len(data) == 0 || len(data) > 4096 || bytes.ContainsRune(data, 0) {
			clear(data)
			clear(values)
			return nil, errInvalid
		}
		values[source] = string(data)
		clear(data)
	}
	if guard.Err() != nil {
		clear(values)
		return nil, guard.Err()
	}
	return values, nil
}

const (
	explorerMaxURIs     = 16
	explorerMaxURIBytes = 1024
	explorerMaxItemJSON = 16 * 1024
)

// List returns the Login items for the vault explorer from `rbw list --raw`.
// The output holds no password. An item with a bad name is skipped; a bad
// user, folder or URI is dropped from that item only.
func (r *RBWBackend) List(ctx context.Context) ([]ExplorerItem, error) {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err := r.Command.Run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.Command.Run(guard, []string{"list", "--raw"}, nil, 8_000_000)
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
		if entry.Type == nil || *entry.Type != "Login" || entry.Name == nil || !validText(itemName(entry), 512) {
			continue
		}
		item := ExplorerItem{ID: entry.ID, Name: itemName(entry), URIs: []string{}}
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
// clears. It checks rbw is unlocked first and never trims the value.
func (r *RBWBackend) Password(ctx context.Context, id string) ([]byte, error) {
	if !rbwID.MatchString(id) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.Command.Run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.Command.Run(guard, []string{"get", "--field=password", "--", id}, nil, 4097)
	if err != nil {
		return nil, err
	}
	if len(data) == 0 || data[len(data)-1] != '\n' {
		clear(data)
		return nil, errInvalid
	}
	data = data[:len(data)-1]
	if len(data) == 0 || len(data) > 4096 || bytes.ContainsRune(data, 0) || !utf8.Valid(data) {
		clear(data)
		return nil, errInvalid
	}
	if guard.Err() != nil {
		clear(data)
		return nil, guard.Err()
	}
	return data, nil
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
