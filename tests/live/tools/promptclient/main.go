// promptclient is a synthetic Chrome-side client for the Passman live test.
// It starts the real relay (passsman-bridge) as Chrome does, with the
// extension origin as argv[1], and speaks the native protocol on the relay's
// stdin and stdout (four-byte little-endian length, JSON). It copies the wire
// types and the framing of the broker protocol, so the frames have the shape
// the broker expects. It has no dependency outside the Go standard library.
//
// Default flow: native-associate, native-match, native-approve for one item
// (the broker shows the Dux prompt), native-release (prints value lengths
// only), native-filled, native-cancel.
// -otp: after that login fill, a one-time code fill (plan operation "otp") on
// -otp-tab (default: the same tab), then release (prints the synthetic code),
// filled and cancel.
// -hint-url: answer native-active-origin-query with this URL (the explorer
// site hint). -hold: keep the session open this long at the end.
// native-state pushes are printed as they come.
package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"time"
)

// version is the native protocol version of the repository broker.
const version = "passsman/9"

// maxMessageBytes bounds one frame, as in the broker protocol.
const maxMessageBytes = 64_000

// The request types below mirror the JSON shape of the broker protocol.
type documentIdentity struct {
	DocumentID      *string `json:"documentId"`
	RegisteredNonce string  `json:"registeredNonce"`
	NavigationEpoch int64   `json:"navigationEpoch"`
	TopOrigin       string  `json:"topOrigin"`
	FrameOrigin     string  `json:"frameOrigin"`
	PrivateContext  bool    `json:"privateContext"`
}

type browserContext struct {
	documentIdentity
	TabID   int64 `json:"tabId"`
	FrameID int64 `json:"frameId"`
}

type operationIdentity struct {
	OperationID string `json:"operationId"`
	PlanDigest  string `json:"planDigest"`
}

type assignment struct {
	Handle string `json:"handle"`
	Role   string `json:"role"`
	Source string `json:"source"`
}

type fillPlan struct {
	operationIdentity
	GroupHandle string           `json:"groupHandle"`
	Revision    int64            `json:"revision"`
	Document    documentIdentity `json:"document"`
	Operation   string           `json:"operation"`
	Assignments []assignment     `json:"assignments"`
	Overwrite   string           `json:"overwrite"`
	Submit      bool             `json:"submit"`
}

type request struct {
	Version          string             `json:"version"`
	Type             string             `json:"type"`
	RequestID        string             `json:"requestId"`
	Context          *browserContext    `json:"context,omitempty"`
	Operation        *operationIdentity `json:"operation,omitempty"`
	Plan             *fillPlan          `json:"plan,omitempty"`
	GrantID          string             `json:"grantId,omitempty"`
	ItemID           string             `json:"itemId,omitempty"`
	FrameURL         string             `json:"frameUrl,omitempty"`
	Status           string             `json:"status,omitempty"`
	CompletedHandles []string           `json:"completedHandles,omitempty"`
}

type frame map[string]any

func readFrame(r io.Reader) ([]byte, error) {
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(head[:])
	if n == 0 || n > maxMessageBytes {
		return nil, fmt.Errorf("bad frame length %d", n)
	}
	data := make([]byte, n)
	_, err := io.ReadFull(r, data)
	return data, err
}

func writeFrame(w io.Writer, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(data) > maxMessageBytes {
		return fmt.Errorf("frame too large")
	}
	var head [4]byte
	binary.LittleEndian.PutUint32(head[:], uint32(len(data)))
	if _, err := w.Write(head[:]); err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func emit(step string, v any) {
	data, _ := json.Marshal(map[string]any{"step": step, "data": v, "at": time.Now().Format("15:04:05.000")})
	fmt.Println(string(data))
}

func main() {
	wrap := flag.String("wrap", "", "absolute path of a wrapper that runs the relay (nsjoin; empty: run it directly)")
	bridge := flag.String("bridge", "", "absolute path of passsman-bridge")
	origin := flag.String("origin", "", "extension origin, argv[1] of the relay")
	frameURL := flag.String("url", "https://www.example.com/login", "frame URL of the synthetic login page")
	itemName := flag.String("item", "", "item name to approve (default: first match)")
	matchOnly := flag.Bool("match-only", false, "stop after native-match")
	release := flag.Bool("release", true, "after approval, release the values and print their lengths")
	filled := flag.Bool("filled", true, "after release, send native-filled and native-cancel")
	timeout := flag.Duration("timeout", 120*time.Second, "how long to wait for the Dux answer")
	otp := flag.Bool("otp", false, "after the login fill, run a one-time code fill")
	otpTab := flag.Int64("otp-tab", -1, "tabId of the one-time code fill (default: same tab as the login)")
	otpDelay := flag.Duration("otp-delay", time.Second, "wait before the one-time code fill")
	hintURL := flag.String("hint-url", "", "URL for native-active-origin answers (explorer site hint)")
	hold := flag.Duration("hold", 0, "keep the session open this long before exit")
	flag.Parse()
	if *bridge == "" || *origin == "" {
		fmt.Fprintln(os.Stderr, "promptclient: -bridge and -origin are required")
		os.Exit(2)
	}
	u, err := url.Parse(*frameURL)
	if err != nil || u.Scheme == "" || u.Host == "" {
		fmt.Fprintln(os.Stderr, "promptclient: bad -url")
		os.Exit(2)
	}
	frameOrigin := u.Scheme + "://" + u.Host

	argv := []string{*bridge, *origin}
	if *wrap != "" {
		argv = append([]string{*wrap}, argv...)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		panic(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		panic(err)
	}
	if err = cmd.Start(); err != nil {
		fmt.Fprintf(os.Stderr, "promptclient: start relay: %v\n", err)
		os.Exit(1)
	}
	emit("relay-started", map[string]any{"pid": cmd.Process.Pid, "argv": argv})
	replies := make(chan frame, 16)
	exit := func(code int) {
		if *hold > 0 {
			emit("hold", hold.String())
			deadline := time.After(*hold)
		wait:
			for {
				select {
				case f, ok := <-replies:
					if !ok {
						break wait
					}
					emit("unexpected-frame", f)
				case <-deadline:
					break wait
				}
			}
		}
		_ = stdin.Close()
		done := make(chan struct{})
		go func() { _ = cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
		os.Exit(code)
	}

	go func() {
		defer close(replies)
		for {
			data, err := readFrame(stdout)
			if err != nil {
				if err != io.EOF {
					emit("relay-read-error", err.Error())
				}
				return
			}
			var f frame
			if json.Unmarshal(data, &f) != nil {
				emit("bad-frame", len(data))
				continue
			}
			switch f["type"] {
			case "native-active-origin-query":
				var answerURL, focusedAt any
				if *hintURL != "" {
					answerURL, focusedAt = *hintURL, time.Now().UnixMilli()
				}
				emit("active-origin-query", map[string]any{"requestId": f["requestId"], "answer": answerURL})
				_ = writeFrame(stdin, map[string]any{"version": version, "type": "native-active-origin", "requestId": f["requestId"], "url": answerURL, "focusedAt": focusedAt})
				continue
			case "native-state":
				emit("native-state-push", f)
				continue
			}
			replies <- f
		}
	}()

	send := func(q request, wait time.Duration) frame {
		if err := writeFrame(stdin, q); err != nil {
			emit("write-error", err.Error())
			exit(1)
		}
		deadline := time.After(wait)
		for {
			select {
			case f, ok := <-replies:
				if !ok {
					emit("relay-closed", q.Type)
					exit(1)
				}
				if f["requestId"] == q.RequestID {
					return f
				}
				emit("unexpected-frame", f)
			case <-deadline:
				emit("timeout", q.Type)
				exit(1)
			}
		}
	}
	req := func(kind string) request {
		return request{Version: version, Type: kind, RequestID: kind + "-" + randHex(4)}
	}
	newContext := func(tab int64) browserContext {
		doc := "livetest-doc-" + randHex(6)
		return browserContext{documentIdentity: documentIdentity{DocumentID: &doc, RegisteredNonce: "livetest-nonce-" + randHex(6), NavigationEpoch: 1, TopOrigin: frameOrigin, FrameOrigin: frameOrigin}, TabID: tab, FrameID: 0}
	}

	// fill runs approve, release, filled, cancel for one plan. It returns the
	// released values (nil when not approved).
	fill := func(label string, ctx browserContext, itemID, operation string, assignments []assignment, showValues bool) (map[string]any, bool) {
		op := operationIdentity{OperationID: "livetest-op-" + randHex(6), PlanDigest: "livetest-digest-" + randHex(8)}
		plan := fillPlan{operationIdentity: op, GroupHandle: label, Revision: 1, Document: ctx.documentIdentity, Operation: operation, Assignments: assignments, Overwrite: "empty-only"}
		q := req("native-approve")
		q.Context = &ctx
		q.FrameURL = *frameURL
		q.Plan = &plan
		q.ItemID = itemID
		emit(label+":approve-sent", map[string]any{"tabId": ctx.TabID, "operation": operation, "waitFor": timeout.String()})
		r := send(q, *timeout)
		emit(label+":native-approve", r)
		if r["type"] != "native-approved" {
			return nil, false
		}
		if !*release {
			return nil, true
		}
		grantID, _ := r["grantId"].(string)
		q = req("native-release")
		q.Context = &ctx
		q.FrameURL = *frameURL
		q.Operation = &op
		q.GrantID = grantID
		r = send(q, 30*time.Second)
		vals, _ := r["values"].(map[string]any)
		lengths := map[string]int{}
		for k, v := range vals {
			s, _ := v.(string)
			lengths[k] = len(s)
		}
		out := map[string]any{"type": r["type"], "code": r["code"], "valueLengths": lengths}
		if showValues {
			out["values"] = vals // synthetic one-time code only
		}
		emit(label+":native-release", out)
		if r["type"] != "native-released" {
			return nil, false
		}
		if *filled {
			handles := []string{}
			for _, a := range assignments {
				handles = append(handles, a.Handle)
			}
			q = req("native-filled")
			q.GrantID = grantID
			q.Status = "filled"
			q.CompletedHandles = handles
			emit(label+":native-filled", send(q, 10*time.Second))
			q = req("native-cancel")
			q.GrantID = grantID
			emit(label+":native-cancel", send(q, 10*time.Second))
		}
		return vals, true
	}

	r := send(req("native-associate"), 10*time.Second)
	emit("native-associate", r)

	ctx := newContext(7)
	q := req("native-match")
	q.Context = &ctx
	q.FrameURL = *frameURL
	r = send(q, 40*time.Second)
	emit("native-match", r)
	items, _ := r["items"].([]any)
	if *matchOnly {
		if r["type"] == "native-matches" {
			exit(0)
		}
		exit(1)
	}
	if r["type"] != "native-matches" || len(items) == 0 {
		exit(1)
	}
	var itemID, picked string
	for _, it := range items {
		m, _ := it.(map[string]any)
		name, _ := m["name"].(string)
		id, _ := m["id"].(string)
		if *itemName == "" || name == *itemName {
			itemID, picked = id, name
			break
		}
	}
	if itemID == "" {
		emit("item-not-in-matches", *itemName)
		exit(1)
	}

	login := []assignment{{Handle: "username", Role: "username", Source: "username"}, {Handle: "password", Role: "current-password", Source: "saved-password"}}
	_, ok := fill("login", ctx, itemID, "login", login, false)
	if !ok {
		emit("result", map[string]any{"approved": false, "item": picked})
		exit(3)
	}
	if *filled {
		// The broker copies the TOTP code in the background.
		time.Sleep(2 * time.Second)
	}
	result := map[string]any{"approved": true, "item": picked}
	if *otp {
		time.Sleep(*otpDelay)
		tab := ctx.TabID
		if *otpTab >= 0 {
			tab = *otpTab
		}
		otpCtx := newContext(tab)
		vals, ok := fill("otp", otpCtx, itemID, "otp", []assignment{{Handle: "otp", Role: "otp", Source: "otp"}}, true)
		result["otpApproved"] = ok
		if ok {
			result["otpValue"] = vals["otp"]
		}
		emit("result", result)
		if !ok {
			exit(3)
		}
		exit(0)
	}
	emit("result", result)
	exit(0)
}
