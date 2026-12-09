package broker

import (
	"encoding/json"
	"net"
	"net/url"
	"regexp"
	"strings"

	"golang.org/x/net/publicsuffix"
)

// MatchType is the Bitwarden URI match type.
type MatchType int

const (
	MatchBaseDomain MatchType = 0
	MatchHost       MatchType = 1
	MatchStartsWith MatchType = 2
	MatchExact      MatchType = 3
	MatchRegex      MatchType = 4
	MatchNever      MatchType = 5
)

const (
	maxFrameURLBytes = 2048
	maxRegexBytes    = 1024
)

var matchTypeNames = map[string]MatchType{
	"base-domain": MatchBaseDomain, "host": MatchHost, "starts-with": MatchStartsWith,
	"exact": MatchExact, "regex": MatchRegex, "never": MatchNever,
}

// ParseMatchTypeName reads a configuration value such as "base-domain". The
// empty string is the Bitwarden default, Base domain.
func ParseMatchTypeName(name string) (MatchType, bool) {
	if name == "" {
		return MatchBaseDomain, true
	}
	t, ok := matchTypeNames[name]
	return t, ok
}

// uriMatchType is the match_type of one saved URI. Null is "use the default".
// It reads an integer 0..5. `rbw get --raw` may print the type as a name, so
// the snake_case names are accepted too. Anything else is an error.
type uriMatchType struct {
	set bool
	t   MatchType
}

var rbwTypeNames = map[string]MatchType{
	"domain": MatchBaseDomain, "host": MatchHost, "starts_with": MatchStartsWith,
	"exact": MatchExact, "regular_expression": MatchRegex, "never": MatchNever,
}

func (m *uriMatchType) UnmarshalJSON(data []byte) error {
	var v any
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	switch x := v.(type) {
	case nil:
		*m = uriMatchType{}
		return nil
	case float64:
		if x == float64(int(x)) && x >= 0 && x <= 5 {
			*m = uriMatchType{set: true, t: MatchType(int(x))}
			return nil
		}
	case string:
		if t, ok := rbwTypeNames[x]; ok {
			*m = uriMatchType{set: true, t: t}
			return nil
		}
	}
	return errInvalid
}

// frameRef is the recipient frame URL, parsed for one lookup. It lives on the
// stack of that lookup. Nothing stores it.
type frameRef struct {
	raw    string
	scheme string
	host   string
	port   string
}

func defaultPort(scheme string) string {
	if scheme == "https" {
		return "443"
	}
	return "80"
}

func normHost(h string) string { return strings.TrimSuffix(strings.ToLower(h), ".") }

// parseFrameURL accepts only an http or https URL without userinfo and
// without fragment. When origin is not empty, the URL must have that origin.
func parseFrameURL(raw, origin string) (frameRef, bool) {
	if !validText(raw, maxFrameURLBytes) {
		return frameRef{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.Fragment != "" || u.Opaque != "" || strings.Contains(raw, "#") || u.Hostname() == "" {
		return frameRef{}, false
	}
	if origin != "" && u.Scheme+"://"+u.Host != origin {
		return frameRef{}, false
	}
	port := u.Port()
	if port == "" {
		port = defaultPort(u.Scheme)
	}
	return frameRef{raw: raw, scheme: u.Scheme, host: normHost(u.Hostname()), port: port}, true
}

// savedRef is a saved URI read as a web URL. A saved URI with no scheme is
// read as a host with an optional port and path, as Bitwarden does. It has no
// scheme to compare, so schemeless is set.
type savedRef struct {
	scheme     string
	host       string
	port       string
	schemeless bool
}

func parseSaved(saved string) (savedRef, bool) {
	if len(saved) > maxFrameURLBytes || strings.ContainsAny(saved, " \t\r\n\x00") {
		return savedRef{}, false
	}
	text, schemeless := saved, false
	if !strings.Contains(saved, "://") {
		text, schemeless = "http://"+saved, true
	}
	u, err := url.Parse(text)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Hostname() == "" {
		return savedRef{}, false
	}
	ref := savedRef{scheme: u.Scheme, host: normHost(u.Hostname()), port: u.Port(), schemeless: schemeless}
	if schemeless {
		ref.scheme = ""
	}
	return ref, true
}

// sameScheme allows the same scheme, or a saved http URI on an https frame
// (an upgrade). A saved https URI never matches an http frame.
func sameScheme(s savedRef, f frameRef) bool {
	return s.schemeless || s.scheme == f.scheme || (s.scheme == "http" && f.scheme == "https")
}

// sameBaseDomain compares registrable domains. An IP address, or a host with
// no registrable domain (for example localhost), matches only the same host.
func sameBaseDomain(a, b string) bool {
	if a == b {
		return true
	}
	if net.ParseIP(a) != nil || net.ParseIP(b) != nil {
		return false
	}
	da, errA := publicsuffix.EffectiveTLDPlusOne(a)
	db, errB := publicsuffix.EffectiveTLDPlusOne(b)
	return errA == nil && errB == nil && da == db
}

// compileSavedRegex compiles a saved regular expression once, case-insensitively as Bitwarden does. A pattern that
// is too long or does not compile gives nil, and nil never matches.
func compileSavedRegex(pattern string) *regexp.Regexp {
	if len(pattern) > maxRegexBytes {
		return nil
	}
	re, err := regexp.Compile("(?i)" + pattern)
	if err != nil {
		return nil
	}
	return re
}

// uriMatches reports whether one saved URI matches the frame by the given
// type. re is the compiled saved URI for MatchRegex. It is a pure function.
func uriMatches(saved string, t MatchType, re *regexp.Regexp, f frameRef) bool {
	switch t {
	case MatchBaseDomain, MatchHost:
		s, ok := parseSaved(saved)
		if !ok || !sameScheme(s, f) {
			return false
		}
		if t == MatchBaseDomain {
			return sameBaseDomain(s.host, f.host)
		}
		port := s.port
		if port == "" {
			port = defaultPort(f.scheme)
		}
		return s.host == f.host && port == f.port
	case MatchStartsWith, MatchExact:
		if !strings.HasPrefix(saved, "https://") && !strings.HasPrefix(saved, "http://") {
			return false
		}
		if t == MatchExact {
			return saved == f.raw
		}
		return strings.HasPrefix(f.raw, saved)
	case MatchRegex:
		return re != nil && re.MatchString(f.raw)
	}
	return false
}
