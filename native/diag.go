package broker

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Diagnostics: when the host config sets "diagnostics": true, the extension
// reports short events and the broker writes one journal line for each, with the
// prefix "diag:". An event holds origins and fixed codes only. It never holds a
// label, a name, an id, a value, a URL path, an item name or the Jev key. Every
// code field is checked against a strict pattern, so free text cannot get in.

const (
	// DiagPerMinute bounds the events that one session may send in a minute.
	DiagPerMinute = 20
	diagWindow    = time.Minute
	maxDiagFields = 32
)

var (
	diagCode      = regexp.MustCompile(`^[a-z0-9][a-z0-9:_.-]{0,47}$`)
	diagTag       = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	diagAttribute = regexp.MustCompile(`^[a-z][a-z0-9:_-]{0,47}$`)
)

var diagKinds = []string{"detect", "fill", "invalidate"}
var diagFlows = append([]string{"none"}, mappingFlows...)
var diagStatuses = []string{"filled", "partial", "cancelled", "abstained"}
var diagMutationTypes = []string{"attributes", "childList", "characterData"}

// DiagField is one field of a detection summary.
type DiagField struct {
	Index    int      `json:"index"`
	Type     string   `json:"type"`
	Role     *string  `json:"role"`
	Features []string `json:"features"`
}

// DiagMutation describes one batch of page changes seen during a pending fill.
type DiagMutation struct {
	Type      string  `json:"type"`
	Tag       string  `json:"tag"`
	Attribute *string `json:"attribute"`
	Added     int     `json:"added"`
	Removed   int     `json:"removed"`
	Relevant  bool    `json:"relevant"`
}

// DiagEvent is one diagnostic event. The fields that a kind does not use must be absent.
type DiagEvent struct {
	Kind   string `json:"kind"`
	Origin string `json:"origin"`
	Top    string `json:"top"`
	// detect
	Flow   *string     `json:"flow,omitempty"`
	Groups *int        `json:"groups,omitempty"`
	Fields []DiagField `json:"fields,omitempty"`
	// fill
	Status  *string  `json:"status,omitempty"`
	Reason  *string  `json:"reason,omitempty"`
	Phase   *string  `json:"phase,omitempty"`
	Roles   []string `json:"roles,omitempty"`
	Targets *int     `json:"targets,omitempty"`
	// invalidate
	Why      *string       `json:"why,omitempty"`
	Pending  *bool         `json:"pending,omitempty"`
	Mutation *DiagMutation `json:"mutation,omitempty"`
}

func okCode(s string) bool { return diagCode.MatchString(s) }
func okCodes(list []string, max int) bool {
	if len(list) > max {
		return false
	}
	for _, s := range list {
		if !okCode(s) {
			return false
		}
	}
	return true
}
func okRole(s *string) bool {
	return s == nil || s != nil && (slices.Contains(mappingRoles, *s) || *s == "unknown")
}

// Valid checks the whole event. A bad event is never logged.
func (e DiagEvent) Valid() bool {
	if !slices.Contains(diagKinds, e.Kind) || !ValidOrigin(e.Origin) || !ValidOrigin(e.Top) {
		return false
	}
	has := func(ptrs ...bool) bool { // true when all given presence flags are true
		for _, p := range ptrs {
			if !p {
				return false
			}
		}
		return true
	}
	none := func(ptrs ...bool) bool { // true when all given presence flags are false
		for _, p := range ptrs {
			if p {
				return false
			}
		}
		return true
	}
	detect := has(e.Flow != nil, e.Groups != nil) && e.Fields != nil
	fill := has(e.Status != nil, e.Phase != nil, e.Targets != nil) && e.Roles != nil
	inval := has(e.Why != nil, e.Pending != nil)
	switch e.Kind {
	case "detect":
		if !detect || !none(e.Status != nil, e.Reason != nil, e.Phase != nil, e.Roles != nil, e.Targets != nil, e.Why != nil, e.Pending != nil, e.Mutation != nil) {
			return false
		}
		if !slices.Contains(diagFlows, *e.Flow) || *e.Groups < 0 || *e.Groups > 64 || len(e.Fields) > maxDiagFields {
			return false
		}
		seen := map[int]bool{}
		for _, f := range e.Fields {
			if f.Index < 1 || f.Index > maxDiagFields || seen[f.Index] || !okCode(f.Type) || !okRole(f.Role) || f.Features == nil || !okCodes(f.Features, 16) {
				return false
			}
			seen[f.Index] = true
		}
	case "fill":
		if !fill || !none(e.Flow != nil, e.Groups != nil, e.Fields != nil, e.Why != nil, e.Pending != nil, e.Mutation != nil) {
			return false
		}
		if !slices.Contains(diagStatuses, *e.Status) || !okCode(*e.Phase) || (e.Reason != nil && !okCode(*e.Reason)) || *e.Targets < 0 || *e.Targets > 32 || len(e.Roles) > 32 {
			return false
		}
		for _, r := range e.Roles {
			if !slices.Contains(mappingRoles, r) {
				return false
			}
		}
	case "invalidate":
		if !inval || !none(e.Flow != nil, e.Groups != nil, e.Fields != nil, e.Status != nil, e.Reason != nil, e.Phase != nil, e.Roles != nil, e.Targets != nil) {
			return false
		}
		if !okCode(*e.Why) {
			return false
		}
		if m := e.Mutation; m != nil {
			if !slices.Contains(diagMutationTypes, m.Type) || !diagTag.MatchString(m.Tag) || (m.Attribute != nil && !diagAttribute.MatchString(*m.Attribute)) || m.Added < 0 || m.Removed < 0 || m.Added > 100_000 || m.Removed > 100_000 {
				return false
			}
		}
	}
	return true
}

func orNone(s *string) string {
	if s == nil {
		return "none"
	}
	return *s
}

// Line renders the event as one journal line. Only validated codes go in.
func (e DiagEvent) Line() string {
	site := "origin=" + e.Origin
	if e.Top != e.Origin {
		site += " top=" + e.Top
	}
	switch e.Kind {
	case "detect":
		parts := make([]string, 0, len(e.Fields))
		for _, f := range e.Fields {
			parts = append(parts, fmt.Sprintf("%d:%s:%s:%s", f.Index, f.Type, orNone(f.Role), strings.Join(append([]string{}, f.Features...), ",")))
		}
		return fmt.Sprintf("diag: detect %s flow=%s groups=%d fields=[%s]", site, *e.Flow, *e.Groups, strings.Join(parts, " "))
	case "fill":
		return fmt.Sprintf("diag: fill %s status=%s reason=%s phase=%s roles=%s targets=%d", site, *e.Status, orNone(e.Reason), *e.Phase, strings.Join(append([]string{}, e.Roles...), ","), *e.Targets)
	default:
		line := fmt.Sprintf("diag: invalidate %s why=%s pending=%t", site, *e.Why, *e.Pending)
		if m := e.Mutation; m != nil {
			line += fmt.Sprintf(" mutation=%s tag=%s attribute=%s added=%d removed=%d relevant=%t", m.Type, m.Tag, orNone(m.Attribute), m.Added, m.Removed, m.Relevant)
		}
		return line
	}
}

// diagAllow counts one event of the session. It is false past the rate limit.
func (s *Session) diagAllow() bool {
	b := s.broker
	now := b.config.Now()
	b.mu.Lock()
	defer b.mu.Unlock()
	kept := s.diagTimes[:0]
	for _, t := range s.diagTimes {
		if now.Sub(t) < diagWindow {
			kept = append(kept, t)
		}
	}
	s.diagTimes = kept
	if len(s.diagTimes) >= DiagPerMinute {
		return false
	}
	s.diagTimes = append(s.diagTimes, now)
	return true
}

// handleDiag logs one event. It returns a fixed code on failure.
func (s *Session) handleDiag(e DiagEvent) string {
	if !s.broker.config.Diagnostics {
		return "diagnostics-off"
	}
	if !e.Valid() {
		return "invalid-request"
	}
	if !s.diagAllow() {
		return "rate-limited"
	}
	s.broker.config.Logf("%s", e.Line())
	return ""
}

type diagOriginKey struct{}

// withDiagOrigin lets the Jev client name the origin in its diagnostic line.
func withDiagOrigin(ctx context.Context, origin string) context.Context {
	return context.WithValue(ctx, diagOriginKey{}, origin)
}
func diagOrigin(ctx context.Context) string {
	if origin, ok := ctx.Value(diagOriginKey{}).(string); ok && ValidOrigin(origin) {
		return origin
	}
	return "unknown"
}
