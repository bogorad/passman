package fixturehost

import (
	"context"
	"crypto/subtle"
)

// interactivePIN is an explicitly synthetic, host-only verifier. The known test
// value cannot unlock a real vault and is never supplied in a browser request.
type interactivePIN struct{}

func (interactivePIN) Version(ctx context.Context) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return "synthetic-interactive-vault-pin-v1", nil
}

func (interactivePIN) Verify(ctx context.Context, pin []byte) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	return subtle.ConstantTimeCompare(pin, []byte("123456")) == 1, nil
}
