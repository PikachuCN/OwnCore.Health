package compute

import (
	"context"
	"errors"
	"testing"
)

func TestDisabledAdapterDefaultsAndErrors(t *testing.T) {
	adapter := NewDisabledAdapter()

	if adapter.Name() != "disabled" {
		t.Fatalf("Name() = %q, want disabled", adapter.Name())
	}
	if adapter.Enabled() {
		t.Fatalf("Enabled() = true, want false")
	}

	status := adapter.Status()
	if status.Enabled || status.OwnCoreComputeReady || !status.LocalWorkflowAvailable {
		t.Fatalf("unexpected status: %+v", status)
	}

	if _, err := adapter.ExtractCandidates(context.Background(), ExtractionRequest{PersonID: "p1"}); !errors.Is(err, ErrComputeDisabled) {
		t.Fatalf("ExtractCandidates() err = %v, want ErrComputeDisabled", err)
	}
	if _, err := adapter.TranscribeAudio(context.Background(), TranscriptRequest{PersonID: "p1"}); !errors.Is(err, ErrComputeDisabled) {
		t.Fatalf("TranscribeAudio() err = %v, want ErrComputeDisabled", err)
	}
}
