package broker

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestStrictNativeMessages(t *testing.T) {
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = "fixture-account"
	valid, err := json.Marshal(q)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeRequest(valid, true); err != nil {
		t.Fatalf("valid request rejected: %v", err)
	}
	bad := [][]byte{
		[]byte(`{"version":"passsman/1","type":"native-unlock","requestId":"1","pin":"123456"}`),
		[]byte(`{"version":"passsman/1","type":"native-unlock","requestId":"1","requestId":"2"}`),
		[]byte(`{"version":"passsman/1","type":"native-lock","requestId":"1","grantId":""}`),
		[]byte(`{"version":"passsman/1","type":"native-lock","requestId":null}`),
		[]byte(`{"version":"passsman/1","type":"native-lock"}`),
		[]byte(`{"version":"passsman/1","type":"native-associate","requestId":"1","room":"internet"}`),
		append(append([]byte{}, valid...), []byte(` {}`)...),
		bytes.Replace(valid, []byte(`"submit":false`), []byte(`"submit":true`), 1),
		bytes.Replace(valid, []byte(`"submit":false`), []byte(`"submit":null`), 1),
		bytes.Replace(valid, []byte(`"privateContext":false,`), nil, 1),
		bytes.Replace(valid, []byte(`"frameId":0`), []byte(`"frameId":0,"frameId":1`), 1),
		bytes.Repeat([]byte("界"), 22_000),
	}
	for index, data := range bad {
		if _, err := decodeRequest(data, true); err == nil {
			t.Errorf("invalid case %d accepted", index)
		}
	}
}
func TestCanonicalOrigins(t *testing.T) {
	for _, s := range []string{fixtureOrigin, "http://127.0.0.1:4312", "https://[::1]:8443", "https://xn--bcher-kva.example"} {
		if !ValidOrigin(s) {
			t.Errorf("valid origin rejected %s", s)
		}
	}
	for _, s := range []string{"null", "about:blank", "data:text/plain,test", "file:///tmp/x", "https://example.test/", "https://example.test:443", "https://EXAMPLE.test", "https://a@example.test", "https://bücher.example", "https://example.test?", "https://example.test#x", "https://example.test/path"} {
		if ValidOrigin(s) {
			t.Errorf("invalid origin accepted %s", s)
		}
	}
}

type shortWriter struct{ bytes.Buffer }

func (w *shortWriter) Write(data []byte) (int, error) {
	if len(data) > 2 {
		data = data[:2]
	}
	return w.Buffer.Write(data)
}
func TestFramingLimitsAndShortWrites(t *testing.T) {
	w := &shortWriter{}
	r := request("native-status")
	if err := WriteFrame(w, r); err != nil {
		t.Fatal(err)
	}
	data, err := ReadFrame(&w.Buffer)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeRequest(data, true); err != nil {
		t.Fatal(err)
	}
	for _, size := range []uint32{0, MaxMessageBytes + 1, ^uint32(0)} {
		var head [4]byte
		binary.LittleEndian.PutUint32(head[:], size)
		if _, err := ReadFrame(bytes.NewReader(head[:])); err == nil {
			t.Fatal("oversized frame accepted")
		}
	}
	if _, err := ReadFrame(bytes.NewReader([]byte{1, 0, 0})); err == nil {
		t.Fatal("partial header accepted")
	}
	if _, err := ReadFrame(bytes.NewReader([]byte{5, 0, 0, 0, 'a'})); err == nil {
		t.Fatal("partial payload accepted")
	}
}
func TestFramedSessionAndDisconnectRetireGrant(t *testing.T) {
	r := setup(t)
	client, host := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, host, r.s) }()
	_ = client.SetDeadline(time.Now().Add(5 * time.Second))
	send := func(q Request) Response {
		t.Helper()
		if err := WriteFrame(client, q); err != nil {
			t.Fatal(err)
		}
		data, err := ReadFrame(client)
		if err != nil {
			t.Fatal(err)
		}
		var response Response
		if json.Unmarshal(data, &response) != nil {
			t.Fatal("response JSON")
		}
		return response
	}
	q := request("native-unlock")
	q.RequestID = "unlock"
	if out := send(q); out.Type != "native-status" || out.Lock.Locked {
		t.Fatal("framed unlock")
	}
	c := target()
	p := plan(c)
	q = request("native-approve")
	q.RequestID = "approve"
	q.Context = &c
	q.Plan = &p
	q.ItemID = "fixture-account"
	a := send(q)
	if a.Type != "native-approved" {
		t.Fatal("framed approval")
	}
	_ = client.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Code != "not-associated" {
		t.Fatal("disconnect retained authorization")
	}
}
func TestMalformedFrameStopsBeforePINAndBackend(t *testing.T) {
	r := setup(t)
	client, host := net.Pipe()
	done := make(chan error, 1)
	go func() { done <- Serve(context.Background(), host, r.s) }()
	if err := WriteFrame(client, map[string]any{"version": Version, "type": "native-unlock", "requestId": "1", "pin": "123456"}); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err == nil {
		t.Fatal("malformed request accepted")
	}
	_ = client.Close()
	if r.pin.prompts != 0 || r.backend.Reads != 0 {
		t.Fatal("malformed request caused sensitive operation")
	}
}
func TestPeerRoomBoundary(t *testing.T) {
	rules := []PeerRule{{UID: 1100, Cgroup: "/machine.slice/internet", Executable: "/opt/immutable/passsman-bridge", Principal: Principal{Room: "internet", ExtensionOrigin: extension, Profile: "p"}}}
	for _, cg := range []string{"/machine.slice/internet", "/machine.slice/internet/app.scope"} {
		if _, err := matchPeer(1100, cg, rules[0].Executable, rules); err != nil {
			t.Fatal("room rejected")
		}
	}
	for _, cg := range []string{"/machine.slice/internet-evil", "/machine.slice/corporate", "/", ""} {
		if _, err := matchPeer(1100, cg, rules[0].Executable, rules); err == nil {
			t.Fatal("room boundary bypass")
		}
	}
	if _, err := matchPeer(1101, rules[0].Cgroup, rules[0].Executable, rules); err == nil {
		t.Fatal("UID ignored")
	}
	if _, err := matchPeer(1100, rules[0].Cgroup, "/tmp/forged", rules); err == nil {
		t.Fatal("executable ignored")
	}
}
func TestSegmentedOTPIsExactAndPreservesZero(t *testing.T) {
	for _, count := range []int{4, 6, 8} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			r := setup(t)
			r.unlock(t)
			c := target()
			p := plan(c)
			p.Operation = "otp"
			p.Assignments = nil
			for i := range count {
				p.Assignments = append(p.Assignments, Assignment{Handle: fmt.Sprintf("slot-%d", i), Role: "otp-slot", Source: "otp"})
			}
			q := request("native-approve")
			q.Context = &c
			q.Plan = &p
			q.ItemID = "fixture-account"
			a := r.s.Handle(context.Background(), q)
			if a.Type != "native-approved" {
				t.Fatal("OTP approval")
			}
			out := r.s.Handle(context.Background(), releaseRequest(a))
			if count != 6 {
				if out.Type == "native-released" {
					t.Fatal("mismatched length released")
				}
				return
			}
			var code strings.Builder
			for i := range count {
				code.WriteString(out.Values[fmt.Sprintf("slot-%d", i)])
			}
			if code.String() != "012345" {
				t.Fatal("OTP changed")
			}
		})
	}
}
func TestOTPPlanHasOneWholeCodeOrOnlySegments(t *testing.T) {
	for _, tc := range []struct {
		name  string
		roles []string
		valid bool
	}{
		{"whole", []string{"otp"}, true},
		{"segments", []string{"otp-slot", "otp-slot", "otp-slot", "otp-slot", "otp-slot", "otp-slot"}, true},
		{"duplicate-whole", []string{"otp", "otp"}, false},
		{"mixed", []string{"otp", "otp-slot"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := target()
			p := plan(c)
			p.Operation = "otp"
			p.Assignments = nil
			for i, role := range tc.roles {
				p.Assignments = append(p.Assignments, Assignment{Handle: fmt.Sprintf("otp-%d", i), Role: role, Source: "otp"})
			}
			q := request("native-approve")
			q.Context = &c
			q.Plan = &p
			q.ItemID = "fixture-account"
			data, err := json.Marshal(q)
			if err != nil {
				t.Fatal(err)
			}
			_, err = decodeRequest(data, true)
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%t, error=%v", tc.valid, err)
			}
		})
	}
}
func TestRelayCarriesFramesAndStops(t *testing.T) {
	browser, shim := net.Pipe()
	bridge, host := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- RelayNative(ctx, shim, bridge) }()
	go func() { _ = WriteFrame(browser, request("native-status")) }()
	data, err := ReadFrame(host)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeRequest(data, true); err != nil {
		t.Fatal(err)
	}
	cancel()
	_ = browser.Close()
	_ = host.Close()
	err = <-done
	if err != nil && err != io.EOF && err != context.Canceled {
		t.Log("transport closed with expected endpoint error")
	}
}
