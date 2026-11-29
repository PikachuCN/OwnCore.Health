package imports

import (
	"context"
	"io"
	"time"
)

// ImportJobStatus tracks each item in the batch ingestion and human-verification pipeline.
type ImportJobStatus string

const (
	JobStatusQueued             ImportJobStatus = "queued"
	JobStatusProcessing         ImportJobStatus = "processing"
	JobStatusNeedsReview        ImportJobStatus = "needs_review"
	JobStatusPartiallyConfirmed ImportJobStatus = "partially_confirmed"
	JobStatusConfirmed          ImportJobStatus = "confirmed"
	JobStatusFailed             ImportJobStatus = "failed"
	JobStatusCancelled          ImportJobStatus = "cancelled"
	JobStatusDuplicateSkipped   ImportJobStatus = "duplicate_skipped"
)

// ImportJobType identifies the extraction strategy for a queued source item.
type ImportJobType string

const (
	JobTypePDFText         ImportJobType = "pdf_text"
	JobTypeOCRImage        ImportJobType = "ocr_image"
	JobTypeOCRPdf          ImportJobType = "ocr_pdf"
	JobTypeAudioTranscript ImportJobType = "audio_transcript"
	JobTypeCSVDevice       ImportJobType = "csv_device"
	JobTypeManualCapture   ImportJobType = "manual_capture"
)

// MediaKind classifies raw attachments stored in private attachments_dir.
type MediaKind string

const (
	MediaImage    MediaKind = "image"
	MediaPDF      MediaKind = "pdf"
	MediaAudio    MediaKind = "audio"
	MediaCSV      MediaKind = "csv"
	MediaDocument MediaKind = "document"
	MediaOther    MediaKind = "other"
)

// AttachmentMeta represents a persisted private attachment record.
// Deduplication MUST be strictly scoped to (PersonID, SHA256) and never global.
type AttachmentMeta struct {
	ID                  string    `json:"id"`
	PersonID            string    `json:"person_id"`
	EncounterID         *string   `json:"encounter_id,omitempty"`
	OriginalFilename    string    `json:"original_filename"`
	MimeType            string    `json:"mime_type"`
	MediaKind           MediaKind `json:"media_kind"`
	SizeBytes           int64     `json:"size_bytes"`
	SHA256              string    `json:"sha256"`
	StorageRelPath      string    `json:"storage_rel_path"`
	EncryptionScheme    string    `json:"encryption_scheme"`
	ConsentRecorded     bool      `json:"consent_recorded"`
	Version             int       `json:"version"`
	UploadedByAccountID string    `json:"uploaded_by_account_id"`
	RecordedAt          time.Time `json:"recorded_at"`
	CreatedAt           time.Time `json:"created_at"`
	UpdatedAt           time.Time `json:"updated_at"`
}

// ImportJob models a single queued or reviewed ingestion task.
type ImportJob struct {
	ID                   string          `json:"id"`
	BatchID              *string         `json:"batch_id,omitempty"`
	PersonID             string          `json:"person_id"`
	EncounterID          *string         `json:"encounter_id,omitempty"`
	AttachmentID         *string         `json:"attachment_id,omitempty"`
	JobType              ImportJobType   `json:"job_type"`
	Status               ImportJobStatus `json:"status"`
	CandidatePayloadJSON string          `json:"candidate_payload_json"`
	NameMismatchDetected bool            `json:"name_mismatch_detected"`
	ExtractedPatientName string          `json:"extracted_patient_name,omitempty"`
	WarningFlags         []string        `json:"warning_flags,omitempty"`
	ErrorCode            string          `json:"error_code,omitempty"`
	ErrorMessage         string          `json:"error_message,omitempty"`
	RetryCount           int             `json:"retry_count"`
	ComputeProvider      string          `json:"compute_provider"`
	CreatedByAccountID   string          `json:"created_by_account_id"`
	ConfirmedByAccountID *string         `json:"confirmed_by_account_id,omitempty"`
	ConfirmedAt          *time.Time      `json:"confirmed_at,omitempty"`
	CreatedAt            time.Time       `json:"created_at"`
	UpdatedAt            time.Time       `json:"updated_at"`
}

// EnqueueInput holds one item submitted to POST /v1/persons/{id}/imports.
type EnqueueInput struct {
	PersonID         string
	EncounterID      *string
	AccountID        string
	IdempotencyKey   string
	OriginalFilename string
	MimeType         string
	MediaKind        MediaKind
	JobType          ImportJobType
	ConsentRecorded  bool
	Content          io.Reader
}

// ConfirmInput carries user-verified selections and overrides before publishing candidates.
// Name mismatches and suspect OCR decimals/units MUST require explicit confirmation.
type ConfirmInput struct {
	PersonID                string
	ImportJobID             string
	AccountID               string
	AcknowledgeNameMismatch bool
	ConfirmedPayloadJSON    string
}

// AttachmentStore manages private on-disk storage for raw medical files (never public static).
type AttachmentStore interface {
	SavePrivate(ctx context.Context, personID string, filename string, r io.Reader) (relPath string, sha256Hex string, sizeBytes int64, err error)
	OpenPrivate(ctx context.Context, personID string, relPath string) (io.ReadCloser, error)
}

// Pipeline defines the M0 ingestion contract ready for M1/M2 implementation.
// Pipeline implementations must support per-person dedup only, partial batch success, retries, and manual fallback when compute is disabled.
type Pipeline interface {
	Enqueue(ctx context.Context, in EnqueueInput) (*ImportJob, error)
	GetJob(ctx context.Context, personID string, importJobID string) (*ImportJob, error)
	RetryJob(ctx context.Context, personID string, importJobID string, actorAccountID string) (*ImportJob, error)
	ConfirmJob(ctx context.Context, in ConfirmInput) (*ImportJob, error)
}
