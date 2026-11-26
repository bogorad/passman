package broker

import (
	"context"
	"errors"
	"regexp"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type syntheticDiceware struct {
	words []string
	calls int
}

func (g *syntheticDiceware) Words(_ context.Context, count int) ([]string, error) {
	g.calls++
	return append([]string(nil), g.words...), nil
}

func pendingTestService(t *testing.T) (*PendingService, *syntheticDiceware, *int) {
	t.Helper()
	store, _, _ := pendingTestStore(t)
	generator := &syntheticDiceware{words: []string{"synthetic", "fixture", "words"}}
	writes := new(int)
	service := &PendingService{Store: store, Generator: generator, WordCount: 3, Lifetime: time.Hour,
		Authorize: func(context.Context, PendingBinding, string) error { return nil },
		Confirm:   func(context.Context, PendingMetadata, string) (bool, error) { return true, nil },
		Write:     func(context.Context, PendingWrite) error { *writes++; return nil }}
	return service, generator, writes
}

func TestGeneratePassphraseUsesHostWordsAndADRShape(t *testing.T) {
	generator := &syntheticDiceware{words: []string{"synthetic", "fixture", "words"}}
	value, err := GeneratePassphrase(context.Background(), generator, 3)
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^Synthetic[0-9]-Fixture-Words$`).MatchString(value) {
		t.Fatal("incorrect generation shape")
	}
	if generator.calls != 1 {
		t.Fatal("expected exactly one generation")
	}
	for _, words := range [][]string{{"one", "two"}, {"upperCase", "fixture", "words"}, {"x;command", "fixture", "words"}} {
		generator.words = words
		if _, err := GeneratePassphrase(context.Background(), generator, 3); err == nil {
			t.Fatal("invalid host words accepted")
		}
	}
}

func TestGenerateDeniedAndConstraintFailureNeverRelease(t *testing.T) {
	service, generator, _ := pendingTestService(t)
	service.Authorize = func(context.Context, PendingBinding, string) error { return errors.New("locked") }
	if _, value, err := service.Generate(context.Background(), pendingTestBinding(), "password-reset", GenerationConstraints{}); err == nil || value != "" || generator.calls != 0 {
		t.Fatal("denied generation reached source")
	}
	service.Authorize = func(context.Context, PendingBinding, string) error { return nil }
	for _, constraints := range []GenerationConstraints{{Pattern: ".*"}, {MaxLength: 2}, {MinLength: 20, MaxLength: 10}} {
		if _, value, err := service.Generate(context.Background(), pendingTestBinding(), "password-reset", constraints); err == nil || value != "" {
			t.Fatal("incompatible generation released")
		}
	}
	rows, err := service.Store.List(pendingTestBinding().Principal, false)
	if err != nil || len(rows) != 0 {
		t.Fatal("failed generation created pending")
	}
}

func TestGeneratedPersistedBeforeReleaseAndSurvivesLateLock(t *testing.T) {
	service, _, _ := pendingTestService(t)
	service.Authorize = func(_ context.Context, binding PendingBinding, action string) error {
		if action == "release-generated" {
			rows, err := service.Store.List(binding.Principal, false)
			if err != nil || len(rows) != 1 {
				t.Fatal("release preceded durable pending")
			}
			return errors.New("locked")
		}
		return nil
	}
	metadata, value, err := service.Generate(context.Background(), pendingTestBinding(), "password-change", GenerationConstraints{})
	if err == nil || value != "" || metadata.ID == "" {
		t.Fatal("late lock did not stop value release")
	}
	record, err := service.Store.Get(metadata.ID)
	if err != nil || record.Password == "" || record.State != "pending" {
		t.Fatal("late lock lost recovery")
	}
}

func TestCaptureRejectsWrongRolesAndUnequalConfirmation(t *testing.T) {
	service, _, writes := pendingTestService(t)
	cases := []struct {
		flow    string
		roles   map[string]string
		confirm bool
	}{
		{"otp-challenge", map[string]string{"otp": "012345"}, false},
		{"login", map[string]string{"current-password": "Synthetic-Old", "otp": "012345"}, false},
		{"login", map[string]string{"current-password": "Synthetic-Old", "pin": "123456"}, false},
		{"login", map[string]string{"recovery-code": "synthetic-recovery"}, false},
		{"password-change", map[string]string{"current-password": "Synthetic-Old", "new-password": "Synthetic-New", "confirm-new-password": "Different-New"}, true},
		{"password-change", map[string]string{"current-password": "Synthetic-Old", "new-password": "Synthetic-New"}, true},
		{"password-reset", map[string]string{"current-password": "Synthetic-Old", "new-password": "Synthetic-New"}, false},
	}
	for _, input := range cases {
		if _, err := service.Capture(context.Background(), pendingTestBinding(), input.flow, input.roles, input.confirm); err == nil {
			t.Fatal("invalid capture accepted")
		}
	}
	if *writes != 0 {
		t.Fatal("capture performed an account write")
	}
}

func TestCapturedPasswordPreservesWhitespaceAndUnicode(t *testing.T) {
	service, _, _ := pendingTestService(t)
	const original = "  Synthetic\nPässword\r\n  "
	metadata, err := service.Capture(context.Background(), pendingTestBinding(), "login", map[string]string{"current-password": original}, false)
	if err != nil {
		t.Fatal(err)
	}
	record, err := service.Store.Get(metadata.ID)
	if err != nil || record.Password != original {
		t.Fatal("captured password was transformed")
	}
}

func TestGeneratedCaptureCannotSwapCandidateAndRequiresConfirmation(t *testing.T) {
	service, _, writes := pendingTestService(t)
	binding := pendingTestBinding()
	metadata, value, err := service.Generate(context.Background(), binding, "password-change", GenerationConstraints{})
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "success-likely"); err == nil {
		t.Fatal("uncaptured generated record save accepted")
	}
	roles := map[string]string{"current-password": "Synthetic-Old", "new-password": value, "confirm-new-password": "Different"}
	if _, err = service.CaptureGenerated(context.Background(), metadata.ID, binding, roles, true); err == nil {
		t.Fatal("unequal confirmation accepted")
	}
	roles["confirm-new-password"] = value
	if _, err = service.CaptureGenerated(context.Background(), metadata.ID, binding, roles, true); err != nil {
		t.Fatal(err)
	}
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "outcome-unknown"); err != nil {
		t.Fatal(err)
	}
	if *writes != 1 {
		t.Fatal("expected one confirmed write")
	}
	record, err := service.Store.Get(metadata.ID)
	if err != nil || record.State != "committed" || record.Password != "" {
		t.Fatal("committed candidate not cleared")
	}
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "success-likely"); !errors.Is(err, ErrPendingConflict) {
		t.Fatal("committed write replay accepted")
	}
}

func TestSaveBindsExactSelectedAccountAndRequiresHostConfirmation(t *testing.T) {
	service, _, writes := pendingTestService(t)
	binding := pendingTestBinding()
	metadata, err := service.Capture(context.Background(), binding, "login", map[string]string{"username": "synthetic-user", "current-password": "Synthetic-Value"}, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*PendingBinding){
		func(b *PendingBinding) { b.ItemID = "another-account" }, func(b *PendingBinding) { b.ItemRevision = "2" },
		func(b *PendingBinding) { b.Context.FrameOrigin = "https://example.test:444" }, func(b *PendingBinding) { b.Principal.ExtensionOrigin = "chrome-extension://another-installation/" },
		func(b *PendingBinding) { b.Context.PrivateContext = true }, func(b *PendingBinding) { b.Operation.OperationID = "other-operation" },
	} {
		other := binding
		mutate(&other)
		if err = service.Decide(context.Background(), metadata.ID, other, "update", "success-likely"); !errors.Is(err, ErrPendingConflict) {
			t.Fatal("wrong binding accepted")
		}
	}
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "failure-observed"); err == nil {
		t.Fatal("failed login updated account")
	}
	if *writes != 0 {
		t.Fatal("rejected operation wrote account")
	}
	service.Confirm = func(context.Context, PendingMetadata, string) (bool, error) { return false, nil }
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "outcome-unknown"); err != nil {
		t.Fatal(err)
	}
	record, err := service.Store.Get(metadata.ID)
	if err != nil || record.State != "discarded" || record.Password != "" || *writes != 0 {
		t.Fatal("decline was not honored")
	}
}

func TestPendingUncertainWriteIsRecoverableAndNotRetried(t *testing.T) {
	service, _, writes := pendingTestService(t)
	binding := pendingTestBinding()
	metadata, err := service.Capture(context.Background(), binding, "login", map[string]string{"current-password": "Synthetic-Value"}, false)
	if err != nil {
		t.Fatal(err)
	}
	service.Write = func(context.Context, PendingWrite) error { *writes++; return errors.New("reply lost") }
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "outcome-unknown"); err == nil {
		t.Fatal("uncertain write reported success")
	}
	record, err := service.Store.Get(metadata.ID)
	if err != nil || record.State != "commit-unknown" {
		t.Fatal("uncertain state not preserved")
	}
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "outcome-unknown"); err == nil || *writes != 1 {
		t.Fatal("uncertain write automatically retried")
	}
	value, err := service.Recover(context.Background(), metadata.ID, binding.Principal, binding.ItemID, binding.Context.FrameOrigin, false)
	if err != nil || value != "Synthetic-Value" {
		t.Fatal("uncertain candidate not recoverable")
	}
}

func TestPendingRecoveryUsesFreshHostApprovalAndExactScope(t *testing.T) {
	service, _, _ := pendingTestService(t)
	binding := pendingTestBinding()
	metadata, value, err := service.Generate(context.Background(), binding, "password-reset", GenerationConstraints{})
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := NewFilePendingStore(service.Store.path, bytesForPendingTestKey(), service.Store.now)
	if err != nil {
		t.Fatal(err)
	}
	service.Store = restarted
	for _, input := range []struct {
		principal    Principal
		item, origin string
		private      bool
	}{
		{binding.Principal, "other-account", binding.Context.FrameOrigin, false},
		{binding.Principal, binding.ItemID, "https://other.test", false},
		{binding.Principal, binding.ItemID, binding.Context.FrameOrigin, true},
	} {
		if result, err := service.Recover(context.Background(), metadata.ID, input.principal, input.item, input.origin, input.private); err == nil || result != "" {
			t.Fatal("recovery scope crossed")
		}
	}
	service.Confirm = func(context.Context, PendingMetadata, string) (bool, error) { return false, nil }
	if result, err := service.Recover(context.Background(), metadata.ID, binding.Principal, binding.ItemID, binding.Context.FrameOrigin, false); err == nil || result != "" {
		t.Fatal("declined recovery released")
	}
	service.Confirm = func(context.Context, PendingMetadata, string) (bool, error) { return true, nil }
	result, err := service.Recover(context.Background(), metadata.ID, binding.Principal, binding.ItemID, binding.Context.FrameOrigin, false)
	if err != nil || result != value {
		t.Fatal("approved restart recovery failed")
	}
}

func bytesForPendingTestKey() []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = 0x42
	}
	return key
}

func TestConcurrentConfirmationsWriteOnce(t *testing.T) {
	service, _, _ := pendingTestService(t)
	binding := pendingTestBinding()
	metadata, err := service.Capture(context.Background(), binding, "login", map[string]string{"current-password": "Synthetic-Value"}, false)
	if err != nil {
		t.Fatal(err)
	}
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	var writes atomic.Int32
	service.Confirm = func(context.Context, PendingMetadata, string) (bool, error) {
		once.Do(func() { close(entered) })
		<-release
		return true, nil
	}
	service.Write = func(context.Context, PendingWrite) error { writes.Add(1); return nil }
	finished := make(chan error, 1)
	go func() {
		finished <- service.Decide(context.Background(), metadata.ID, binding, "update", "success-likely")
	}()
	<-entered
	if err = service.Decide(context.Background(), metadata.ID, binding, "update", "success-likely"); !errors.Is(err, ErrPendingConflict) {
		t.Fatal("concurrent confirmation accepted")
	}
	close(release)
	if err = <-finished; err != nil {
		t.Fatal(err)
	}
	if writes.Load() != 1 {
		t.Fatal("expected one account write")
	}
}
