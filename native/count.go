package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
)

// MaxCount bounds one native-count reply.
const MaxCount = 10_000

// countBackend is implemented by backends that can count the saved logins for
// an origin without returning names, IDs or URIs. Fixtures may implement it.
type countBackend interface {
	Count(ctx context.Context, origin string) (int, error)
}

// count answers native-count with exactly the rule match uses.
func (s *Session) count(ctx context.Context, c BrowserContext) (int, string) {
	b := s.broker
	if !b.backend.Ready(ctx) {
		return 0, "vault-locked"
	}
	cb, ok := b.backend.(countBackend)
	if !ok {
		return 0, "unavailable"
	}
	n, err := cb.Count(ctx, c.FrameOrigin)
	if err != nil {
		if !b.backend.Ready(ctx) {
			return 0, "vault-locked"
		}
		return 0, "unavailable"
	}
	if n < 0 || n > MaxCount {
		return 0, "unavailable"
	}
	return n, ""
}

// originIndex maps an origin to its number of matching Login items. It holds
// origins and integers only, and is valid for one cache revision.
type originIndex struct {
	revision string
	counts   map[string]int
}

// Count returns the number of Login items with a valid name and a URI whose
// origin equals origin. It runs `rbw unlocked` every time, and `rbw list --raw`
// only when the cache revision differs from the one the index was built for.
func (r *RBWBackend) Count(ctx context.Context, origin string) (int, error) {
	if !ValidOrigin(origin) {
		return 0, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return 0, err
	}
	defer cancel()
	if _, err = r.Command.Run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return 0, err
	}
	revision, err := r.cacheRevision()
	if err != nil {
		return 0, err
	}
	if idx := r.currentIndex(revision); idx != nil {
		return idx.counts[origin], nil
	}
	// Single flight: one rebuild at a time; waiters re-check afterwards.
	r.rebuild.Lock()
	defer r.rebuild.Unlock()
	if idx := r.currentIndex(revision); idx != nil {
		return idx.counts[origin], nil
	}
	r.imu.Lock()
	generation := r.indexGeneration
	r.imu.Unlock()
	idx, err := r.buildIndex(guard, revision)
	if err != nil {
		return 0, err
	}
	r.imu.Lock()
	if r.indexGeneration == generation {
		r.index = idx
	}
	r.imu.Unlock()
	return idx.counts[origin], nil
}

func (r *RBWBackend) currentIndex(revision string) *originIndex {
	r.imu.Lock()
	defer r.imu.Unlock()
	if r.index != nil && r.index.revision == revision {
		return r.index
	}
	return nil
}

func (r *RBWBackend) buildIndex(ctx context.Context, revision string) (*originIndex, error) {
	data, err := r.Command.Run(ctx, []string{"list", "--raw"}, nil, 2_000_000)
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
	idx := &originIndex{revision: revision, counts: map[string]int{}}
	seen := map[string]bool{}
	for _, entry := range entries {
		if !rbwID.MatchString(entry.ID) || seen[entry.ID] {
			return nil, errInvalid
		}
		seen[entry.ID] = true
		if entry.Type == nil || *entry.Type != "Login" || entry.Name == nil || !validText(itemName(entry), 512) {
			continue
		}
		origins := map[string]bool{}
		for _, uri := range entry.URIs {
			u, err := url.Parse(uri)
			if err != nil || u.User != nil {
				continue
			}
			if candidate := u.Scheme + "://" + u.Host; ValidOrigin(candidate) {
				origins[candidate] = true
			}
		}
		for origin := range origins {
			idx.counts[origin]++
		}
	}
	if current, err := r.cacheRevision(); err != nil || current != revision {
		return nil, fmt.Errorf("backend-changed")
	}
	return idx, nil
}
