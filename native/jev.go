package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Ask Jev: the user clicks a button in the toolbar popup. The extension sends
// the labels and names of the visible inputs of one frame. The broker holds
// the API key, asks Jev (TypeSafe) one question set, and returns only the
// numbers of the inputs that Jev chose. The page text can try to steer the
// answer, so the broker checks every choice (see acceptJev).

// DefaultJevEndpoint is the only production endpoint.
const DefaultJevEndpoint = "https://api.typesafe.ai/v1/systemone"

// DefaultJevKeyFile is the managed credential file. It holds the key only.
const DefaultJevKeyFile = "/run/secrets/api_keys/typesafe_ai"

// DefaultJevModel is pinned. The moving alias jev-latest is not used.
const DefaultJevModel = "jev-1.14.0"

// DefaultJevMinConfidence is the lowest confidence of an accepted choice.
const DefaultJevMinConfidence = 0.8

const (
	// MaxJevInputs bounds the inputs of one form.
	MaxJevInputs     = 32
	jevTimeout       = 10 * time.Second
	jevMaxBody       = 256 << 10
	jevMaxKeyBytes   = 512
	jevOptionNone    = "none"
	jevQuestionUser  = "username"
	jevQuestionPass  = "password"
	jevQuestionLogin = "sign_in"
)

// Errors of the Jev client. The text is fixed. It never holds a key, a label
// or an input name.
var (
	// ErrJevUnavailable covers a missing key, a network error, a timeout, an
	// HTTP error and an answer of the wrong shape.
	ErrJevUnavailable = errors.New("jev-unavailable")
	// ErrJevNoFields means Jev answered, and no choice passed the checks.
	ErrJevNoFields = errors.New("jev-no-fields")
)

// JevInput describes one visible, editable input. It has no value.
type JevInput struct {
	Index        int      `json:"index"`
	Tag          string   `json:"tag"`
	Type         string   `json:"type"`
	Name         string   `json:"name"`
	ID           string   `json:"id"`
	Autocomplete string   `json:"autocomplete"`
	Placeholder  string   `json:"placeholder"`
	AriaLabel    string   `json:"ariaLabel"`
	Label        string   `json:"label"`
	InContainer  bool     `json:"inContainer"`
	Flags        []string `json:"flags"`
}

// JevForm is the whole payload: the container title, the text of its submit
// control, and at most 32 inputs. It has no value, URL or site name.
type JevForm struct {
	Title  string     `json:"title"`
	Submit string     `json:"submit"`
	Inputs []JevInput `json:"inputs"`
}

// JevResult holds the accepted input numbers. Zero means none.
type JevResult struct {
	Username int
	Password int
	// SignIn is the Noul probability that the form is a sign-in form. It is
	// shown to the user. It is never a gate.
	SignIn float64
	Model  string
	// Tokens are the usage that Jev reports.
	InputTokens, OutputTokens int
}

// JevAsker is the Jev client. Fixture hosts supply a synthetic one.
type JevAsker interface {
	Ask(ctx context.Context, form JevForm) (JevResult, error)
}

var jevInputTypes = []string{"text", "email", "password", "search", "tel", "url", "number"}
var jevFlags = []string{"search", "captcha", "hidden", "disabled"}

func jevText(s string, max int) bool {
	return len(s) <= max && utf8.ValidString(s) && !strings.ContainsAny(s, "\x00\r\n")
}

// Valid checks the payload shape and bounds.
func (f JevForm) Valid() bool {
	if !jevText(f.Title, 200) || !jevText(f.Submit, 100) || len(f.Inputs) == 0 || len(f.Inputs) > MaxJevInputs {
		return false
	}
	seen := map[int]bool{}
	for _, in := range f.Inputs {
		if in.Index < 1 || in.Index > MaxJevInputs || seen[in.Index] || in.Tag != "input" || !slices.Contains(jevInputTypes, in.Type) {
			return false
		}
		seen[in.Index] = true
		if !jevText(in.Name, 128) || !jevText(in.ID, 128) || !jevText(in.Autocomplete, 128) || !jevText(in.Placeholder, 160) || !jevText(in.AriaLabel, 160) || !jevText(in.Label, 200) {
			return false
		}
		if in.Flags == nil || len(in.Flags) > len(jevFlags) {
			return false
		}
		flags := map[string]bool{}
		for _, flag := range in.Flags {
			if !slices.Contains(jevFlags, flag) || flags[flag] {
				return false
			}
			flags[flag] = true
		}
	}
	return true
}

func (f JevForm) input(index int) (JevInput, bool) {
	for _, in := range f.Inputs {
		if in.Index == index {
			return in, true
		}
	}
	return JevInput{}, false
}

// blocked is true for an input that never gets a value from Jev's answer.
func (in JevInput) blocked() bool {
	return in.Type == "search" || len(in.Flags) > 0
}

// jevChoiceOK checks one choice against the form. The page controls the text,
// so these rules do not depend on the model: the index must be one that was
// sent, a blocked input is never accepted, a password choice must be
// type=password, and a username choice must not be.
func jevChoiceOK(form JevForm, role string, index int) bool {
	in, ok := form.input(index)
	if !ok || in.blocked() {
		return false
	}
	if role == jevQuestionPass {
		return in.Type == "password"
	}
	return in.Type != "password"
}

// CheckJevResult applies the same rules again to a result. The broker calls it
// on whatever a JevAsker returns.
func CheckJevResult(form JevForm, r JevResult) bool {
	if r.Username == 0 && r.Password == 0 {
		return false
	}
	if r.Username != 0 && (!jevChoiceOK(form, jevQuestionUser, r.Username) || r.Username == r.Password) {
		return false
	}
	if r.Password != 0 && !jevChoiceOK(form, jevQuestionPass, r.Password) {
		return false
	}
	return r.SignIn >= 0 && r.SignIn <= 1
}

// JevClient asks the real API. The key file is read for each request. The
// key never goes to a log, an error or the extension.
type JevClient struct {
	KeyFile       string
	Model         string
	MinConfidence float64
	// Endpoint is for tests. Empty means DefaultJevEndpoint.
	Endpoint string
	// HTTP is for tests. Nil means a client with the 10 s timeout and no redirect.
	HTTP *http.Client
	// Logf writes one fixed-reason line per failure. Nil is silent.
	Logf func(format string, args ...any)
	// Diag writes one "diag:" line for every request, with the confidences. Nil
	// is silent. It never gets the payload, a label, a name or the key.
	Diag func(format string, args ...any)
	// Timeout is for tests. Zero means 10 s.
	Timeout time.Duration
}

func (c *JevClient) fail(ctx context.Context, reason string) error {
	if c.Logf != nil {
		c.Logf("jev: failed reason=%s", reason)
	}
	if c.Diag != nil {
		c.Diag("diag: jev origin=%s result=%s", diagOrigin(ctx), reason)
	}
	return ErrJevUnavailable
}

func (c *JevClient) noFields(ctx context.Context, reason string, user, pass string) error {
	if c.Logf != nil {
		c.Logf("jev: no-fields reason=%s", reason)
	}
	if c.Diag != nil {
		c.Diag("diag: jev origin=%s result=%s username=%s password=%s", diagOrigin(ctx), reason, user, pass)
	}
	return ErrJevNoFields
}

var keyPattern = regexp.MustCompile(`^[\x21-\x7e]+$`)

// readJevKey reads the key file. The file holds one token and may end in LF.
func readJevKey(path string) ([]byte, bool) {
	file, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, false
	}
	data, err := io.ReadAll(io.LimitReader(file, jevMaxKeyBytes+1))
	if err != nil || len(data) > jevMaxKeyBytes {
		clear(data)
		return nil, false
	}
	key := bytes.TrimSpace(data)
	if len(key) == 0 || !keyPattern.Match(key) {
		clear(data)
		return nil, false
	}
	return key, true
}

func jevOptionName(index int) string { return "input " + strconv.Itoa(index) }

// request builds the one request. It has no value, no URL and no site name.
func (c *JevClient) request(form JevForm) ([]byte, error) {
	instructionsUser := "Which input in `form.inputs` is the field where a person types the username, email address, or phone number to sign in to an existing account? Search boxes, newsletter boxes, captcha boxes and fields for other tasks are not that field. Answer none if no input is that field."
	instructionsPass := "Which input in `form.inputs` is the field where a person types the current password to sign in to an existing account? Search boxes, captcha boxes and fields for other tasks are not that field. Answer none if no input is that field."
	options := func() map[string]string {
		criteria := map[string]string{}
		for _, in := range form.Inputs {
			criteria[jevOptionName(in.Index)] = fmt.Sprintf("The input with index %d in form.inputs.", in.Index)
		}
		criteria[jevOptionNone] = "No input is that field."
		return criteria
	}
	body := map[string]any{
		"model": c.Model,
		"state": map[string]any{"form": form},
		"questions": map[string]any{
			jevQuestionUser: map[string]any{"type": "choice", "instructions": instructionsUser, "criteria": options()},
			jevQuestionPass: map[string]any{"type": "choice", "instructions": instructionsPass, "criteria": options()},
			jevQuestionLogin: map[string]any{"type": "noul", "instructions": "Is `form` a form for signing in to an existing account? A newsletter form, a search form and a sign-up form are not sign-in forms.",
				"criteria": map[string]string{"true": "The form asks for the credentials of an existing account.", "false": "The form has another purpose."}},
		},
	}
	return json.Marshal(body)
}

type jevChoiceAnswer struct {
	Type          string              `json:"type"`
	Choice        *string             `json:"choice"`
	Confidence    *float64            `json:"confidence"`
	Probabilities map[string]*float64 `json:"probabilities"`
}
type jevNoulAnswer struct {
	Type string   `json:"type"`
	Noul *float64 `json:"noul"`
}
type jevUsage struct {
	InputTokens  *int `json:"input_tokens"`
	OutputTokens *int `json:"output_tokens"`
}

func unit(v *float64) bool { return v != nil && !math.IsNaN(*v) && *v >= 0 && *v <= 1 }

// parseChoice checks one Choice answer against the options that were sent.
func parseJevChoice(raw json.RawMessage, options map[string]bool) (string, float64, bool) {
	var a jevChoiceAnswer
	if json.Unmarshal(raw, &a) != nil || a.Type != "choice" || a.Choice == nil || !options[*a.Choice] || !unit(a.Confidence) || len(a.Probabilities) != len(options) {
		return "", 0, false
	}
	for name, p := range a.Probabilities {
		if !options[name] || !unit(p) {
			return "", 0, false
		}
	}
	return *a.Choice, *a.Confidence, true
}

func (c *JevClient) acceptChoice(form JevForm, role, choice string, confidence float64) (int, bool) {
	if choice == jevOptionNone {
		return 0, true
	}
	index, err := strconv.Atoi(strings.TrimPrefix(choice, "input "))
	if err != nil || confidence < c.minConfidence() || !jevChoiceOK(form, role, index) {
		return 0, false
	}
	return index, true
}

func (c *JevClient) minConfidence() float64 {
	if c.MinConfidence <= 0 || c.MinConfidence > 1 {
		return DefaultJevMinConfidence
	}
	return c.MinConfidence
}

// Ask sends one request and returns the checked answer. It never retries.
func (c *JevClient) Ask(ctx context.Context, form JevForm) (JevResult, error) {
	var result JevResult
	if !form.Valid() {
		return result, c.fail(ctx, "invalid-form")
	}
	key, ok := readJevKey(c.KeyFile)
	if !ok {
		return result, c.fail(ctx, "key-unreadable")
	}
	defer clear(key)
	payload, err := c.request(form)
	if err != nil {
		return result, c.fail(ctx, "request-build")
	}
	timeout := c.Timeout
	if timeout <= 0 {
		timeout = jevTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	endpoint := c.Endpoint
	if endpoint == "" {
		endpoint = DefaultJevEndpoint
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return result, c.fail(ctx, "request-build")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+string(key))
	client := c.HTTP
	if client == nil {
		client = &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	resp, err := client.Do(req)
	if err != nil {
		var netErr net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			return result, c.fail(ctx, "timeout")
		}
		return result, c.fail(ctx, "network")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		switch {
		case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
			return result, c.fail(ctx, "http-auth")
		case resp.StatusCode == http.StatusTooManyRequests:
			return result, c.fail(ctx, "http-rate")
		case resp.StatusCode >= 500:
			return result, c.fail(ctx, "http-server")
		}
		return result, c.fail(ctx, "http-other")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, jevMaxBody+1))
	if err != nil {
		var netErr net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
			return result, c.fail(ctx, "timeout")
		}
		return result, c.fail(ctx, "network")
	}
	if len(data) > jevMaxBody {
		return result, c.fail(ctx, "bad-response")
	}
	return c.parse(ctx, form, data)
}

// parse checks the answer shape strictly and applies the acceptance rules.
func (c *JevClient) parse(ctx context.Context, form JevForm, data []byte) (JevResult, error) {
	var result JevResult
	if !utf8.Valid(data) || checkJSON(json.NewDecoder(bytes.NewReader(data)), 0) != nil {
		return result, c.fail(ctx, "bad-response")
	}
	var top struct {
		Model   *string                    `json:"model"`
		Answers map[string]json.RawMessage `json:"answers"`
		Usage   *jevUsage                  `json:"usage"`
	}
	if json.Unmarshal(data, &top) != nil || top.Model == nil || len(*top.Model) > 64 || len(top.Answers) != 3 {
		return result, c.fail(ctx, "bad-response")
	}
	options := map[string]bool{jevOptionNone: true}
	for _, in := range form.Inputs {
		options[jevOptionName(in.Index)] = true
	}
	userChoice, userConfidence, ok1 := parseJevChoice(top.Answers[jevQuestionUser], options)
	passChoice, passConfidence, ok2 := parseJevChoice(top.Answers[jevQuestionPass], options)
	var noul jevNoulAnswer
	if !ok1 || !ok2 || json.Unmarshal(top.Answers[jevQuestionLogin], &noul) != nil || noul.Type != "noul" || !unit(noul.Noul) {
		return result, c.fail(ctx, "bad-response")
	}
	result.Model = *top.Model
	result.SignIn = *noul.Noul
	if top.Usage != nil && top.Usage.InputTokens != nil && top.Usage.OutputTokens != nil {
		result.InputTokens, result.OutputTokens = *top.Usage.InputTokens, *top.Usage.OutputTokens
	}
	reason := "none-chosen"
	user, userOK := c.acceptChoice(form, jevQuestionUser, userChoice, userConfidence)
	pass, passOK := c.acceptChoice(form, jevQuestionPass, passChoice, passConfidence)
	if !userOK || !passOK {
		reason = "rejected"
		if (userChoice != jevOptionNone && userConfidence < c.minConfidence()) || (passChoice != jevOptionNone && passConfidence < c.minConfidence()) {
			reason = "low-confidence"
		}
	}
	// A rejected choice is dropped. The other choice can still stand.
	if user != 0 && user == pass {
		user = 0
	}
	result.Username, result.Password = user, pass
	if user == 0 && pass == 0 {
		return JevResult{}, c.noFields(ctx, reason, fmt.Sprintf("%s@%.2f", userChoice, userConfidence), fmt.Sprintf("%s@%.2f", passChoice, passConfidence))
	}
	if c.Diag != nil {
		c.Diag("diag: jev origin=%s result=ok username=%s@%.2f password=%s@%.2f sign-in=%.2f model=%s tokens=%d/%d", diagOrigin(ctx),
			userChoice, userConfidence, passChoice, passConfidence, result.SignIn, result.Model, result.InputTokens, result.OutputTokens)
	}
	return result, nil
}

// askJev runs one Ask Jev request. One request runs at a time. A failure gives
// a fixed code and the client logs one line. The payload is never logged.
func (s *Session) askJev(ctx context.Context, origin string, form JevForm) (*JevWire, string) {
	b := s.broker
	if b.config.Jev == nil {
		return nil, "unsupported-operation"
	}
	if !b.jevBusy.CompareAndSwap(false, true) {
		return nil, "jev-unavailable"
	}
	defer b.jevBusy.Store(false)
	result, err := b.config.Jev.Ask(withDiagOrigin(ctx, origin), form)
	switch {
	case errors.Is(err, ErrJevNoFields):
		return nil, "jev-no-fields"
	case err != nil:
		return nil, "jev-unavailable"
	case !CheckJevResult(form, result):
		b.config.Logf("jev: no-fields reason=failed-check")
		return nil, "jev-no-fields"
	}
	wire := &JevWire{SignIn: math.Round(result.SignIn*100) / 100}
	if result.Username != 0 {
		wire.Username = &result.Username
	}
	if result.Password != 0 {
		wire.Password = &result.Password
	}
	return wire, ""
}

// mappingCode maps a mapping store error to a fixed native error code.
func mappingCode(err error) string {
	switch {
	case errors.Is(err, ErrMappingsFull):
		return "mappings-full"
	case errors.Is(err, errInvalid):
		return "invalid-request"
	}
	return "mappings-unavailable"
}
