package broker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"regexp"
	"sync"
	"time"
	"unicode/utf8"
)

// Vault explorer on the broker side: the adapter for the Dux socket, and the
// active-origin hint that the broker asks of the connected extensions.

// explorerBackend is implemented by backends that can serve the explorer.
// *RBWBackend does. Fixtures without it make the explorer unavailable.
type explorerBackend interface {
	List(context.Context) ([]ExplorerItem, error)
	Password(context.Context, string) ([]byte, error)
}

// AttachExplorer lets the Dux socket serve the vault explorer from b.
func (b *Broker) AttachExplorer(d *DuxServer) { d.SetExplorer(explorerAdapter{b}) }

type explorerAdapter struct{ b *Broker }

// failCode maps a backend failure: locked when rbw is not unlocked now.
func (a explorerAdapter) failCode(ctx context.Context) string {
	if !a.b.backend.Ready(ctx) {
		return "vault-locked"
	}
	return "unavailable"
}

func (a explorerAdapter) Open(ctx context.Context) ([]ExplorerItem, *string, string) {
	be, ok := a.b.backend.(explorerBackend)
	if !ok {
		return nil, nil, "unavailable"
	}
	if !a.b.backend.Ready(ctx) {
		return nil, nil, "vault-locked"
	}
	hintCh := make(chan *string, 1)
	go func() { hintCh <- a.b.activeOriginHint(ctx) }()
	items, err := be.List(ctx)
	if err != nil {
		<-hintCh
		return nil, nil, a.failCode(ctx)
	}
	return items, <-hintCh, ""
}

func (a explorerAdapter) Password(ctx context.Context, itemID string) ([]byte, string) {
	be, ok := a.b.backend.(explorerBackend)
	if !ok {
		return nil, "unavailable"
	}
	if !a.b.backend.Ready(ctx) {
		return nil, "vault-locked"
	}
	items, err := be.List(ctx)
	if err != nil {
		return nil, a.failCode(ctx)
	}
	found := false
	for _, item := range items {
		if item.ID == itemID {
			found = true
			break
		}
	}
	if !found {
		return nil, "item-not-found"
	}
	pw, err := be.Password(ctx, itemID)
	if err != nil {
		return nil, a.failCode(ctx)
	}
	return pw, ""
}

// Active-origin hint.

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
}

type hintAnswer struct {
	origin    string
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
	if len(f) != 5 || required(f, "version", "type", "requestId", "origin", "focusedAt") != nil {
		return id, hintAnswer{}
	}
	var version, kind string
	if json.Unmarshal(f["version"], &version) != nil || version != Version ||
		json.Unmarshal(f["type"], &kind) != nil || kind != hintAnswerType {
		return id, hintAnswer{}
	}
	originNull := bytes.Equal(f["origin"], []byte("null"))
	timeNull := bytes.Equal(f["focusedAt"], []byte("null"))
	if originNull || timeNull {
		return id, hintAnswer{}
	}
	var origin string
	var at int64
	if json.Unmarshal(f["origin"], &origin) != nil || !ValidOrigin(origin) ||
		json.Unmarshal(f["focusedAt"], &at) != nil || at < 0 || at > 1<<53-1 {
		return id, hintAnswer{}
	}
	return id, hintAnswer{origin: origin, focusedAt: at, ok: true}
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

// activeOriginHint asks every associated session for its active origin and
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
						return &best.origin
					}
					return nil
				}
			}
		}
	}
	if best.ok {
		return &best.origin
	}
	return nil
}
