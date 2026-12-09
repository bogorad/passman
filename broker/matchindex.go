package broker

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sync"
	"time"
)

// The match index holds metadata only: the item ID, name, user name, folder,
// flags that tell if the item has TOTP, a username and a password,
// custom field names, and each saved URI with its match type. It never holds a
// password, notes, a TOTP secret, a passkey or a custom field value. It lives
// in memory. Revoke deletes it. It is valid for one cache revision.
//
// The index is built from `rbw list --raw` and one `rbw get --raw -- <id>` for
// every Login item. The broker never reads the content of the rbw
// cache file: cacheRevision only calls Lstat. Each reply of `get --raw` holds a
// password. It is decoded into rbwGetDoc, which has no field for a secret, and
// then cleared.

type indexURI struct {
	URI string    `json:"uri"`
	Set bool      `json:"set"`
	T   MatchType `json:"type"`
	re  *regexp.Regexp
}

type indexItem struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	User       string   `json:"user"`
	Folder     string   `json:"folder"`
	FieldNames []string `json:"fieldNames"`
	// HasTOTP is true when the item has a TOTP secret. Only this flag is kept.
	HasTOTP bool `json:"hasTotp"`
	// NoUsername and NoPassword are true when the saved value is null or empty.
	// Only these flags are kept.
	NoUsername bool       `json:"noUsername"`
	NoPassword bool       `json:"noPassword"`
	URIs       []indexURI `json:"uris"`
	// flagsRead is true once readItem filled the flags from `rbw get --raw`.
	// It stays out of JSON: an unread item has unknown flags, not false.
	flagsRead bool
}

// valuePresence is a bool that is true when the JSON value is a non-empty
// string. It keeps no part of the value. Only a JSON string or null is
// accepted: any other type is a format the broker does not know.
type valuePresence bool

func (p *valuePresence) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	switch {
	case bytes.Equal(trimmed, []byte("null")):
		*p = false
	case len(trimmed) >= 2 && trimmed[0] == '"':
		*p = valuePresence(!bytes.Equal(trimmed, []byte(`""`)))
	default:
		return errInvalid
	}
	return nil
}

type matchIndex struct {
	revision string
	items    []indexItem
}

// errIndexBuilding says that a lookup waited for the index build and the build
// did not finish in time. The caller may try again.
var errIndexBuilding = errors.New("index-building")

const (
	// defaultIndexWait bounds how long a lookup waits for a build.
	defaultIndexWait = 30 * time.Second
	// indexParallel is the most `rbw get --raw` calls that run at once.
	indexParallel = 4
	// warmRetry is the pause after a failed background build.
	warmRetry = 60 * time.Second
)

// indexBuild is one build, shared by every lookup that waits for it. idx and
// err are set before done is closed.
type indexBuild struct {
	revision string
	done     chan struct{}
	cancel   context.CancelFunc
	idx      *matchIndex
	err      error
}

// dropIndex deletes the index and cancels any build in flight.
func (r *RBWBackend) dropIndex() {
	r.imu.Lock()
	r.index = nil
	r.indexGeneration++
	if r.build != nil {
		r.build.cancel()
		r.build = nil
	}
	r.imu.Unlock()
}

// startBuildLocked starts a background build for this revision. The caller
// holds imu. Revoke and dropIndex cancel the build.
func (r *RBWBackend) startBuildLocked(revision string) *indexBuild {
	buildCtx, cancel, _ := r.guarded(context.Background())
	job := &indexBuild{revision: revision, done: make(chan struct{}), cancel: cancel}
	r.build = job
	generation := r.indexGeneration
	go func() {
		defer cancel()
		idx, err := r.buildIndex(buildCtx, revision)
		r.imu.Lock()
		switch {
		case r.indexGeneration != generation:
			idx, err = nil, context.Canceled
		case err == nil:
			r.index = idx
		default:
			r.buildFailed, r.buildFailedAt = revision, time.Now()
		}
		if r.build == job {
			r.build = nil
		}
		r.imu.Unlock()
		job.idx, job.err = idx, err
		close(job.done)
	}()
	return job
}

// indexFor returns the index for this cache revision. When there is none, or
// the cache changed, it starts a background build (or joins the one that runs)
// and waits for it up to IndexWait. After that it fails with errIndexBuilding;
// the build goes on and a later lookup finds the result.
func (r *RBWBackend) indexFor(ctx context.Context, revision string) (*matchIndex, error) {
	r.imu.Lock()
	if r.index != nil && r.index.revision == revision {
		idx := r.index
		r.imu.Unlock()
		return idx, nil
	}
	job := r.build
	if job == nil || job.revision != revision {
		if job != nil {
			job.cancel()
		}
		job = r.startBuildLocked(revision)
	}
	r.imu.Unlock()
	wait := r.IndexWait
	if wait <= 0 {
		wait = defaultIndexWait
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-job.done:
		return job.idx, job.err
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, errIndexBuilding
	}
}

// warm starts a background build when the vault is unlocked and no current
// index or build exists. It does nothing when WarmIndex is off, or soon after a
// failed build. It never waits.
func (r *RBWBackend) warm() {
	if !r.WarmIndex || r.CachePath == "" {
		return
	}
	revision, err := r.cacheRevision()
	if err != nil {
		return
	}
	r.imu.Lock()
	defer r.imu.Unlock()
	if (r.index != nil && r.index.revision == revision) || (r.build != nil && r.build.revision == revision) {
		return
	}
	if r.buildFailed == revision && time.Since(r.buildFailedAt) < warmRetry {
		return
	}
	if r.build != nil {
		r.build.cancel()
	}
	r.startBuildLocked(revision)
}

// startBackgroundBuild drops nothing itself: it starts a build for the current
// cache revision when none is current, and never waits. Sync uses it after
// dropping the index; warm uses it behind its WarmIndex and retry gates.
func (r *RBWBackend) startBackgroundBuild() {
	revision, err := r.cacheRevision()
	if err != nil {
		return
	}
	r.imu.Lock()
	defer r.imu.Unlock()
	if (r.index != nil && r.index.revision == revision) || (r.build != nil && r.build.revision == revision) {
		return
	}
	if r.build != nil {
		r.build.cancel()
	}
	r.startBuildLocked(revision)
}

// matching returns the Login items that match the frame, and the cache
// revision it used. frameURL is used here only. It is not logged or stored.
func (r *RBWBackend) matching(ctx context.Context, origin, frameURL string, hideEmpty bool) ([]indexItem, string, error) {
	if !ValidOrigin(origin) {
		return nil, "", errInvalid
	}
	frame, ok := parseFrameURL(frameURL, origin)
	if !ok {
		return nil, "", errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, "", err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		r.dropIndex()
		return nil, "", err
	}
	revision, err := r.cacheRevision()
	if err != nil {
		return nil, "", err
	}
	idx, err := r.indexFor(guard, revision)
	if err != nil {
		return nil, "", err
	}
	var found []indexItem
	for _, item := range idx.items {
		// Items with neither credential cannot be filled. Keep them out of
		// both the name list and the count while retaining one-sided items so
		// release can return the existing no-username or no-password result.
		if hideEmpty && item.NoUsername && item.NoPassword {
			continue
		}
		for _, u := range item.URIs {
			t := u.T
			if !u.Set {
				t = r.DefaultMatch
			}
			if uriMatches(u.URI, t, u.re, frame) {
				found = append(found, item)
				break
			}
		}
	}
	if current, err := r.cacheRevision(); err != nil || current != revision {
		return nil, "", fmt.Errorf("backend-changed")
	}
	return found, revision, nil
}

// Matches returns the Login items whose saved URIs match the frame URL by the
// match type of each URI. Item.Revision changes when the item or the cache
// changes.
func (r *RBWBackend) Matches(ctx context.Context, origin, frameURL string) ([]Item, error) {
	found, revision, err := r.matching(ctx, origin, frameURL, true)
	if err != nil {
		return nil, err
	}
	items := make([]Item, 0, len(found))
	for _, item := range found {
		encoded, _ := json.Marshal(item)
		digest := sha256.Sum256(append(encoded, []byte(revision)...))
		items = append(items, Item{ID: item.ID, Label: item.Name, Origin: origin, Revision: hex.EncodeToString(digest[:]), HasTOTP: item.HasTOTP, NoUsername: item.NoUsername, NoPassword: item.NoPassword, User: item.User})
	}
	return items, nil
}

// Count returns the number of items Matches would return.
func (r *RBWBackend) Count(ctx context.Context, origin, frameURL string) (int, error) {
	found, _, err := r.matching(ctx, origin, frameURL, true)
	return len(found), err
}

// ExplorerMatches returns IDs whose saved URIs match the transient explorer
// hint URL. The URL is used only for this request and is never retained.
func (r *RBWBackend) ExplorerMatches(ctx context.Context, frameURL string) (map[string]struct{}, error) {
	if _, ok := parseFrameURL(frameURL, ""); !ok {
		return nil, errInvalid
	}
	origin, ok := frameURLOrigin(frameURL)
	if !ok {
		return nil, errInvalid
	}
	found, _, err := r.matching(ctx, origin, frameURL, false)
	if err != nil {
		return nil, err
	}
	ids := make(map[string]struct{}, len(found))
	for _, item := range found {
		ids[item.ID] = struct{}{}
	}
	return ids, nil
}

// listEntries is the one place that reads `rbw list --raw` for the index.
func (r *RBWBackend) listEntries(ctx context.Context) ([]rbwEntry, error) {
	data, err := r.run(ctx, []string{"list", "--raw"}, nil, 8_000_000)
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
	return entries, nil
}

func (r *RBWBackend) buildIndex(ctx context.Context, revision string) (*matchIndex, error) {
	entries, err := r.listEntries(ctx)
	if err != nil {
		return nil, err
	}
	idx := &matchIndex{revision: revision}
	seen := map[string]bool{}
	for _, entry := range entries {
		if !rbwID.MatchString(entry.ID) || seen[entry.ID] {
			return nil, errInvalid
		}
		seen[entry.ID] = true
		if entry.Type == nil || *entry.Type != "Login" {
			continue
		}
		if entry.Name == nil || !validText(itemName(entry), 512) {
			continue
		}
		item := indexItem{ID: entry.ID, Name: itemName(entry), FieldNames: []string{}, URIs: []indexURI{}}
		if entry.User != nil {
			item.User = *entry.User
		}
		if entry.Folder != nil {
			item.Folder = *entry.Folder
		}
		for _, uri := range entry.URIs {
			item.URIs = append(item.URIs, indexURI{URI: uri})
		}
		idx.items = append(idx.items, item)
	}
	if err := r.fillFromGet(ctx, idx); err != nil {
		return nil, err
	}
	if current, err := r.cacheRevision(); err != nil || current != revision {
		return nil, fmt.Errorf("backend-changed")
	}
	return idx, nil
}

// setType records the match type. A regular expression is compiled once here.
func (u *indexURI) setType(t uriMatchType, def MatchType) {
	u.Set, u.T = t.set, t.t
	effective := def
	if u.Set {
		effective = u.T
	}
	if effective == MatchRegex {
		u.re = compileSavedRegex(u.URI)
	}
}

// rbwGetDoc is all that the index decodes from `rbw get --raw`. It has no
// field for the password, the notes, the history or a field value. For the
// TOTP, the username and the password it has only a presence flag: the value is
// never kept.
type rbwGetDoc struct {
	Data struct {
		URIs []struct {
			URI       string       `json:"uri"`
			MatchType uriMatchType `json:"match_type"`
		} `json:"uris"`
		TOTP     totpPresence  `json:"totp"`
		Username valuePresence `json:"username"`
		Password valuePresence `json:"password"`
	} `json:"data"`
	Fields []struct {
		Name *string `json:"name"`
	} `json:"fields"`
}

// readItem reads one item with `rbw get --raw` and fills its match types and
// flags. The reply holds the password, so it is decoded into rbwGetDoc and then
// cleared. It is never logged.
func (r *RBWBackend) readItem(ctx context.Context, item *indexItem) error {
	data, err := r.run(ctx, []string{"get", "--raw", "--", item.ID}, nil, explorerMaxRawGet)
	if err != nil {
		return err
	}
	var doc rbwGetDoc
	err = json.Unmarshal(data, &doc)
	clear(data)
	if err != nil {
		return errInvalid
	}
	item.HasTOTP = bool(doc.Data.TOTP)
	item.flagsRead = true
	item.NoUsername = !bool(doc.Data.Username)
	item.NoPassword = !bool(doc.Data.Password)
	item.URIs = item.URIs[:0]
	for _, u := range doc.Data.URIs {
		uri := indexURI{URI: u.URI}
		uri.setType(u.MatchType, r.DefaultMatch)
		item.URIs = append(item.URIs, uri)
	}
	for _, f := range doc.Fields {
		if f.Name != nil && len(*f.Name) <= explorerMaxFieldName {
			item.FieldNames = append(item.FieldNames, *f.Name)
		}
	}
	return nil
}

// fillFromGet reads every Login item, with at most indexParallel
// calls at once. The first failure cancels the rest.
func (r *RBWBackend) fillFromGet(parent context.Context, idx *matchIndex) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	sem := make(chan struct{}, indexParallel)
	var wg sync.WaitGroup
	var once sync.Once
	var first error
loop:
	for i := range idx.items {
		item := &idx.items[i]
		select {
		case sem <- struct{}{}:
		case <-ctx.Done():
			break loop
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			if err := r.readItem(ctx, item); err != nil {
				// An item that asks for the master password again cannot be
				// read non-interactively. Keep the metadata that `list --raw`
				// gave, so the item still matches and its secret read reports
				// reprompt-required when asked. One such item does not fail
				// the whole index.
				if errors.Is(err, errRepromptRequired) {
					return
				}
				once.Do(func() { first = err; cancel() })
			}
		}()
	}
	wg.Wait()
	if first != nil {
		return first
	}
	return parent.Err()
}

// totpPresence is a bool that is true when the JSON value is not null. It
// keeps no part of the value, which is a secret (plain in `rbw get --raw`).
// Only a JSON string or null is accepted: any other type is a format the
// broker does not know.
type totpPresence bool

func (p *totpPresence) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	switch {
	case bytes.Equal(trimmed, []byte("null")):
		*p = false
	case len(trimmed) >= 2 && trimmed[0] == '"':
		*p = true
	default:
		return errInvalid
	}
	return nil
}
