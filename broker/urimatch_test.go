package broker

import (
	"reflect"
	"testing"
)

func matchCase(saved string, t MatchType, frame string) bool {
	f, ok := parseFrameURL(frame, "")
	if !ok {
		return false
	}
	return uriMatches(saved, t, compileSavedRegex(saved), f)
}

func TestURIMatchTable(t *testing.T) {
	cases := []struct {
		name  string
		saved string
		typ   MatchType
		frame string
		want  bool
	}{
		// Base domain.
		{"base: www to apex", "https://paypal.com/", MatchBaseDomain, "https://www.paypal.com/login", true},
		{"base: apex to sub", "https://www.paypal.com/", MatchBaseDomain, "https://paypal.com/", true},
		{"base: other domain", "https://paypal.com/", MatchBaseDomain, "https://paypal.com.evil.test/", false},
		{"base: scheme differs", "https://paypal.com/", MatchBaseDomain, "http://paypal.com/", false},
		{"base: port ignored", "https://paypal.com/", MatchBaseDomain, "https://paypal.com:8443/", true},
		{"base: co.uk same", "https://a.example.co.uk/", MatchBaseDomain, "https://b.example.co.uk/x", true},
		{"base: co.uk different", "https://example.co.uk/", MatchBaseDomain, "https://other.co.uk/", false},
		{"base: bare suffix is exact host", "https://co.uk/", MatchBaseDomain, "https://evil.co.uk/", false},
		{"base: bare suffix same host", "https://co.uk/", MatchBaseDomain, "https://co.uk/", true},
		{"base: private suffix", "https://a.github.io/", MatchBaseDomain, "https://b.github.io/", false},
		{"base: ip same", "https://10.0.0.1/", MatchBaseDomain, "https://10.0.0.1:8080/x", true},
		{"base: ip different", "https://10.0.0.1/", MatchBaseDomain, "https://10.0.0.2/", false},
		{"base: ip tail is no domain", "https://10.0.0.1/", MatchBaseDomain, "https://20.0.0.1/", false},
		{"base: ipv6 same", "https://[::1]/", MatchBaseDomain, "https://[::1]:3000/", true},
		{"base: localhost same", "http://localhost/", MatchBaseDomain, "http://localhost:3000/", true},
		{"base: localhost sub", "http://localhost/", MatchBaseDomain, "http://a.localhost/", false},
		{"base: host case and dot", "https://EXAMPLE.test./", MatchBaseDomain, "https://www.example.test/", true},
		// Host.
		{"host: same", "https://a.test/x", MatchHost, "https://a.test/y", true},
		{"host: other sub", "https://a.test/", MatchHost, "https://www.a.test/", false},
		{"host: scheme differs", "https://a.test/", MatchHost, "http://a.test/", false},
		{"host: explicit default port", "https://a.test:443/", MatchHost, "https://a.test/", true},
		{"host: port differs", "https://a.test:8443/", MatchHost, "https://a.test/", false},
		{"host: frame port differs", "https://a.test/", MatchHost, "https://a.test:8443/", false},
		{"host: same port", "https://a.test:8443/", MatchHost, "https://a.test:8443/z", true},
		{"host: http default port", "http://a.test:80/", MatchHost, "http://a.test/", true},
		// Scheme upgrade: saved http, frame https. Downgrade never matches.
		{"upgrade base", "http://a.test/", MatchBaseDomain, "https://a.test/", true},
		{"upgrade base sub", "http://a.test/", MatchBaseDomain, "https://www.a.test/", true},
		{"upgrade base ru-board", "http://forum.ru-board.com/misc.cgi?action=login", MatchBaseDomain, "https://forum.ru-board.com/misc.cgi?action=login", true},
		{"upgrade host", "http://a.test/", MatchHost, "https://a.test/", true},
		{"upgrade host ru-board", "http://forum.ru-board.com/misc.cgi?action=login", MatchHost, "https://forum.ru-board.com/misc.cgi?action=login", true},
		{"upgrade host other sub", "http://a.test/", MatchHost, "https://www.a.test/", false},
		{"upgrade host explicit port same", "http://a.test:8080/", MatchHost, "https://a.test:8080/", true},
		{"upgrade host explicit port vs default", "http://a.test:8080/", MatchHost, "https://a.test/", false},
		{"upgrade host explicit 80 vs 443", "http://a.test:80/", MatchHost, "https://a.test/", false},
		{"downgrade base", "https://a.test/", MatchBaseDomain, "http://a.test/", false},
		{"downgrade host", "https://a.test/", MatchHost, "http://a.test/", false},
		{"downgrade host ru-board", "https://forum.ru-board.com/", MatchHost, "http://forum.ru-board.com/", false},
		{"upgrade starts never", "http://a.test/", MatchStartsWith, "https://a.test/", false},
		{"upgrade exact never", "http://a.test/", MatchExact, "https://a.test/", false},
		// Starts with.
		{"starts: path prefix", "https://a.test/app", MatchStartsWith, "https://a.test/app/login", true},
		{"starts: origin prefix", "https://a.test", MatchStartsWith, "https://a.test/x", true},
		{"starts: other path", "https://a.test/app", MatchStartsWith, "https://a.test/other", false},
		{"starts: scheme differs", "http://a.test/", MatchStartsWith, "https://a.test/", false},
		{"starts: not a web uri", "androidapp://a.test", MatchStartsWith, "https://a.test/", false},
		{"starts: no scheme never matches", "a.test", MatchStartsWith, "https://a.test/", false},
		// Exact.
		{"exact: equal", "https://a.test/login?x=1", MatchExact, "https://a.test/login?x=1", true},
		{"exact: slash differs", "https://a.test", MatchExact, "https://a.test/", false},
		{"exact: query differs", "https://a.test/login", MatchExact, "https://a.test/login?x=1", false},
		{"exact: no scheme", "a.test/", MatchExact, "https://a.test/", false},
		// Regular expression (RE2).
		{"regex: match", `^https://[a-z]+\.a\.test/`, MatchRegex, "https://www.a.test/login", true},
		{"regex: no match", `^https://[a-z]+\.a\.test/$`, MatchRegex, "https://www.a.test/login", false},
		{"regex: case-insensitive", `^https://EXAMPLE\.com/`, MatchRegex, "https://example.com/login", true},
		{"regex: bad pattern", `(`, MatchRegex, "https://a.test/(", false},
		{"regex: backreference is not RE2", `(a)\1`, MatchRegex, "https://a.test/aa", false},
		// Never.
		{"never", "https://a.test/", MatchNever, "https://a.test/", false},
		// Saved URIs that are not web URIs.
		{"base: androidapp", "androidapp://com.example.app", MatchBaseDomain, "https://example.app/", false},
		{"host: ftp", "ftp://a.test/", MatchHost, "https://a.test/", false},
		{"base: userinfo", "https://u@a.test/", MatchBaseDomain, "https://a.test/", false},
		{"base: empty", "", MatchBaseDomain, "https://a.test/", false},
		// A saved URI with no scheme is a host. It has no scheme to compare.
		{"schemeless base https", "paypal.com", MatchBaseDomain, "https://www.paypal.com/", true},
		{"schemeless base http", "paypal.com/login", MatchBaseDomain, "http://paypal.com/", true},
		{"schemeless base other", "paypal.com", MatchBaseDomain, "https://paypal.org/", false},
		{"schemeless host", "a.test", MatchHost, "https://a.test/x", true},
		{"schemeless host http", "a.test", MatchHost, "http://a.test/x", true},
		{"schemeless host with port", "a.test:8443", MatchHost, "https://a.test:8443/", true},
		{"schemeless host port differs", "a.test", MatchHost, "https://a.test:8443/", false},
		{"schemeless host sub", "a.test", MatchHost, "https://www.a.test/", false},
		{"schemeless with space", "not a uri", MatchBaseDomain, "https://a.test/", false},
	}
	for _, c := range cases {
		if got := matchCase(c.saved, c.typ, c.frame); got != c.want {
			t.Errorf("%s: uriMatches(%q, %d, %q) = %v", c.name, c.saved, c.typ, c.frame, got)
		}
	}
}

func TestNilRegexNeverMatches(t *testing.T) {
	f, _ := parseFrameURL("https://a.test/", "")
	if uriMatches("(", MatchRegex, nil, f) {
		t.Fatal("nil regexp matched")
	}
	if compileSavedRegex(string(make([]byte, maxRegexBytes+1))) != nil {
		t.Fatal("oversize pattern compiled")
	}
}

func TestParseFrameURL(t *testing.T) {
	good := map[string]string{
		"https://a.test/":            "https://a.test",
		"https://a.test/x?y=1":       "https://a.test",
		"http://a.test:8080/x":       "http://a.test:8080",
		"https://[::1]:3000/":        "https://[::1]:3000",
		"https://a.test":             "https://a.test",
		"https://a.test/path%20here": "https://a.test",
	}
	for raw, origin := range good {
		if _, ok := parseFrameURL(raw, origin); !ok {
			t.Errorf("rejected %q", raw)
		}
	}
	bad := []string{"", "ftp://a.test/", "https://a.test/#f", "https://a.test/#", "https://u:p@a.test/", "https:///x", "https://a.test/\n", "javascript:alert(1)", "//a.test/", "https://a.test/\x00"}
	for _, raw := range bad {
		if _, ok := parseFrameURL(raw, ""); ok {
			t.Errorf("accepted %q", raw)
		}
	}
	if _, ok := parseFrameURL("https://a.test/", "https://b.test"); ok {
		t.Error("accepted another origin")
	}
}

func TestMatchTypeNamesAndJSON(t *testing.T) {
	for name, want := range map[string]MatchType{"": MatchBaseDomain, "base-domain": MatchBaseDomain, "host": MatchHost, "starts-with": MatchStartsWith, "exact": MatchExact, "regex": MatchRegex, "never": MatchNever} {
		if got, ok := ParseMatchTypeName(name); !ok || got != want {
			t.Errorf("%q: %v %v", name, got, ok)
		}
	}
	if _, ok := ParseMatchTypeName("domain"); ok {
		t.Error("accepted unknown name")
	}
	var got []uriMatchType
	if err := jsonUnmarshal(`[null,0,1,2,3,4,5,"never","regular_expression"]`, &got); err != nil {
		t.Fatal(err)
	}
	want := []uriMatchType{{}, {true, 0}, {true, 1}, {true, 2}, {true, 3}, {true, 4}, {true, 5}, {true, 5}, {true, 4}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%v", got)
	}
	for _, bad := range []string{`[6]`, `[-1]`, `[1.5]`, `["x"]`, `[true]`, `[{}]`} {
		if jsonUnmarshal(bad, &got) == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}
