package broker

import (
	"context"
	"os"
	"testing"
)

// TestLiveJev sends ONE synthetic payload to the real service with the real key
// file. It runs only when PASSSMAN_LIVE_JEV=1. The payload has made-up generic
// fields: no site data. It prints the Diag line only: choices, confidences, the
// model and the token counts. Never the key, never the payload.
func TestLiveJev(t *testing.T) {
	if os.Getenv("PASSSMAN_LIVE_JEV") != "1" {
		t.Skip("set PASSSMAN_LIVE_JEV=1 for the one live check")
	}
	form := JevForm{Title: "Member area", Submit: "Continue", Inputs: []JevInput{
		{Index: 1, Tag: "input", Type: "search", Name: "q", Placeholder: "Search the help pages", Label: "Search", Flags: []string{"search"}},
		{Index: 2, Tag: "input", Type: "text", Name: "account", Autocomplete: "username", Label: "Phone number or email", InContainer: true, Flags: []string{}},
		{Index: 3, Tag: "input", Type: "password", Name: "secret", Autocomplete: "current-password", Label: "Password", InContainer: true, Flags: []string{}},
		{Index: 4, Tag: "input", Type: "email", Name: "news", Placeholder: "Your email for our newsletter", Label: "", Flags: []string{}},
	}}
	var lines []string
	client := &JevClient{KeyFile: DefaultJevKeyFile, Model: DefaultJevModel, MinConfidence: DefaultJevMinConfidence,
		Logf: func(format string, args ...any) { lines = append(lines, "log: "+sprintf(format, args...)) },
		Diag: func(format string, args ...any) { lines = append(lines, sprintf(format, args...)) }}
	got, err := client.Ask(withDiagOrigin(context.Background(), "https://live-check.example.invalid"), form)
	for _, line := range lines {
		t.Log(line)
	}
	if err != nil {
		t.Fatalf("live check failed: %v", err)
	}
	t.Logf("accepted: username=input %d, password=input %d, sign-in=%.2f, model=%s, tokens in/out=%d/%d", got.Username, got.Password, got.SignIn, got.Model, got.InputTokens, got.OutputTokens)
	if got.Username != 2 || got.Password != 3 {
		t.Fatalf("unexpected choice")
	}
}
