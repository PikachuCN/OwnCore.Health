package compute

import (
	"context"
	"errors"
	"time"
)

var (
	// ErrComputeDisabled is returned when AI/compute inference is turned off (default in M0/M1).
	ErrComputeDisabled = errors.New("compute adapter is disabled; manual entry and core workflows remain fully available")
	// ErrExternalConsentRequired indicates external model invocation cannot proceed without explicit user consent.
	ErrExternalConsentRequired = errors.New("explicit user consent is required before sending health data to an external compute provider")
	// ErrOwnCoreComputeUnready marks the OwnCore controlled compute integration as not yet connected.
	ErrOwnCoreComputeUnready = errors.New("OwnCore compute provider is not ready")
)

// Status describes the current readiness of server-side model/compute inference.
type Status struct {
	Enabled                bool   `json:"enabled"`
	Provider               string `json:"provider"`
	OwnCoreComputeReady    bool   `json:"owncore_compute_ready"`
	LocalWorkflowAvailable bool   `json:"local_workflow_available"`
}

// ConsentGrant captures explicit user consent before any authorized fields leave the local host.
type ConsentGrant struct {
	ConsentID    string
	ProviderName string
	DataScope    string
	Purpose      string
	ApprovedAt   time.Time
}

// ExtractionRequest represents a server-side candidate extraction request (OCR / structured parsing).
// Clients never receive compute credentials; all calls flow through ComputeAdapter.
type ExtractionRequest struct {
	PersonID     string
	ImportJobID  string
	AttachmentID string
	MediaKind    string
	Consent      *ConsentGrant
}

// ExtractionResult carries unconfirmed candidate data requiring explicit user verification.
type ExtractionResult struct {
	Provider             string
	CandidatePayloadJSON string
	ExtractedPatientName string
	WarningFlags         []string
}

// TranscriptRequest represents an async audio transcription/summarization request (M4/M5).
type TranscriptRequest struct {
	PersonID        string
	ImportJobID     string
	AttachmentID    string
	ConsentRecorded bool
	Consent         *ConsentGrant
}

// TranscriptResult carries timestamped transcript segments distinguishing patient, doctor, and model summary.
type TranscriptResult struct {
	Provider     string
	SegmentsJSON string
}

// ComputeAdapter abstracts controlled server-side inference (local or future OwnCore compute).
type ComputeAdapter interface {
	Name() string
	Enabled() bool
	Status() Status
	ExtractCandidates(ctx context.Context, req ExtractionRequest) (*ExtractionResult, error)
	TranscribeAudio(ctx context.Context, req TranscriptRequest) (*TranscriptResult, error)
}

// DisabledAdapter is the default M0/M1 adapter guaranteeing full offline/no-model operation.
type DisabledAdapter struct{}

// NewDisabledAdapter constructs the default disabled compute adapter.
func NewDisabledAdapter() *DisabledAdapter {
	return &DisabledAdapter{}
}

// Name returns "disabled".
func (d *DisabledAdapter) Name() string {
	return "disabled"
}

// Enabled always returns false.
func (d *DisabledAdapter) Enabled() bool {
	return false
}

// Status reports compute disabled, OwnCore compute unready, and local workflows fully available.
func (d *DisabledAdapter) Status() Status {
	return Status{
		Enabled:                false,
		Provider:               "disabled",
		OwnCoreComputeReady:    false,
		LocalWorkflowAvailable: true,
	}
}

// ExtractCandidates always returns ErrComputeDisabled.
func (d *DisabledAdapter) ExtractCandidates(_ context.Context, _ ExtractionRequest) (*ExtractionResult, error) {
	return nil, ErrComputeDisabled
}

// TranscribeAudio always returns ErrComputeDisabled.
func (d *DisabledAdapter) TranscribeAudio(_ context.Context, _ TranscriptRequest) (*TranscriptResult, error) {
	return nil, ErrComputeDisabled
}
