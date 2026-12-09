package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const mapOrigin = "https://login.example.test"

func mapping(id, origin string) MappingDefinition {
	exp := int64(2_000_000_000_000)
	path := "/login"
	return MappingDefinition{
		ID: id,
		Rule: MappingRule{Version: 1, ExactOrigin: origin, PathPrefix: &path, FieldFingerprint: `["input","text",null,true,null,null,true]`,
			ExpectedRole: "username", UniqueMatch: true, Explanation: "Field roles from Jev.", ExpiresAt: &exp},
		Selector: "#ident", ExpectedFlow: nil, OwnerSelector: nil,
		Fixtures: MappingFixtures{Positive: "jev answer", Negative: "jev none"}, ReviewedAt: 1_700_000_000_000, Enabled: true,
	}
}

func newStore(t *testing.T) (*MappingStore, *logSink) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	logs := &logSink{}
	return &MappingStore{Path: filepath.Join(dir, "mappings.json"), Logf: logs.logf}, logs
}

func TestMappingsRoundTripAndAtomicWrite(t *testing.T) {
	s, logs := newStore(t)
	if items, next, err := s.List("", ""); err != nil || len(items) != 0 || next != "" {
		t.Fatalf("empty: %v %v %v", items, next, err)
	}
	if err := s.Put(mapping("jev-b", mapOrigin)); err != nil {
		t.Fatal(err)
	}
	if err := s.Put(mapping("jev-a", mapOrigin)); err != nil {
		t.Fatal(err)
	}
	if err := s.Put(mapping("jev-c", "https://other.example.test")); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(s.Path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("mode: %v %v", info, err)
	}
	entries, _ := os.ReadDir(filepath.Dir(s.Path))
	if len(entries) != 1 {
		t.Fatalf("temporary file left: %v", entries)
	}
	items, _, err := s.List(mapOrigin, "")
	if err != nil || len(items) != 2 || items[0].ID != "jev-a" || items[1].ID != "jev-b" {
		t.Fatalf("%v %v", items, err)
	}
	// A new store on the same file sees the same data: it survives a restart.
	again := &MappingStore{Path: s.Path}
	if all, _, err := again.List("", ""); err != nil || len(all) != 3 {
		t.Fatalf("%v %v", all, err)
	}
	// Put with the same ID replaces.
	changed := mapping("jev-a", mapOrigin)
	changed.Selector = "#other"
	if err := s.Put(changed); err != nil {
		t.Fatal(err)
	}
	items, _, _ = s.List(mapOrigin, "")
	if len(items) != 2 || items[0].Selector != "#other" {
		t.Fatalf("%v", items)
	}
	if err := s.Delete("jev-a"); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete("absent"); err != nil {
		t.Fatal(err)
	}
	if all, _, _ := s.List("", ""); len(all) != 2 {
		t.Fatalf("%v", all)
	}
	// The file holds roles and selectors, never a value.
	data, _ := os.ReadFile(s.Path)
	for _, word := range []string{"password\":", "\"value\"", "secret"} {
		if strings.Contains(string(data), word) {
			t.Fatalf("file has %q", word)
		}
	}
	if len(logs.all()) != 0 {
		t.Fatalf("%v", logs.all())
	}
}

func TestMappingsCorruptFileIsLoudAndKept(t *testing.T) {
	for name, content := range map[string]string{
		"garbage":       `not json`,
		"wrong version": `{"version":2,"mappings":[]}`,
		"extra key":     `{"version":1,"mappings":[],"x":1}`,
		"bad entry":     `{"version":1,"mappings":[{"id":"a"}]}`,
		"duplicate key": `{"version":1,"version":1,"mappings":[]}`,
		"trailing":      `{"version":1,"mappings":[]} {}`,
	} {
		s, logs := newStore(t)
		if err := os.WriteFile(s.Path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.List("", ""); err != ErrMappingsUnavailable {
			t.Errorf("%s: list %v", name, err)
		}
		if err := s.Put(mapping("jev-a", mapOrigin)); err != ErrMappingsUnavailable {
			t.Errorf("%s: put %v", name, err)
		}
		if err := s.Delete("jev-a"); err != ErrMappingsUnavailable {
			t.Errorf("%s: delete %v", name, err)
		}
		if err := s.Check(); err != ErrMappingsUnavailable {
			t.Errorf("%s: check %v", name, err)
		}
		// The corrupt file stays as it was. Nothing resets it.
		data, _ := os.ReadFile(s.Path)
		if string(data) != content {
			t.Errorf("%s: file was changed", name)
		}
		if lines := logs.all(); len(lines) == 0 || lines[0] != "mappings: corrupt-file" {
			t.Errorf("%s: %v", name, lines)
		}
	}
}

func TestMappingsFileAndDirectoryChecks(t *testing.T) {
	s, _ := newStore(t)
	if err := os.WriteFile(s.Path, []byte(`{"version":1,"mappings":[]}`), 0644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.List("", ""); err != ErrMappingsUnavailable {
		t.Fatalf("mode 0644: %v", err)
	}
	if err := os.Chmod(s.Path, 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.List("", ""); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(s.Path), 0755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.List("", ""); err != ErrMappingsUnavailable {
		t.Fatalf("open directory: %v", err)
	}
	if err := os.Chmod(filepath.Dir(s.Path), 0700); err != nil {
		t.Fatal(err)
	}
	// A symlink is never followed.
	if err := os.Remove(s.Path); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(filepath.Dir(s.Path), "elsewhere")
	if err := os.WriteFile(target, []byte(`{"version":1,"mappings":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, s.Path); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.List("", ""); err != ErrMappingsUnavailable {
		t.Fatalf("symlink: %v", err)
	}
}

func TestMappingsBounds(t *testing.T) {
	s, _ := newStore(t)
	for i := 0; i < MaxMappingsPerOrigin; i++ {
		if err := s.Put(mapping(fmt.Sprintf("jev-%02d", i), mapOrigin)); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Put(mapping("jev-extra", mapOrigin)); err != ErrMappingsFull {
		t.Fatalf("per origin: %v", err)
	}
	// Replacing one at the limit still works.
	if err := s.Put(mapping("jev-00", mapOrigin)); err != nil {
		t.Fatal(err)
	}
	m := &MemoryMappings{}
	for i := 0; i < MaxMappings; i++ {
		if err := m.Put(mapping(fmt.Sprintf("m-%d", i), fmt.Sprintf("https://site%d.example.test", i/MaxMappingsPerOrigin))); err != nil {
			t.Fatalf("%d: %v", i, err)
		}
	}
	if err := m.Put(mapping("m-over", "https://fresh.example.test")); err != ErrMappingsFull {
		t.Fatalf("total: %v", err)
	}
}

func TestMappingsPaging(t *testing.T) {
	defer func(old int) { mappingsPageBytes = old }(mappingsPageBytes)
	mappingsPageBytes = 6_000
	m := &MemoryMappings{}
	for i := 0; i < 16; i++ {
		d := mapping(fmt.Sprintf("jev-%02d", i), mapOrigin)
		d.Rule.Explanation = strings.Repeat("x", 500)
		d.Selector = strings.Repeat("a", 250)
		if err := m.Put(d); err != nil {
			t.Fatal(err)
		}
	}
	var got []string
	after, pages := "", 0
	for {
		items, next, err := m.List(mapOrigin, after)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		size := 0
		for _, item := range items {
			got = append(got, item.ID)
			data, _ := json.Marshal(item)
			size += len(data)
		}
		if size > mappingsPageBytes {
			t.Fatalf("page too big: %d", size)
		}
		if next == "" {
			break
		}
		after = next
	}
	if len(got) != 16 || pages < 2 || got[0] != "jev-00" || got[15] != "jev-15" {
		t.Fatalf("%d items in %d pages: %v", len(got), pages, got)
	}
}

func TestMappingDefinitionValidation(t *testing.T) {
	good := mapping("jev-a", mapOrigin)
	data, _ := json.Marshal(good)
	if _, err := DecodeMappingDefinition(data); err != nil {
		t.Fatal(err)
	}
	mutations := map[string]func(*MappingDefinition){
		"origin with path": func(m *MappingDefinition) { m.Rule.ExactOrigin = mapOrigin + "/x" },
		"bad role":         func(m *MappingDefinition) { m.Rule.ExpectedRole = "unknown" },
		"no expiry":        func(m *MappingDefinition) { m.Rule.ExpiresAt = nil },
		"expired first":    func(m *MappingDefinition) { e := int64(5); m.Rule.ExpiresAt = &e },
		"bad flow":         func(m *MappingDefinition) { f := "x"; m.ExpectedFlow = &f },
		"empty selector":   func(m *MappingDefinition) { m.Selector = "" },
		"long id":          func(m *MappingDefinition) { m.ID = strings.Repeat("a", 97) },
		"path query":       func(m *MappingDefinition) { p := "/a?b"; m.Rule.PathPrefix = &p },
		"not unique":       func(m *MappingDefinition) { m.Rule.UniqueMatch = false },
		"control char":     func(m *MappingDefinition) { m.Selector = "a\x01b" },
	}
	for name, mutate := range mutations {
		d := good
		mutate(&d)
		if d.Valid() {
			t.Errorf("%s accepted", name)
		}
	}
	for name, raw := range map[string]string{
		"extra field":   strings.Replace(string(data), `"enabled":true`, `"enabled":true,"value":"x"`, 1),
		"missing field": strings.Replace(string(data), `"enabled":true`, ``, 1),
		"owner absent":  strings.Replace(string(data), `"ownerSelector":null,`, ``, 1),
		"duplicate key": strings.Replace(string(data), `"enabled":true`, `"enabled":true,"enabled":true`, 1),
		"too large":     strings.Replace(string(data), `"selector":"#ident"`, `"selector":"`+strings.Repeat("a", 13000)+`"`, 1),
	} {
		if _, err := DecodeMappingDefinition([]byte(raw)); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestNativeMappingMessages(t *testing.T) {
	r := setup(t)
	r.b.config.Mappings = &MemoryMappings{}
	ctx := context.Background()
	put := request("native-mapping-put")
	d := mapping("jev-a", mapOrigin)
	put.Mapping = &d
	if out := r.s.Handle(ctx, put); out.Type != "native-mapping-saved" {
		t.Fatalf("%+v", out)
	}
	list := request("native-mappings-list")
	list.Origin = mapOrigin
	out := r.s.Handle(ctx, list)
	data, _ := json.Marshal(out)
	if out.Type != "native-mappings" || len(out.Mappings) != 1 || !strings.Contains(string(data), `"next":null`) || !strings.Contains(string(data), `"items":[{`) {
		t.Fatal(string(data))
	}
	other := request("native-mappings-list")
	other.Origin = "https://other.example.test"
	data, _ = json.Marshal(r.s.Handle(ctx, other))
	if !strings.Contains(string(data), `"items":[]`) {
		t.Fatal(string(data))
	}
	del := request("native-mapping-delete")
	del.MappingID = "jev-a"
	if out := r.s.Handle(ctx, del); out.Type != "native-mapping-deleted" {
		t.Fatalf("%+v", out)
	}
	// No store: the request is refused. A store error gives a fixed code.
	r.b.config.Mappings = nil
	if out := r.s.Handle(ctx, list); out.Code != "unsupported-operation" {
		t.Fatalf("%+v", out)
	}
	s, _ := newStore(t)
	if err := os.WriteFile(s.Path, []byte("junk"), 0600); err != nil {
		t.Fatal(err)
	}
	r.b.config.Mappings = s
	if out := r.s.Handle(ctx, list); out.Code != "mappings-unavailable" {
		t.Fatalf("%+v", out)
	}
	if out := r.s.Handle(ctx, put); out.Code != "mappings-unavailable" {
		t.Fatalf("%+v", out)
	}
	// An unassociated session cannot use them.
	r.s.associated = false
	if out := r.s.Handle(ctx, list); out.Code != "not-associated" {
		t.Fatalf("%+v", out)
	}
}
