package broker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"regexp"
	"slices"
	"sync"
	"time"
	"unicode/utf8"
)

// Vault explorer on the broker side: the adapter for the Dux socket, and the
// active-tab URL hint that the broker asks of the connected extensions.

// explorerBackend is implemented by backends that can serve the explorer.
// *RBWBackend does. Fixtures without it make the explorer unavailable.
type explorerBackend interface {
	List(context.Context) ([]ExplorerItem, error)
	ExplorerMatches(context.Context, string) (map[string]struct{}, error)
	Password(context.Context, string) ([]byte, error)
	Notes(context.Context, string) ([]byte, error)
	Details(context.Context, string) (ItemDetails, error)
	Field(context.Context, string, int) ([]byte, error)
}

// ExplorerFlags are the per-item copy affordances that the explorer list
// needs. They come from the match index and hold no secret.
type ExplorerFlags struct {
	HasPassword bool
	HasTotp     bool
}

// explorerFlagsBackend is implemented by backends that can report the flags of
// every login from an already-built match index. *RBWBackend does. The ready
// form never builds or waits; explorer-open stays off the index path.
type explorerFlagsBackend interface {
	ExplorerFlagsReady() (map[string]ExplorerFlags, bool)
}

// totpPeriodBackend reads the TOTP period of one item without keeping the
// secret. *RBWBackend does.
type totpPeriodBackend interface {
	TOTPPeriod(context.Context, string) (int, error)
}

// syncBackend runs rbw sync and rebuilds the match index. *RBWBackend does.
type syncBackend interface {
	Sync(context.Context) error
}

// AttachExplorer lets the Dux socket serve the vault explorer from b.
func (b *Broker) AttachExplorer(d *DuxServer) {
	a := &explorerAdapter{b: b}
	b.explorer = a
	d.SetExplorer(a)
}

// explorerAdapter is the broker side of the explorer. It keeps the item list
// of one explorer session (id to type) and drops it on close, a new open, a
// lock, a sleep or a disconnect.
type explorerAdapter struct {
	b       *Broker
	mu      sync.Mutex
	session map[string]string
	// periods caches the TOTP period per item for this open, so a refresh
	// runs only `rbw code`, not another `rbw get --raw`.
	periods map[string]int
	// gen tags the current open. A close or a newer open bumps it, so an older
	// open that finishes late cannot install its list.
	gen uint64
}

// beginOpen bumps the open generation and returns it.
func (a *explorerAdapter) beginOpen() uint64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.gen++
	a.periods = nil
	return a.gen
}

// setSession installs s only when gen is the current open generation.
func (a *explorerAdapter) setSession(gen uint64, s map[string]string) {
	a.mu.Lock()
	if gen == a.gen {
		a.session = s
	}
	a.mu.Unlock()
}

// Close drops the explorer session item list and invalidates any open in flight.
func (a *explorerAdapter) Close() {
	a.mu.Lock()
	a.gen++
	a.session = nil
	a.periods = nil
	a.mu.Unlock()
}

// itemType returns the stored type of itemID, or false when the session is
// closed or does not hold the item.
func (a *explorerAdapter) itemType(itemID string) (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.session == nil {
		return "", false
	}
	t, ok := a.session[itemID]
	return t, ok
}

// addItem records a newly created item in the open explorer session so its
// details and one-time code load without re-opening the list.
func (a *explorerAdapter) addItem(itemID, itemType string) {
	a.mu.Lock()
	if a.session != nil && itemID != "" {
		a.session[itemID] = itemType
	}
	a.mu.Unlock()
}

// removeItem drops a deleted item from the open explorer session.
func (a *explorerAdapter) removeItem(itemID string) {
	a.mu.Lock()
	if a.session != nil {
		delete(a.session, itemID)
	}
	if a.periods != nil {
		delete(a.periods, itemID)
	}
	a.mu.Unlock()
}

// failCode maps a backend failure: the stable rbw-ng code when it is one the
// explorer reports, else locked when rbw is not unlocked now, else unavailable.
func (a *explorerAdapter) failCode(ctx context.Context, err error) string {
	switch {
	case errors.Is(err, errRepromptRequired):
		return "reprompt-required"
	case errors.Is(err, errItemNotFound):
		return "item-not-found"
	case errors.Is(err, errVaultLocked):
		return "vault-locked"
	}
	if !a.b.backend.Ready(ctx) {
		return "vault-locked"
	}
	return "unavailable"
}

func (a *explorerAdapter) Open(ctx context.Context) ([]ExplorerItem, *string, string) {
	be, ok := a.b.backend.(explorerBackend)
	if !ok {
		return nil, nil, "unavailable"
	}
	gen := a.beginOpen()
	if !a.b.backend.Ready(ctx) {
		a.setSession(gen, nil)
		return nil, nil, "vault-locked"
	}
	hintCh := make(chan *string, 1)
	go func() { hintCh <- a.b.activeOriginHint(ctx) }()
	items, err := be.List(ctx)
	if err != nil {
		<-hintCh
		a.setSession(gen, nil)
		return nil, nil, a.failCode(ctx, err)
	}
	// Flags come from the match index, but only when it is already built: an
	// explorer open must never wait for the index. A Note always reports false.
	// When the index is not ready the list still opens, with the flags false.
	if fb, ok := a.b.backend.(explorerFlagsBackend); ok {
		if flags, ready := fb.ExplorerFlagsReady(); ready {
			for i := range items {
				if flags[items[i].ID].HasPassword {
					items[i].HasPassword = true
				}
				if flags[items[i].ID].HasTotp {
					items[i].HasTotp = true
				}
			}
		}
	}
	sess := make(map[string]string, len(items))
	for _, it := range items {
		sess[it.ID] = it.Type
	}
	a.setSession(gen, sess)
	hintURL := <-hintCh
	if hintURL == nil {
		return items, nil, ""
	}
	origin, ok := frameURLOrigin(*hintURL)
	if !ok {
		return items, nil, ""
	}
	ids, err := be.ExplorerMatches(ctx, *hintURL)
	if err != nil {
		a.setSession(gen, nil)
		return nil, nil, a.failCode(ctx, err)
	}
	// Keep the result of this open separate from the backend's metadata.
	marked := slices.Clone(items)
	for i := range marked {
		_, matched := ids[marked[i].ID]
		marked[i].HintMatch = &matched
	}
	return marked, &origin, ""
}

func validHintURL(raw string) bool {
	_, ok := parseFrameURL(raw, "")
	return ok
}

func frameURLOrigin(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", false
	}
	origin := u.Scheme + "://" + u.Host
	return origin, ValidOrigin(origin)
}

// checkItem confirms that itemID is in the session list with one of the allowed
// types ("login", "note"). It returns the backend or a code.
func (a *explorerAdapter) checkItem(ctx context.Context, itemID string, types ...string) (explorerBackend, string) {
	t, ok := a.itemType(itemID)
	if !ok || !slices.Contains(types, t) {
		return nil, "item-not-found"
	}
	be, ok := a.b.backend.(explorerBackend)
	if !ok {
		return nil, "unavailable"
	}
	if !a.b.backend.Ready(ctx) {
		return nil, "vault-locked"
	}
	return be, ""
}

// backendCode maps a Details or Field failure to a wire code.
func (a *explorerAdapter) backendCode(ctx context.Context, err error) string {
	switch {
	case errors.Is(err, errTooLarge):
		return "too-large"
	case errors.Is(err, errFieldNotFound):
		return "field-not-found"
	}
	return a.failCode(ctx, err)
}

func (a *explorerAdapter) Password(ctx context.Context, itemID string) ([]byte, string) {
	be, code := a.checkItem(ctx, itemID, "login")
	if code != "" {
		return nil, code
	}
	pw, err := be.Password(ctx, itemID)
	if err != nil {
		if errors.Is(err, errNoPassword) {
			return nil, "no-password"
		}
		return nil, a.failCode(ctx, err)
	}
	return pw, ""
}

func (a *explorerAdapter) Details(ctx context.Context, itemID string) (ItemDetails, string) {
	be, code := a.checkItem(ctx, itemID, "login", "note")
	if code != "" {
		return ItemDetails{}, code
	}
	det, err := be.Details(ctx, itemID)
	if err != nil {
		return ItemDetails{}, a.backendCode(ctx, err)
	}
	return det, ""
}

func (a *explorerAdapter) Field(ctx context.Context, itemID string, index int) ([]byte, string) {
	be, code := a.checkItem(ctx, itemID, "login", "note")
	if code != "" {
		return nil, code
	}
	val, err := be.Field(ctx, itemID, index)
	if err != nil {
		return nil, a.backendCode(ctx, err)
	}
	return val, ""
}

// Copy reads one secret value and writes it to the clipboard through the
// broker. The value never leaves the broker. ClearAfter above zero sets the
// clipboard clear time.
func (a *explorerAdapter) Copy(ctx context.Context, itemID, what string, index, clearAfter int) string {
	t, ok := a.itemType(itemID)
	if !ok {
		return "item-not-found"
	}
	switch what {
	case "password", "totp":
		if t != "login" {
			return "item-not-found"
		}
	case "notes", "field":
		if t != "login" && t != "note" {
			return "item-not-found"
		}
	default:
		return "unavailable"
	}
	be, ok := a.b.backend.(explorerBackend)
	if !ok {
		return "unavailable"
	}
	if !a.b.backend.Ready(ctx) {
		return "vault-locked"
	}
	var val []byte
	var err error
	switch what {
	case "password":
		val, err = be.Password(ctx, itemID)
	case "notes":
		val, err = be.Notes(ctx, itemID)
	case "field":
		val, err = be.Field(ctx, itemID, index)
	case "totp":
		tb, ok := a.b.backend.(totpBackend)
		if !ok {
			return "unavailable"
		}
		val, err = tb.Code(ctx, itemID)
	}
	defer clear(val)
	if err != nil {
		switch {
		case errors.Is(err, errNoPassword):
			return "no-password"
		case errors.Is(err, errFieldNotFound):
			return "field-not-found"
		case errors.Is(err, errTooLarge):
			return "too-large"
		}
		return a.failCode(ctx, err)
	}
	if len(val) == 0 && what == "password" {
		return "no-password"
	}
	if a.b.clipboard == nil {
		return "clipboard-unavailable"
	}
	if err := a.b.clipboard.Copy(val, clearAfter); err != nil {
		return "clipboard-unavailable"
	}
	return ""
}

// TOTP reads the current one-time code and its period. It returns the code
// buffer, the period and the seconds left. The caller clears the code.
func (a *explorerAdapter) TOTP(ctx context.Context, itemID string) ([]byte, int, int, string) {
	if _, code := a.checkItem(ctx, itemID, "login"); code != "" {
		return nil, 0, 0, code
	}
	tb, ok := a.b.backend.(totpBackend)
	if !ok {
		return nil, 0, 0, "unavailable"
	}
	a.mu.Lock()
	period := a.periods[itemID]
	a.mu.Unlock()
	if period <= 0 {
		pb, ok := a.b.backend.(totpPeriodBackend)
		if !ok {
			return nil, 0, 0, "unavailable"
		}
		p, err := pb.TOTPPeriod(ctx, itemID)
		if err != nil {
			if errors.Is(err, errNoTOTP) {
				return nil, 0, 0, "no-totp"
			}
			return nil, 0, 0, a.failCode(ctx, err)
		}
		period = p
		if period > 0 {
			a.mu.Lock()
			if a.periods == nil {
				a.periods = map[string]int{}
			}
			a.periods[itemID] = period
			a.mu.Unlock()
		}
	}
	code, err := tb.Code(ctx, itemID)
	if err != nil {
		return nil, 0, 0, a.failCode(ctx, err)
	}
	if period <= 0 {
		period = 30
	}
	remaining := period - int(time.Now().Unix()%int64(period))
	if remaining <= 0 {
		remaining = period
	}
	return code, period, remaining, ""
}

// Sync runs rbw sync and rebuilds the match index.
func (a *explorerAdapter) Sync(ctx context.Context) string {
	sb, ok := a.b.backend.(syncBackend)
	if !ok {
		return "unavailable"
	}
	if !a.b.backend.Ready(ctx) {
		return "vault-locked"
	}
	if err := sb.Sync(ctx); err != nil {
		if !a.b.backend.Ready(ctx) {
			return "vault-locked"
		}
		return "sync-failed"
	}
	return ""
}

// Active-tab URL hint.

const hintQueryType = "native-active-origin-query"
const hintAnswerType = "native-active-origin"

// hintTimeout is the most the broker waits for all sessions together.
var hintTimeout = time.Second

var hintRequestID = regexp.MustCompile(`^h-[A-Za-z0-9-]{1,62}$`)

// sessionLink is the outbound path of one live native session. Serve
// registers it and removes it when the connection ends.
type sessionLink struct {
	send    func(v any) error
	mu      sync.Mutex
	waiting map[string]chan hintAnswer
	// sendMu serializes state pushes for this link and keeps their order.
	sendMu    sync.Mutex
	stateSent uint64
}

// sendState sends one native-state message. It drops a message that is older
// than one already sent, so a slow relay never sees the state go backwards.
func (l *sessionLink) sendState(seq uint64, msg nativeStateMsg) {
	l.sendMu.Lock()
	defer l.sendMu.Unlock()
	if seq <= l.stateSent {
		return
	}
	l.stateSent = seq
	_ = l.send(msg)
}

type hintAnswer struct {
	url       string
	focusedAt int64
	ok        bool // false means null or a bad answer
}

// sessionLinks maps *Session to its *sessionLink.
var sessionLinks sync.Map

func newSessionLink(send func(any) error) *sessionLink {
	return &sessionLink{send: send, waiting: map[string]chan hintAnswer{}}
}

type hintQueryMsg struct {
	Version   string `json:"version"`
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
}

// ask sends one query and waits for its answer or ctx. Any failure is null.
func (l *sessionLink) ask(ctx context.Context) hintAnswer {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return hintAnswer{}
	}
	id := "h-" + hex.EncodeToString(raw[:])
	ch := make(chan hintAnswer, 1)
	l.mu.Lock()
	l.waiting[id] = ch
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		delete(l.waiting, id)
		l.mu.Unlock()
	}()
	if l.send(hintQueryMsg{Version, hintQueryType, id}) != nil {
		return hintAnswer{}
	}
	select {
	case a := <-ch:
		return a
	case <-ctx.Done():
		return hintAnswer{}
	}
}

// deliver routes one answer frame to its waiting query. It never fails the
// session: an answer that is bad or has no waiting query counts as null or is
// dropped.
func (l *sessionLink) deliver(data []byte) {
	id, a := parseHintAnswer(data)
	if id == "" {
		return
	}
	l.mu.Lock()
	ch := l.waiting[id]
	delete(l.waiting, id)
	l.mu.Unlock()
	if ch != nil {
		ch <- a
	}
}

// parseHintAnswer returns the request ID when it can be read, and the answer.
// A bad answer gives a not-ok answer, with the ID if that is valid.
func parseHintAnswer(data []byte) (string, hintAnswer) {
	if len(data) == 0 || len(data) > MaxMessageBytes || !utf8.Valid(data) {
		return "", hintAnswer{}
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(data, &f) != nil || f == nil {
		return "", hintAnswer{}
	}
	var id string
	if raw, has := f["requestId"]; !has || json.Unmarshal(raw, &id) != nil || !hintRequestID.MatchString(id) {
		return "", hintAnswer{}
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if checkJSON(dec, 0) != nil {
		return id, hintAnswer{}
	}
	if _, err := dec.Token(); err != io.EOF {
		return id, hintAnswer{}
	}
	if len(f) != 5 || required(f, "version", "type", "requestId", "url", "focusedAt") != nil {
		return id, hintAnswer{}
	}
	var version, kind string
	if json.Unmarshal(f["version"], &version) != nil || version != Version ||
		json.Unmarshal(f["type"], &kind) != nil || kind != hintAnswerType {
		return id, hintAnswer{}
	}
	urlNull := bytes.Equal(f["url"], []byte("null"))
	timeNull := bytes.Equal(f["focusedAt"], []byte("null"))
	if urlNull || timeNull {
		return id, hintAnswer{}
	}
	var rawURL string
	var at int64
	if json.Unmarshal(f["url"], &rawURL) != nil || !validHintURL(rawURL) ||
		json.Unmarshal(f["focusedAt"], &at) != nil || at < 0 || at > 1<<53-1 {
		return id, hintAnswer{}
	}
	return id, hintAnswer{url: rawURL, focusedAt: at, ok: true}
}

// peekFrameType reads only the "type" of a frame, or "" when it cannot.
func peekFrameType(data []byte) string {
	var t struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(data, &t) != nil {
		return ""
	}
	return t.Type
}

// activeOriginHint asks every associated session for its active tab URL and
// returns the answer with the largest focus time, or nil. It waits at most
// hintTimeout in all. The hint is only a filter and grants nothing.
func (b *Broker) activeOriginHint(ctx context.Context) *string {
	b.mu.Lock()
	var links []*sessionLink
	for s := range b.sessions {
		if !s.associated || s.closed {
			continue
		}
		if v, ok := sessionLinks.Load(s); ok {
			links = append(links, v.(*sessionLink))
		}
	}
	b.mu.Unlock()
	if len(links) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, hintTimeout)
	defer cancel()
	answers := make(chan hintAnswer, len(links))
	for _, l := range links {
		go func() { answers <- l.ask(ctx) }()
	}
	var best hintAnswer
	for range links {
		select {
		case a := <-answers:
			if a.ok && (!best.ok || a.focusedAt > best.focusedAt) {
				best = a
			}
		case <-ctx.Done():
			// Answers that already arrived are still in the channel.
			for {
				select {
				case a := <-answers:
					if a.ok && (!best.ok || a.focusedAt > best.focusedAt) {
						best = a
					}
				default:
					if best.ok {
						return &best.url
					}
					return nil
				}
			}
		}
	}
	if best.ok {
		return &best.url
	}
	return nil
}
