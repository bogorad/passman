package broker

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"
)

// nativeWriteTimeout bounds each broker-initiated write to a native session.
// A relay that does not read cannot block a state push forever.
var nativeWriteTimeout = 2 * time.Second

// writeDeadliner is implemented by connections that support a write deadline.
type writeDeadliner interface {
	SetWriteDeadline(time.Time) error
}

// Serve handles the browser framing over an authenticated connection. Only
// fixed-code failures are serialized. A framing/schema failure ends the session;
// the endpoint never echoes the malformed input into logs or error messages.
func Serve(ctx context.Context, conn io.ReadWriteCloser, s *Session) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer s.Close()
	defer conn.Close()
	var wg sync.WaitGroup
	var writeMu sync.Mutex
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-stop:
		}
	}()
	defer wg.Wait()
	// The outbound path lets the broker send queries on this connection.
	link := newSessionLink(func(v any) error {
		writeMu.Lock()
		if dl, ok := conn.(writeDeadliner); ok {
			_ = dl.SetWriteDeadline(time.Now().Add(nativeWriteTimeout))
		}
		err := WriteFrame(conn, v)
		if dl, ok := conn.(writeDeadliner); ok {
			_ = dl.SetWriteDeadline(time.Time{})
		}
		writeMu.Unlock()
		if err != nil {
			cancel()
			_ = conn.Close()
		}
		return err
	})
	sessionLinks.Store(s, link)
	defer sessionLinks.Delete(s)
	seen := map[string]bool{}
	active := make(chan struct{}, 4)
	for {
		data, err := ReadFrame(conn)
		if err != nil {
			// A read that fails after the link cancelled the context or closed
			// the connection is a normal end, not a protocol error. The broker
			// starts the close when an async state push fails to write, and the
			// blocked read then returns io.ErrClosedPipe.
			cancelled := ctx.Err() != nil
			cancel()
			s.Close()
			if cancelled || errors.Is(err, io.EOF) || errors.Is(err, io.ErrClosedPipe) {
				return nil
			}
			return err
		}
		if peekFrameType(data) == hintAnswerType {
			link.deliver(data)
			clear(data)
			continue
		}
		r, err := decodeRequest(data, s.broker.config.FixtureItemIDs)
		clear(data)
		if err != nil || seen[r.RequestID] || len(seen) >= 4096 {
			cancel()
			s.Close()
			return errInvalid
		}
		seen[r.RequestID] = true
		select {
		case active <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		wg.Add(1)
		go func(r Request) {
			defer wg.Done()
			defer func() { <-active }()
			response := s.Handle(ctx, r)
			writeMu.Lock()
			err := WriteFrame(conn, response)
			writeMu.Unlock()
			clear(response.Values)
			if err != nil {
				cancel()
				_ = conn.Close()
			}
		}(r)
	}
}

// RunExpiry observes PIN verifier replacement even when no browser sends
// another request. Vault PIN authorization has no idle timeout; sleep (see
// RunSleepWatch) and broker restart end it. It never locks the vault.
func (b *Broker) RunExpiry(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			b.refresh(ctx)
		}
	}
}

// RelayNative forwards complete bounded frames to the narrow host socket.
// It performs no credential lookup and has no backend or PIN dependency.
func RelayNative(ctx context.Context, browser io.ReadWriteCloser, host io.ReadWriteCloser) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer browser.Close()
	defer host.Close()
	results := make(chan error, 2)
	copyFrames := func(dst io.Writer, src io.Reader) {
		for {
			frame, err := ReadFrame(src)
			if err != nil {
				results <- err
				return
			}
			var header [4]byte
			size := uint32(len(frame))
			header[0] = byte(size)
			header[1] = byte(size >> 8)
			header[2] = byte(size >> 16)
			header[3] = byte(size >> 24)
			err = writeAll(dst, header[:])
			if err == nil {
				err = writeAll(dst, frame)
			}
			clear(frame)
			if err != nil {
				results <- err
				return
			}
		}
	}
	go copyFrames(host, browser)
	go copyFrames(browser, host)
	var err error
	select {
	case err = <-results:
	case <-ctx.Done():
		err = ctx.Err()
	}
	_ = browser.Close()
	_ = host.Close()
	return err
}
