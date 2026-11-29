package imports

import (
	"context"
	"errors"
	"io"
	"time"

	"owncore.health/server/internal/records"
)

const (
	// MaxUploadBytes bounds a single uploaded medical file (25 MiB).
	MaxUploadBytes int64 = 25 * 1024 * 1024
)

var (
	ErrEmptyFile                  = errors.New("uploaded file is empty (0 bytes)")
	ErrFileTooLarge               = errors.New("uploaded file exceeds maximum allowed size")
	ErrAudioConsentRequired       = errors.New("audio upload requires explicit consent_recorded=true")
	ErrNameMismatchUnacknowledged = errors.New("name mismatch detected; explicit human acknowledgement is required before confirmation")
	ErrNotFound                   = errors.New("import job or attachment not found")
	ErrInvalidPath                = errors.New("invalid attachment storage path")
	ErrAlreadyConfirmed           = errors.New("import job has already been confirmed")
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
	SourceRefID          *string         `json:"source_ref_id,omitempty"`
	JobType              ImportJobType   `json:"job_type"`
	Status               ImportJobStatus `json:"status"`
	CandidatePayloadJSON string          `json:"candidate_payload_json"`
	CandidatePayload     map[string]any  `json:"candidate_payload,omitempty"`
	NameMismatchDetected bool            `json:"name_mismatch_detected"`
	ExtractedPatientName string          `json:"extracted_patient_name,omitempty"`
	WarningFlags         []string        `json:"warning_flags"`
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

// ImportJobWithAttachment embeds ImportJob alongside its optional private attachment metadata.
type ImportJobWithAttachment struct {
	ImportJob
	Attachment *AttachmentMeta `json:"attachment,omitempty"`
}

// EnqueueInput holds one item submitted to POST /v1/persons/{id}/imports.
type EnqueueInput struct {
	PersonID             string
	EncounterID          *string
	BatchID              *string
	AccountID            string
	IdempotencyKey       string
	RequestID            string
	HasFile              bool
	OriginalFilename     string
	MimeType             string
	MediaKind            MediaKind
	JobType              ImportJobType
	ConsentRecorded      bool
	Content              io.Reader
	Title                string
	EncounterType        string
	BodyRegion           string
	OccurredAt           *time.Time
	SampledAt            *time.Time
	ChiefComplaint       string
	Summary              string
	Notes                string
	ExtractedPatientName string
	AttributionRole      records.AttributionRole
}

// EnqueueResult is returned by POST /v1/persons/{id}/imports.
type EnqueueResult struct {
	ImportJob         ImportJob       `json:"import_job"`
	Attachment        *AttachmentMeta `json:"attachment,omitempty"`
	DuplicateInPerson bool            `json:"duplicate_in_person"`
	Message           string          `json:"message,omitempty"`
}

// ConfirmInput carries user-verified selections and overrides before publishing candidates.
// Name mismatches and suspect OCR decimals/units MUST require explicit confirmation.
type ConfirmInput struct {
	Decision                string
	AcknowledgeNameMismatch bool
	NameMismatchReason      string
	Title                   string
	EncounterType           string
	BodyRegion              string
	OccurredAt              *time.Time
	SampledAt               *time.Time
	ChiefComplaint          string
	Summary                 string
	AttributionRole         records.AttributionRole
	PageNumber              *int
	ConfirmedPayload        map[string]any
	RequestID               string
}

// ConfirmResult is returned by POST /v1/imports/{importId}/confirm.
type ConfirmResult struct {
	ImportJob           ImportJobWithAttachment    `json:"import_job"`
	Encounter           *records.Encounter         `json:"encounter,omitempty"`
	SourceRef           *records.SourceRef         `json:"source_ref,omitempty"`
	CreatedEncounterID  *string                    `json:"created_encounter_id,omitempty"`
	CreatedSourceRefIDs []string                   `json:"created_source_ref_ids"`
	ConfirmationStatus  records.ConfirmationStatus `json:"confirmation_status"`
	UpdatedAt           time.Time                  `json:"updated_at"`
}

// AttachmentStore manages private on-disk storage for raw medical files (never public static).
type AttachmentStore interface {
	SavePrivate(ctx context.Context, personID string, filename string, r io.Reader) (relPath string, sha256Hex string, sizeBytes int64, err error)
	OpenPrivate(ctx context.Context, personID string, relPath string) (io.ReadCloser, error)
}
