package broker

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"regexp"
)

// The match index holds metadata only: the item ID, name, user name, folder,
// a flag that tells if the item has TOTP,
// custom field names, and each saved URI with its match type. It never holds a
// password, notes, a TOTP secret, a passkey or a custom field value. It lives
// in memory. Revoke deletes it. It is valid for one cache revision.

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
	HasTOTP bool       `json:"hasTotp"`
	URIs    []indexURI `json:"uris"`
}

// totpPresence is a bool that is true when the JSON value is not null. It
// keeps no part of the value, which is a secret (encrypted in the rbw cache,
// plain in `rbw get --raw`). Only a JSON string or null is accepted: any other
// type is a format the broker does not know.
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

type matchIndex struct {
	revision string
	items    []indexItem
}

// dropIndex deletes the index and makes any build in flight discard its result.
func (r *RBWBackend) dropIndex() {
	r.imu.Lock()
	r.index = nil
	r.indexGeneration++
	r.imu.Unlock()
}

func (r *RBWBackend) currentIndex(revision string) *matchIndex {
	r.imu.Lock()
	defer r.imu.Unlock()
	if r.index != nil && r.index.revision == revision {
		return r.index
	}
	return nil
}

// indexFor returns the index for this cache revision. It builds the index when
// there is none or when the cache changed. One build runs at a time.
func (r *RBWBackend) indexFor(ctx context.Context, revision string) (*matchIndex, error) {
	if idx := r.currentIndex(revision); idx != nil {
		return idx, nil
	}
	r.rebuild.Lock()
	defer r.rebuild.Unlock()
	if idx := r.currentIndex(revision); idx != nil {
		return idx, nil
	}
	r.imu.Lock()
	generation := r.indexGeneration
	r.imu.Unlock()
	idx, err := r.buildIndex(ctx, revision)
	if err != nil {
		return nil, err
	}
	r.imu.Lock()
	if r.indexGeneration == generation {
		r.index = idx
	}
	r.imu.Unlock()
	return idx, nil
}

// matching returns the Login items that match the frame, and the cache
// revision it used. frameURL is used here only. It is not logged or stored.
func (r *RBWBackend) matching(ctx context.Context, origin, frameURL string) ([]indexItem, string, error) {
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
	if _, err = r.Command.Run(guard, []string{"unlocked"}, nil, 4096); err != nil {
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
	found, revision, err := r.matching(ctx, origin, frameURL)
	if err != nil {
		return nil, err
	}
	items := make([]Item, 0, len(found))
	for _, item := range found {
		encoded, _ := json.Marshal(item)
		digest := sha256.Sum256(append(encoded, []byte(revision)...))
		items = append(items, Item{ID: item.ID, Label: item.Name, Origin: origin, Revision: hex.EncodeToString(digest[:]), HasTOTP: item.HasTOTP})
	}
	return items, nil
}

// Count returns the number of items Matches would return.
func (r *RBWBackend) Count(ctx context.Context, origin, frameURL string) (int, error) {
	found, _, err := r.matching(ctx, origin, frameURL)
	return len(found), err
}

func (r *RBWBackend) buildIndex(ctx context.Context, revision string) (*matchIndex, error) {
	data, err := r.Command.Run(ctx, []string{"list", "--raw"}, nil, 8_000_000)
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
	idx := &matchIndex{revision: revision}
	listed := map[string]int{} // Login items with URIs: ID to URI count
	seen := map[string]bool{}
	for _, entry := range entries {
		if !rbwID.MatchString(entry.ID) || seen[entry.ID] {
			return nil, errInvalid
		}
		seen[entry.ID] = true
		if entry.Type == nil || *entry.Type != "Login" {
			continue
		}
		if len(entry.URIs) > 0 {
			listed[entry.ID] = len(entry.URIs)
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
	if types, totp, ok := r.cacheEntries(listed); ok {
		for i := range idx.items {
			idx.items[i].HasTOTP = totp[idx.items[i].ID]
			for j := range idx.items[i].URIs {
				idx.items[i].URIs[j].setType(types[idx.items[i].ID][j], r.DefaultMatch)
			}
		}
	} else if err := r.fillFromGet(ctx, idx); err != nil {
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

// rbwCacheDoc is all that the broker reads from the rbw cache file: the item
// IDs and the match type of each Login URI. The URIs and every secret in that
// file are encrypted. The broker never decrypts anything.
type rbwCacheDoc struct {
	Entries *[]struct {
		ID   string    `json:"id"`
		Data cacheData `json:"data"`
	} `json:"entries"`
}

// cacheData is the `data` of a cache entry. Login, Card and Identity entries have
// an object, for example {"Login":{...}}. A secure note has a plain string,
// "SecureNote". Anything that is not an object has no Login URIs.
type cacheData struct {
	Login *struct {
		URIs []struct {
			MatchType *int `json:"match_type"`
		} `json:"uris"`
		TOTP totpPresence `json:"totp"`
	}
}

func (d *cacheData) UnmarshalJSON(data []byte) error {
	*d = cacheData{}
	if trimmed := bytes.TrimSpace(data); len(trimmed) == 0 || trimmed[0] != '{' {
		return nil
	}
	var object struct {
		Login *struct {
			URIs []struct {
				MatchType *int `json:"match_type"`
			} `json:"uris"`
			TOTP totpPresence `json:"totp"`
		} `json:"Login"`
	}
	if err := json.Unmarshal(data, &object); err != nil {
		return err
	}
	d.Login = object.Login
	return nil
}

const maxCacheBytes = 128 << 20

// cacheEntries returns the match type of each URI of each item, joined by
// item ID and URI position. It reports false when the file cannot be read,
// the format is not known, or it does not agree with `rbw list --raw`: the
// same item IDs with URIs, and the same URI count for each. The caller then
// reads each item with `rbw get --raw`. It also returns, for each item, whether
// the encrypted totp field is not null. The value is never kept or decrypted.
func (r *RBWBackend) cacheEntries(listed map[string]int) (map[string][]uriMatchType, map[string]bool, bool) {
	file, err := os.Open(r.CachePath)
	if err != nil {
		return nil, nil, false
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxCacheBytes+1))
	defer clear(data)
	if err != nil || len(data) > maxCacheBytes {
		return nil, nil, false
	}
	var doc rbwCacheDoc
	if json.Unmarshal(data, &doc) != nil || doc.Entries == nil {
		return nil, nil, false
	}
	types := map[string][]uriMatchType{}
	totp := map[string]bool{} // item ID to "has TOTP"; the secret itself is never read
	for _, entry := range *doc.Entries {
		if entry.Data.Login == nil || len(entry.Data.Login.URIs) == 0 {
			continue
		}
		totp[entry.ID] = bool(entry.Data.Login.TOTP)
		if _, dup := types[entry.ID]; dup {
			return nil, nil, false
		}
		for _, u := range entry.Data.Login.URIs {
			// The cache has the type as an integer 0 to 5, or null. Nothing else.
			switch {
			case u.MatchType == nil:
				types[entry.ID] = append(types[entry.ID], uriMatchType{})
			case *u.MatchType >= 0 && *u.MatchType <= 5:
				types[entry.ID] = append(types[entry.ID], uriMatchType{set: true, t: MatchType(*u.MatchType)})
			default:
				return nil, nil, false
			}
		}
	}
	if len(types) != len(listed) {
		return nil, nil, false
	}
	for id, n := range listed {
		if len(types[id]) != n {
			return nil, nil, false
		}
	}
	return types, totp, true
}

// rbwGetDoc is all that the fallback decodes from `rbw get --raw`. It has no
// field for the password, the notes, the history or a field value. For the TOTP
// it has only a presence flag: the secret is never kept.
type rbwGetDoc struct {
	Data struct {
		URIs []struct {
			URI       string       `json:"uri"`
			MatchType uriMatchType `json:"match_type"`
		} `json:"uris"`
		TOTP totpPresence `json:"totp"`
	} `json:"data"`
	Fields []struct {
		Name *string `json:"name"`
	} `json:"fields"`
}

// fillFromGet is source A. It reads each item that has URIs with
// `rbw get --raw`. The reply holds the password, so each reply is decoded into
// rbwGetDoc and then cleared. It is never logged.
func (r *RBWBackend) fillFromGet(ctx context.Context, idx *matchIndex) error {
	for i := range idx.items {
		item := &idx.items[i]
		if len(item.URIs) == 0 {
			continue
		}
		data, err := r.Command.Run(ctx, []string{"get", "--raw", "--", item.ID}, nil, explorerMaxRawGet)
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
	}
	return nil
}
