package broker

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

// TestListAcceptsOrgAndCollections checks that rbw-ng's next list shape, with
// org and collections on every entry, decodes with DisallowUnknownFields still
// on, and that a truly unknown field still fails.
func TestListAcceptsOrgAndCollections(t *testing.T) {
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	ctx := context.Background()

	withFields := fmt.Sprintf(`[{"id":%q,"name":"With org","user":null,"folder":null,"org":"Example Org","collections":["A","B"],"uris":[],"type":"Login"}]`, syntheticItemID)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+withFields)
	items, err := r.List(ctx)
	if err != nil || len(items) != 1 || items[0].Name != "With org" {
		t.Fatalf("org/collections list: %v %v", items, err)
	}

	nullCollections := fmt.Sprintf(`[{"id":%q,"name":"No org","user":null,"folder":null,"org":null,"collections":null,"uris":[],"type":"Login"}]`, syntheticItemID)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+nullCollections)
	items, err = r.List(ctx)
	if err != nil || len(items) != 1 || items[0].Name != "No org" {
		t.Fatalf("null org/collections list: %v %v", items, err)
	}

	// The strict decode still rejects an unknown field.
	unknown := fmt.Appendf(nil, `[{"id":%q,"name":"n","user":null,"folder":null,"uris":[],"type":"Login","bogus":true}]`, syntheticItemID)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+string(unknown))
	if _, err := r.List(ctx); !errors.Is(err, errInvalid) {
		t.Fatalf("unknown field accepted: %v", err)
	}
}

func TestParseErrorCode(t *testing.T) {
	cases := []struct{ stderr, want string }{
		{`{"code":"reprompt_required","message":"please"}`, "reprompt_required"},
		{`{"code":"not_found"}`, "not_found"},
		{`{"message":"no code"}`, ""},
		{`not json`, ""},
		{`{"code":"Bad-Code"}`, ""},
		{`{"code":5}`, ""},
		{``, ""},
	}
	for _, c := range cases {
		if got := parseErrorCode([]byte(c.stderr)); got != c.want {
			t.Fatalf("parseErrorCode(%q)=%q want %q", c.stderr, got, c.want)
		}
	}
}

// TestRBWErrorCodes checks the mapping from the stable rbw-ng codes to broker
// sentinels. The non-interactive and JSON environment makes rbw fail at once.
func TestRBWErrorCodes(t *testing.T) {
	cases := []struct {
		code string
		want error
	}{
		{"reprompt_required", errRepromptRequired},
		{"not_found", errItemNotFound},
		{"locked", errVaultLocked},
		{"vault_locked", errVaultLocked},
	}
	for _, c := range cases {
		r, command := rbwBackend(t)
		setRBWUnlocked(t, command, true)
		r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_STDERR_CODE="+c.code)
		if _, err := r.Extract(context.Background(), syntheticItemID, []string{"saved-password"}); !errors.Is(err, c.want) {
			t.Fatalf("Extract with %q: %v", c.code, err)
		}
		if _, err := r.Code(context.Background(), syntheticItemID); !errors.Is(err, c.want) {
			t.Fatalf("Code with %q: %v", c.code, err)
		}
	}
}

// TestRepromptItemKeepsMatching checks that one item which asks for the master
// password again does not fail the whole match index. The item still matches
// from its list metadata; reading its secret reports reprompt-required.
func TestRepromptItemKeepsMatching(t *testing.T) {
	r, _ := indexRBW(t, []string{
		listEntry(1, "plain", "https://paypal.com/"),
		listEntry(2, "protected", "https://paypal.com/"),
	}, nil)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_REPROMPT_ID="+idN(2))
	got := matchIDs(t, r, "https://paypal.com/")
	if len(got) != 2 {
		t.Fatalf("matches = %v, want two", got)
	}
	if _, err := r.Extract(context.Background(), idN(2), []string{"saved-password"}); !errors.Is(err, errRepromptRequired) {
		t.Fatalf("reprompt item extract: %v", err)
	}
}

func TestRepromptReachesExplorerAndNativeCodes(t *testing.T) {
	a := &explorerAdapter{b: &Broker{}}
	ctx := context.Background()
	if got := a.backendCode(ctx, errRepromptRequired); got != "reprompt-required" {
		t.Fatalf("explorer reprompt code = %q", got)
	}
	if got := a.failCode(ctx, errItemNotFound); got != "item-not-found" {
		t.Fatalf("explorer not-found code = %q", got)
	}
	if got := a.failCode(ctx, errVaultLocked); got != "vault-locked" {
		t.Fatalf("explorer locked code = %q", got)
	}
	if got := extractCode(errRepromptRequired); got != "reprompt-required" {
		t.Fatalf("native reprompt code = %q", got)
	}
	if got := extractCode(errItemNotFound); got != "item-not-found" {
		t.Fatalf("native not-found code = %q", got)
	}
	if got := extractCode(errVaultLocked); got != "vault-locked" {
		t.Fatalf("native locked code = %q", got)
	}
}
