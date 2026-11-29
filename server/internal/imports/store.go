package imports

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/records"
	"owncore.health/server/internal/storage"
)

// FSAttachmentStore persists private medical files under attachments_dir/<person_id>/<attachment_id>.bin
// with restricted permissions (0700/0600) and optional AES-256-GCM encryption at rest.
type FSAttachmentStore struct {
	baseDir       string
	attachmentKey string
}

// NewFSAttachmentStore creates a private filesystem attachment store.
func NewFSAttachmentStore(baseDir string, attachmentKey string) (*FSAttachmentStore, error) {
	cleaned := strings.TrimSpace(baseDir)
	if cleaned == "" {
		return nil, errors.New("attachments base directory must not be empty")
	}
	absBase, err := filepath.Abs(cleaned)
	if err != nil {
		return nil, fmt.Errorf("resolve attachments base dir: %w", err)
	}
	if err := os.MkdirAll(absBase, 0o700); err != nil {
		return nil, fmt.Errorf("create attachments base dir: %w", err)
	}
	return &FSAttachmentStore{
		baseDir:       absBase,
		attachmentKey: attachmentKey,
	}, nil
}

// BaseDir returns the resolved absolute private attachments directory.
func (s *FSAttachmentStore) BaseDir() string {
	return s.baseDir
}

// EncryptionScheme returns "aes-256-gcm" when HEALTHD_ATTACHMENT_KEY is configured, else "none".
func (s *FSAttachmentStore) EncryptionScheme() string {
	if s.attachmentKey != "" {
		return storage.EncryptionSchemeAES256GCM
	}
	return storage.EncryptionSchemeNone
}

// SavePrivate implements AttachmentStore by generating an attachment ID and delegating to SavePrivateBytes.
func (s *FSAttachmentStore) SavePrivate(ctx context.Context, personID string, _ string, r io.Reader) (string, string, int64, error) {
	raw, shaHex, size, err := ReadAndHashUpload(r)
	if err != nil {
		return "", "", 0, err
	}
	attID := newImportID("att")
	relPath, err := s.SavePrivateBytes(ctx, personID, attID, raw)
	if err != nil {
		return "", "", 0, err
	}
	return relPath, shaHex, size, nil
}

// SavePrivateBytes writes validated plaintext bytes privately under <person_id>/<attachment_id>.bin,
// encrypting with AES-256-GCM when HEALTHD_ATTACHMENT_KEY is configured.
func (s *FSAttachmentStore) SavePrivateBytes(_ context.Context, personID string, attachmentID string, plaintext []byte) (string, error) {
	if !isSafeIDSegment(personID) || !isSafeIDSegment(attachmentID) {
		return "", ErrInvalidPath
	}
	if len(plaintext) == 0 {
		return "", ErrEmptyFile
	}
	if int64(len(plaintext)) > MaxUploadBytes {
		return "", ErrFileTooLarge
	}

	personDir := filepath.Join(s.baseDir, personID)
	if err := os.MkdirAll(personDir, 0o700); err != nil {
		return "", fmt.Errorf("create person attachment dir: %w", err)
	}

	toWrite := plaintext
	if s.attachmentKey != "" {
		enc, err := storage.EncryptAESGCM(s.attachmentKey, plaintext)
		if err != nil {
			return "", fmt.Errorf("encrypt attachment: %w", err)
		}
		toWrite = enc
	}

	relPath := personID + "/" + attachmentID + ".bin"
	fullPath, err := s.resolveSafePath(personID, relPath)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(fullPath, toWrite, 0o600); err != nil {
		return "", fmt.Errorf("write private attachment: %w", err)
	}
	return relPath, nil
}

// OpenPrivate opens a private attachment and transparently decrypts it when encryption is enabled.
func (s *FSAttachmentStore) OpenPrivate(ctx context.Context, personID string, relPath string) (io.ReadCloser, error) {
	return s.OpenPrivateWithScheme(ctx, personID, relPath, s.EncryptionScheme())
}

// OpenPrivateWithScheme opens a private attachment using its recorded encryption_scheme.
func (s *FSAttachmentStore) OpenPrivateWithScheme(_ context.Context, personID string, relPath string, scheme string) (io.ReadCloser, error) {
	fullPath, err := s.resolveSafePath(personID, relPath)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, err
	}
	if scheme == storage.EncryptionSchemeAES256GCM {
		plain, err := storage.DecryptAESGCM(s.attachmentKey, raw)
		if err != nil {
			return nil, fmt.Errorf("decrypt attachment: %w", err)
		}
		return io.NopCloser(bytes.NewReader(plain)), nil
	}
	return io.NopCloser(bytes.NewReader(raw)), nil
}

func (s *FSAttachmentStore) resolveSafePath(personID string, relPath string) (string, error) {
	if !isSafeIDSegment(personID) {
		return "", ErrInvalidPath
	}
	cleaned := filepath.ToSlash(filepath.Clean(relPath))
	if cleaned == "" || strings.HasPrefix(cleaned, "/") || strings.HasPrefix(cleaned, "../") || strings.Contains(cleaned, "/../") {
		return "", ErrInvalidPath
	}
	if !strings.HasPrefix(cleaned, personID+"/") {
		return "", ErrInvalidPath
	}
	full := filepath.Join(s.baseDir, filepath.FromSlash(cleaned))
	absFull, err := filepath.Abs(full)
	if err != nil {
		return "", ErrInvalidPath
	}
	personBase := filepath.Join(s.baseDir, personID) + string(filepath.Separator)
	if !strings.HasPrefix(absFull, personBase) {
		return "", ErrInvalidPath
	}
	return absFull, nil
}

// ReadAndHashUpload reads up to MaxUploadBytes+1, rejects 0-byte or oversized files,
// and computes SHA-256 over the raw plaintext bytes.
func ReadAndHashUpload(r io.Reader) ([]byte, string, int64, error) {
	if r == nil {
		return nil, "", 0, ErrEmptyFile
	}
	limited := io.LimitReader(r, MaxUploadBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return nil, "", 0, fmt.Errorf("read upload stream: %w", err)
	}
	if len(raw) == 0 {
		return nil, "", 0, ErrEmptyFile
	}
	if int64(len(raw)) > MaxUploadBytes {
		return nil, "", 0, ErrFileTooLarge
	}
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:]), int64(len(raw)), nil
}

// ImportService orchestrates private file ingestion, per-person dedup, name mismatch review, and confirmation.
type ImportService struct {
	db      *sql.DB
	auth    *auth.LocalAuthProvider
	storage *FSAttachmentStore
	nowFn   func() time.Time
}

// NewImportService constructs an ImportService backed by SQLite and FSAttachmentStore.
func NewImportService(db *sql.DB, authProvider *auth.LocalAuthProvider, store *FSAttachmentStore) *ImportService {
	return &ImportService{
		db:      db,
		auth:    authProvider,
		storage: store,
		nowFn:   func() time.Time { return time.Now().UTC() },
	}
}

// AttachmentStore exposes the underlying private store for streaming downloads and exports.
func (s *ImportService) AttachmentStore() *FSAttachmentStore {
	return s.storage
}

// Enqueue handles both multipart file uploads and JSON manual captures.
// Deduplication is strictly scoped to (person_id, sha256) and never leaks across persons.
func (s *ImportService) Enqueue(ctx context.Context, in EnqueueInput) (*EnqueueResult, error) {
	if s.db == nil {
		return nil, errors.New("database not configured")
	}

	var personDisplayName string
	if err := s.db.QueryRowContext(ctx, "SELECT display_name FROM persons WHERE id = ?", in.PersonID).Scan(&personDisplayName); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("lookup person: %w", err)
	}

	if in.HasFile && in.MediaKind == MediaAudio && !in.ConsentRecorded {
		return nil, ErrAudioConsentRequired
	}

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)

	occurredAt := now
	if in.OccurredAt != nil && !in.OccurredAt.IsZero() {
		occurredAt = in.OccurredAt.UTC()
	}
	attrRole := in.AttributionRole
	if attrRole == "" {
		if in.HasFile {
			attrRole = records.AttributionLabReport
		} else {
			attrRole = records.AttributionPatientSelfReport
		}
	}
	encType := strings.TrimSpace(in.EncounterType)
	if encType == "" {
		encType = "outpatient"
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		if strings.TrimSpace(in.OriginalFilename) != "" {
			title = strings.TrimSpace(in.OriginalFilename)
		} else {
			title = "待核对记录"
		}
	}

	candidate := map[string]any{
		"title":            title,
		"encounter_type":   encType,
		"body_region":      strings.TrimSpace(in.BodyRegion),
		"occurred_at":      occurredAt.Format(time.RFC3339),
		"chief_complaint":  strings.TrimSpace(in.ChiefComplaint),
		"summary":          strings.TrimSpace(in.Summary),
		"notes":            strings.TrimSpace(in.Notes),
		"attribution_role": string(attrRole),
	}
	if in.SampledAt != nil && !in.SampledAt.IsZero() {
		candidate["sampled_at"] = in.SampledAt.UTC().Format(time.RFC3339)
	}
	candidateBytes, _ := json.Marshal(candidate)

	warningFlags := make([]string, 0)
	extractedName := strings.TrimSpace(in.ExtractedPatientName)
	nameMismatch := false
	if extractedName != "" && extractedName != strings.TrimSpace(personDisplayName) {
		nameMismatch = true
		warningFlags = append(warningFlags, "name_mismatch")
	}

	jobType := in.JobType
	if jobType == "" {
		if !in.HasFile {
			jobType = JobTypeManualCapture
		} else {
			jobType = inferJobType(in.MediaKind)
		}
	}

	var (
		rawBytes  []byte
		shaHex    string
		sizeBytes int64
	)
	if in.HasFile {
		var err error
		rawBytes, shaHex, sizeBytes, err = ReadAndHashUpload(in.Content)
		if err != nil {
			return nil, err
		}

		// Strictly per-person dedup check (NEVER cross-person!).
		existingAtt, err := s.findAttachmentByPersonAndSHA(ctx, in.PersonID, shaHex)
		if err != nil {
			return nil, err
		}
		if existingAtt != nil {
			dupWarnings := append([]string{"duplicate_in_person"}, warningFlags...)
			dupWarningsJSON, _ := json.Marshal(dupWarnings)
			jobID := newImportID("imp")
			mismatchInt := 0
			if nameMismatch {
				mismatchInt = 1
			}
			_, err := s.db.ExecContext(ctx, `
				INSERT INTO import_jobs (
					id, batch_id, person_id, encounter_id, attachment_id, job_type, status,
					candidate_payload_json, name_mismatch_detected, extracted_patient_name,
					warning_flags_json, error_code, error_message, retry_count, compute_provider,
					created_by_account_id, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 0, 'none', ?, ?, ?)
			`, jobID, nullStrPtr(in.BatchID), in.PersonID, nullStrPtr(in.EncounterID), existingAtt.ID,
				string(jobType), string(JobStatusDuplicateSkipped), string(candidateBytes),
				mismatchInt, extractedName, string(dupWarningsJSON), in.AccountID, nowStr, nowStr)
			if err != nil {
				return nil, fmt.Errorf("insert duplicate_skipped import_job: %w", err)
			}
			if s.auth != nil {
				_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
					ActorAccountID: in.AccountID,
					PersonID:       in.PersonID,
					Action:         "import_enqueue_duplicate",
					ResourceType:   "import_job",
					ResourceID:     jobID,
					Outcome:        "allowed",
					RequestID:      in.RequestID,
				})
			}
			job := ImportJob{
				ID:                   jobID,
				BatchID:              in.BatchID,
				PersonID:             in.PersonID,
				EncounterID:          in.EncounterID,
				AttachmentID:         &existingAtt.ID,
				JobType:              jobType,
				Status:               JobStatusDuplicateSkipped,
				CandidatePayloadJSON: string(candidateBytes),
				CandidatePayload:     candidate,
				NameMismatchDetected: nameMismatch,
				ExtractedPatientName: extractedName,
				WarningFlags:         dupWarnings,
				ComputeProvider:      "none",
				CreatedByAccountID:   in.AccountID,
				CreatedAt:            now,
				UpdatedAt:            now,
			}
			return &EnqueueResult{
				ImportJob:         job,
				Attachment:        existingAtt,
				DuplicateInPerson: true,
				Message:           "该档案中已存在完全相同的原件，已跳过重复存盘。",
			}, nil
		}
	}

	var savedAtt *AttachmentMeta
	var attIDPtr *string
	if in.HasFile {
		attID := newImportID("att")
		relPath, err := s.storage.SavePrivateBytes(ctx, in.PersonID, attID, rawBytes)
		if err != nil {
			return nil, err
		}
		mimeType := strings.TrimSpace(in.MimeType)
		if mimeType == "" {
			mimeType = "application/octet-stream"
		}
		mediaKind := in.MediaKind
		if mediaKind == "" {
			mediaKind = InferMediaKind(mimeType, in.OriginalFilename)
		}
		origName := strings.TrimSpace(in.OriginalFilename)
		if origName == "" {
			origName = attID + ".bin"
		}
		savedAtt = &AttachmentMeta{
			ID:                  attID,
			PersonID:            in.PersonID,
			EncounterID:         in.EncounterID,
			OriginalFilename:    origName,
			MimeType:            mimeType,
			MediaKind:           mediaKind,
			SizeBytes:           sizeBytes,
			SHA256:              shaHex,
			StorageRelPath:      relPath,
			EncryptionScheme:    s.storage.EncryptionScheme(),
			ConsentRecorded:     in.ConsentRecorded,
			Version:             1,
			UploadedByAccountID: in.AccountID,
			RecordedAt:          now,
			CreatedAt:           now,
			UpdatedAt:           now,
		}
		attIDPtr = &savedAtt.ID
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin import enqueue tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if savedAtt != nil {
		consentInt := 0
		if savedAtt.ConsentRecorded {
			consentInt = 1
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO attachments (
				id, person_id, encounter_id, original_filename, mime_type, media_kind, size_bytes,
				sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
				uploaded_by_account_id, recorded_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
		`, savedAtt.ID, savedAtt.PersonID, nullStrPtr(savedAtt.EncounterID), savedAtt.OriginalFilename,
			savedAtt.MimeType, string(savedAtt.MediaKind), savedAtt.SizeBytes, savedAtt.SHA256,
			savedAtt.StorageRelPath, savedAtt.EncryptionScheme, consentInt, savedAtt.UploadedByAccountID,
			nowStr, nowStr, nowStr)
		if err != nil {
			return nil, fmt.Errorf("insert attachment: %w", err)
		}
	}

	jobID := newImportID("imp")
	warningsJSON, _ := json.Marshal(warningFlags)
	mismatchInt := 0
	if nameMismatch {
		mismatchInt = 1
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO import_jobs (
			id, batch_id, person_id, encounter_id, attachment_id, job_type, status,
			candidate_payload_json, name_mismatch_detected, extracted_patient_name,
			warning_flags_json, error_code, error_message, retry_count, compute_provider,
			created_by_account_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 0, 'none', ?, ?, ?)
	`, jobID, nullStrPtr(in.BatchID), in.PersonID, nullStrPtr(in.EncounterID), nullStrPtr(attIDPtr),
		string(jobType), string(JobStatusNeedsReview), string(candidateBytes),
		mismatchInt, extractedName, string(warningsJSON), in.AccountID, nowStr, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert import_job: %w", err)
	}

	srID := newImportID("sr")
	pageNum := 1
	_, err = tx.ExecContext(ctx, `
		INSERT INTO source_refs (
			id, person_id, attachment_id, import_job_id, target_entity_type, target_entity_id,
			attribution_role, page_number, excerpt_label, created_at
		) VALUES (?, ?, ?, ?, 'import_job', ?, ?, ?, ?, ?)
	`, srID, in.PersonID, nullStrPtr(attIDPtr), jobID, jobID, string(attrRole), pageNum, title, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert draft source_ref: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit import enqueue tx: %w", err)
	}

	if s.auth != nil {
		_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
			ActorAccountID: in.AccountID,
			PersonID:       in.PersonID,
			Action:         "import_enqueue",
			ResourceType:   "import_job",
			ResourceID:     jobID,
			Outcome:        "allowed",
			RequestID:      in.RequestID,
		})
	}

	job := ImportJob{
		ID:                   jobID,
		BatchID:              in.BatchID,
		PersonID:             in.PersonID,
		EncounterID:          in.EncounterID,
		AttachmentID:         attIDPtr,
		SourceRefID:          &srID,
		JobType:              jobType,
		Status:               JobStatusNeedsReview,
		CandidatePayloadJSON: string(candidateBytes),
		CandidatePayload:     candidate,
		NameMismatchDetected: nameMismatch,
		ExtractedPatientName: extractedName,
		WarningFlags:         warningFlags,
		ComputeProvider:      "none",
		CreatedByAccountID:   in.AccountID,
		CreatedAt:            now,
		UpdatedAt:            now,
	}

	return &EnqueueResult{
		ImportJob:         job,
		Attachment:        savedAtt,
		DuplicateInPerson: false,
	}, nil
}

// ListForPerson returns paginated import jobs (with attachment metadata) strictly for personID.
func (s *ImportService) ListForPerson(ctx context.Context, personID string, statusFilter string, batchID string, limit int) ([]ImportJobWithAttachment, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	query := `
		SELECT
			j.id, j.batch_id, j.person_id, j.encounter_id, j.attachment_id, j.job_type, j.status,
			j.candidate_payload_json, j.name_mismatch_detected, j.extracted_patient_name,
			j.warning_flags_json, j.error_code, j.error_message, j.retry_count, j.compute_provider,
			j.created_by_account_id, j.confirmed_by_account_id, j.confirmed_at, j.created_at, j.updated_at,
			(SELECT sr.id FROM source_refs sr WHERE sr.import_job_id = j.id ORDER BY sr.created_at DESC LIMIT 1) AS source_ref_id
		FROM import_jobs j
		WHERE j.person_id = ?
	`
	args := []any{personID}
	if strings.TrimSpace(statusFilter) != "" {
		query += " AND j.status = ?"
		args = append(args, strings.TrimSpace(statusFilter))
	}
	if strings.TrimSpace(batchID) != "" {
		query += " AND j.batch_id = ?"
		args = append(args, strings.TrimSpace(batchID))
	}
	query += " ORDER BY j.created_at DESC LIMIT ?"
	args = append(args, limit)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list import_jobs: %w", err)
	}

	jobs := make([]ImportJob, 0)
	for rows.Next() {
		job, err := scanImportJobRow(rows)
		if err != nil {
			_ = rows.Close()
			return nil, err
		}
		jobs = append(jobs, job)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	// Release the single SQLite connection before issuing secondary queries for AttachmentMeta.
	_ = rows.Close()

	items := make([]ImportJobWithAttachment, 0, len(jobs))
	for _, job := range jobs {
		item := ImportJobWithAttachment{ImportJob: job}
		if job.AttachmentID != nil && *job.AttachmentID != "" {
			if att, attErr := s.GetAttachmentMeta(ctx, personID, *job.AttachmentID); attErr == nil {
				item.Attachment = att
			}
		}
		items = append(items, item)
	}
	return items, nil
}

// GetJobForAccount looks up the import job's person_id FIRST, then authorizes the caller
// before returning any metadata. Unauthorized callers receive auth.ErrForbidden with ZERO leakage.
func (s *ImportService) GetJobForAccount(ctx context.Context, principal *auth.Principal, importJobID string) (*ImportJobWithAttachment, error) {
	var personID string
	err := s.db.QueryRowContext(ctx, "SELECT person_id FROM import_jobs WHERE id = ?", importJobID).Scan(&personID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	if _, err := s.auth.AuthorizePerson(ctx, principal, personID, auth.ScopeRecordsRead); err != nil {
		return nil, err
	}

	return s.getJobByID(ctx, personID, importJobID)
}

// ConfirmJob enforces owner/guardian authorization and name-mismatch acknowledgement,
// then atomically creates/updates the confirmed Encounter, links SourceRef, records Revision,
// marks ImportJob confirmed, and writes a zero-PHI audit log.
func (s *ImportService) ConfirmJob(ctx context.Context, principal *auth.Principal, importJobID string, in ConfirmInput) (*ConfirmResult, error) {
	var personID string
	err := s.db.QueryRowContext(ctx, "SELECT person_id FROM import_jobs WHERE id = ?", importJobID).Scan(&personID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	grant, err := s.auth.AuthorizePerson(ctx, principal, personID, auth.ScopeRecordsWrite)
	if err != nil {
		return nil, err
	}
	if grant.Role != auth.RoleOwner && grant.Role != auth.RoleGuardian {
		return nil, auth.ErrForbidden
	}

	jobWithAtt, err := s.getJobByID(ctx, personID, importJobID)
	if err != nil {
		return nil, err
	}
	job := jobWithAtt.ImportJob

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)

	if strings.EqualFold(strings.TrimSpace(in.Decision), "reject") {
		if _, err := s.db.ExecContext(ctx, `
			UPDATE import_jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND person_id = ?
		`, nowStr, job.ID, personID); err != nil {
			return nil, fmt.Errorf("reject import job: %w", err)
		}
		jobWithAtt.Status = JobStatusCancelled
		jobWithAtt.UpdatedAt = now
		_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
			ActorAccountID: principal.AccountID,
			ActorRole:      string(grant.Role),
			PersonID:       personID,
			Action:         "import_reject",
			ResourceType:   "import_job",
			ResourceID:     job.ID,
			Outcome:        "allowed",
			RequestID:      in.RequestID,
		})
		return &ConfirmResult{
			ImportJob:           *jobWithAtt,
			CreatedSourceRefIDs: []string{},
			ConfirmationStatus:  records.ConfirmationRejected,
			UpdatedAt:           now,
		}, nil
	}

	if job.Status == JobStatusConfirmed {
		return nil, ErrAlreadyConfirmed
	}

	if job.NameMismatchDetected && !in.AcknowledgeNameMismatch {
		return nil, ErrNameMismatchUnacknowledged
	}

	// Merge candidate payload with confirmed overrides.
	cand := map[string]any{}
	if strings.TrimSpace(job.CandidatePayloadJSON) != "" {
		_ = json.Unmarshal([]byte(job.CandidatePayloadJSON), &cand)
	}
	if in.ConfirmedPayload != nil {
		for k, v := range in.ConfirmedPayload {
			cand[k] = v
		}
	}

	title := firstNonEmpty(in.Title, strFromMap(cand, "title"), "已核对就诊记录")
	encType := firstNonEmpty(in.EncounterType, strFromMap(cand, "encounter_type"), "outpatient")
	bodyRegion := firstNonEmpty(in.BodyRegion, strFromMap(cand, "body_region"))
	chiefComplaint := firstNonEmpty(in.ChiefComplaint, strFromMap(cand, "chief_complaint"))
	summary := firstNonEmpty(in.Summary, strFromMap(cand, "summary"), strFromMap(cand, "notes"))
	facilityName := strFromMap(cand, "facility_name")
	deptName := strFromMap(cand, "department_name")
	clinicianName := strFromMap(cand, "clinician_name")

	occurredAt := job.CreatedAt
	if in.OccurredAt != nil && !in.OccurredAt.IsZero() {
		occurredAt = in.OccurredAt.UTC()
	} else if parsed, ok := parseMapTime(cand, "occurred_at"); ok {
		occurredAt = parsed
	}

	var sampledAt *time.Time
	if in.SampledAt != nil && !in.SampledAt.IsZero() {
		t := in.SampledAt.UTC()
		sampledAt = &t
	} else if parsed, ok := parseMapTime(cand, "sampled_at"); ok {
		sampledAt = &parsed
	}

	recordedAt := job.CreatedAt.UTC()
	attrRole := in.AttributionRole
	if attrRole == "" {
		if fromCand := strFromMap(cand, "attribution_role"); fromCand != "" {
			attrRole = records.AttributionRole(fromCand)
		} else if job.AttachmentID != nil {
			attrRole = records.AttributionLabReport
		} else {
			attrRole = records.AttributionPatientSelfReport
		}
	}
	sourceOrigin := "user_manual"
	if job.AttachmentID != nil {
		sourceOrigin = "clinician_document"
	}

	pageNum := 1
	if in.PageNumber != nil && *in.PageNumber >= 1 {
		pageNum = *in.PageNumber
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin confirm tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var enc records.Encounter
	if job.EncounterID != nil && *job.EncounterID != "" {
		// Update existing encounter and bump version.
		var curVer int
		var curCreatedAt, curRecordedAt string
		err := tx.QueryRowContext(ctx, `
			SELECT version, created_at, recorded_at FROM encounters WHERE id = ? AND person_id = ?
		`, *job.EncounterID, personID).Scan(&curVer, &curCreatedAt, &curRecordedAt)
		if err != nil {
			return nil, fmt.Errorf("load linked encounter: %w", err)
		}
		newVer := curVer + 1
		_, err = tx.ExecContext(ctx, `
			UPDATE encounters
			SET encounter_type = ?, title = ?, facility_name = ?, department_name = ?, clinician_name = ?,
			    chief_complaint = ?, summary = ?, body_region = ?, occurred_at = ?, sampled_at = ?,
			    confirmation_status = 'confirmed', version = ?, confirmed_by_account_id = ?, confirmed_at = ?, updated_at = ?
			WHERE id = ? AND person_id = ?
		`, encType, title, facilityName, deptName, clinicianName, chiefComplaint, summary, bodyRegion,
			occurredAt.Format(time.RFC3339Nano), nullTimePtr(sampledAt), newVer, principal.AccountID, nowStr, nowStr,
			*job.EncounterID, personID)
		if err != nil {
			return nil, fmt.Errorf("update encounter on confirm: %w", err)
		}
		createdT, _ := parseFlexibleTime(curCreatedAt)
		recordedT, _ := parseFlexibleTime(curRecordedAt)
		enc = records.Encounter{
			ID:                 *job.EncounterID,
			PersonID:           personID,
			EncounterType:      encType,
			Title:              title,
			FacilityName:       facilityName,
			DepartmentName:     deptName,
			ClinicianName:      clinicianName,
			ChiefComplaint:     chiefComplaint,
			Summary:            summary,
			BodyRegion:         bodyRegion,
			OccurredAt:         occurredAt,
			SampledAt:          sampledAt,
			RecordedAt:         recordedT,
			SourceOrigin:       sourceOrigin,
			ConfirmationStatus: records.ConfirmationConfirmed,
			Version:            newVer,
			CreatedByAccountID: job.CreatedByAccountID,
			ConfirmedByAccount: &principal.AccountID,
			ConfirmedAt:        &now,
			CreatedAt:          createdT,
			UpdatedAt:          now,
		}
	} else {
		encID := newImportID("enc")
		_, err := tx.ExecContext(ctx, `
			INSERT INTO encounters (
				id, person_id, encounter_type, title, facility_name, department_name, clinician_name,
				chief_complaint, summary, body_region, occurred_at, sampled_at, recorded_at,
				source_origin, confirmation_status, version, created_by_account_id,
				confirmed_by_account_id, confirmed_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 1, ?, ?, ?, ?, ?)
		`, encID, personID, encType, title, facilityName, deptName, clinicianName,
			chiefComplaint, summary, bodyRegion, occurredAt.Format(time.RFC3339Nano), nullTimePtr(sampledAt),
			recordedAt.Format(time.RFC3339Nano), sourceOrigin, principal.AccountID,
			principal.AccountID, nowStr, nowStr, nowStr)
		if err != nil {
			return nil, fmt.Errorf("insert confirmed encounter: %w", err)
		}
		enc = records.Encounter{
			ID:                 encID,
			PersonID:           personID,
			EncounterType:      encType,
			Title:              title,
			FacilityName:       facilityName,
			DepartmentName:     deptName,
			ClinicianName:      clinicianName,
			ChiefComplaint:     chiefComplaint,
			Summary:            summary,
			BodyRegion:         bodyRegion,
			OccurredAt:         occurredAt,
			SampledAt:          sampledAt,
			RecordedAt:         recordedAt,
			SourceOrigin:       sourceOrigin,
			ConfirmationStatus: records.ConfirmationConfirmed,
			Version:            1,
			CreatedByAccountID: principal.AccountID,
			ConfirmedByAccount: &principal.AccountID,
			ConfirmedAt:        &now,
			CreatedAt:          now,
			UpdatedAt:          now,
		}
	}

	if job.AttachmentID != nil && *job.AttachmentID != "" {
		_, err := tx.ExecContext(ctx, `
			UPDATE attachments SET encounter_id = ?, updated_at = ? WHERE id = ? AND person_id = ?
		`, enc.ID, nowStr, *job.AttachmentID, personID)
		if err != nil {
			return nil, fmt.Errorf("link attachment to encounter: %w", err)
		}
	}

	// Update existing draft SourceRef for this import_job or insert a new one.
	var srID string
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM source_refs WHERE import_job_id = ? AND person_id = ? ORDER BY created_at DESC LIMIT 1
	`, job.ID, personID).Scan(&srID)
	if err == nil && srID != "" {
		_, err = tx.ExecContext(ctx, `
			UPDATE source_refs
			SET target_entity_type = 'encounter', target_entity_id = ?, attachment_id = ?,
			    attribution_role = ?, page_number = ?, excerpt_label = ?
			WHERE id = ? AND person_id = ?
		`, enc.ID, nullStrPtr(job.AttachmentID), string(attrRole), pageNum, title, srID, personID)
		if err != nil {
			return nil, fmt.Errorf("update source_ref on confirm: %w", err)
		}
	} else {
		srID = newImportID("sr")
		_, err = tx.ExecContext(ctx, `
			INSERT INTO source_refs (
				id, person_id, attachment_id, import_job_id, target_entity_type, target_entity_id,
				attribution_role, page_number, excerpt_label, created_at
			) VALUES (?, ?, ?, ?, 'encounter', ?, ?, ?, ?, ?)
		`, srID, personID, nullStrPtr(job.AttachmentID), job.ID, enc.ID, string(attrRole), pageNum, title, nowStr)
		if err != nil {
			return nil, fmt.Errorf("insert source_ref on confirm: %w", err)
		}
	}

	// Archive snapshot in revisions table.
	encSnap, _ := json.Marshal(enc)
	changeReason := "import_confirmed"
	if job.NameMismatchDetected {
		changeReason = "import_confirmed_name_mismatch_acknowledged"
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO revisions (id, person_id, entity_type, entity_id, version, change_reason, snapshot_json, changed_by_account_id, created_at)
		VALUES (?, ?, 'encounter', ?, ?, ?, ?, ?, ?)
	`, newImportID("rev"), personID, enc.ID, enc.Version, changeReason, string(encSnap), principal.AccountID, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert revision on confirm: %w", err)
	}

	// Mark import job confirmed.
	_, err = tx.ExecContext(ctx, `
		UPDATE import_jobs
		SET status = 'confirmed', encounter_id = ?, confirmed_by_account_id = ?, confirmed_at = ?, updated_at = ?
		WHERE id = ? AND person_id = ?
	`, enc.ID, principal.AccountID, nowStr, nowStr, job.ID, personID)
	if err != nil {
		return nil, fmt.Errorf("mark import_job confirmed: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit confirm tx: %w", err)
	}

	_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
		ActorAccountID: principal.AccountID,
		ActorRole:      string(grant.Role),
		PersonID:       personID,
		Action:         "import_confirm",
		ResourceType:   "import_job",
		ResourceID:     job.ID,
		Outcome:        "allowed",
		RequestID:      in.RequestID,
		Metadata: map[string]any{
			"name_mismatch_acknowledged": job.NameMismatchDetected && in.AcknowledgeNameMismatch,
		},
	})

	enc.SourceRefID = &srID
	jobWithAtt.Status = JobStatusConfirmed
	jobWithAtt.EncounterID = &enc.ID
	jobWithAtt.SourceRefID = &srID
	jobWithAtt.ConfirmedByAccountID = &principal.AccountID
	jobWithAtt.ConfirmedAt = &now
	jobWithAtt.UpdatedAt = now

	sr := &records.SourceRef{
		ID:               srID,
		PersonID:         personID,
		AttachmentID:     job.AttachmentID,
		ImportJobID:      &job.ID,
		TargetEntityType: "encounter",
		TargetEntityID:   enc.ID,
		AttributionRole:  attrRole,
		PageNumber:       &pageNum,
		ExcerptLabel:     title,
		CreatedAt:        now,
	}

	return &ConfirmResult{
		ImportJob:           *jobWithAtt,
		Encounter:           &enc,
		SourceRef:           sr,
		CreatedEncounterID:  &enc.ID,
		CreatedSourceRefIDs: []string{srID},
		ConfirmationStatus:  records.ConfirmationConfirmed,
		UpdatedAt:           now,
	}, nil
}

// GetAttachmentMeta loads a non-deleted attachment strictly scoped to personID.
func (s *ImportService) GetAttachmentMeta(ctx context.Context, personID string, attachmentID string) (*AttachmentMeta, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, person_id, encounter_id, original_filename, mime_type, media_kind, size_bytes,
		       sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
		       uploaded_by_account_id, recorded_at, created_at, updated_at
		FROM attachments
		WHERE id = ? AND person_id = ? AND deleted_at IS NULL
	`, attachmentID, personID)
	att, err := scanAttachmentRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return att, nil
}

func (s *ImportService) getJobByID(ctx context.Context, personID string, importJobID string) (*ImportJobWithAttachment, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT
			j.id, j.batch_id, j.person_id, j.encounter_id, j.attachment_id, j.job_type, j.status,
			j.candidate_payload_json, j.name_mismatch_detected, j.extracted_patient_name,
			j.warning_flags_json, j.error_code, j.error_message, j.retry_count, j.compute_provider,
			j.created_by_account_id, j.confirmed_by_account_id, j.confirmed_at, j.created_at, j.updated_at,
			(SELECT sr.id FROM source_refs sr WHERE sr.import_job_id = j.id ORDER BY sr.created_at DESC LIMIT 1) AS source_ref_id
		FROM import_jobs j
		WHERE j.id = ? AND j.person_id = ?
	`, importJobID, personID)
	job, err := scanImportJobRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	item := &ImportJobWithAttachment{ImportJob: job}
	if job.AttachmentID != nil && *job.AttachmentID != "" {
		if att, attErr := s.GetAttachmentMeta(ctx, personID, *job.AttachmentID); attErr == nil {
			item.Attachment = att
		}
	}
	return item, nil
}

func (s *ImportService) findAttachmentByPersonAndSHA(ctx context.Context, personID string, sha256Hex string) (*AttachmentMeta, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, person_id, encounter_id, original_filename, mime_type, media_kind, size_bytes,
		       sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
		       uploaded_by_account_id, recorded_at, created_at, updated_at
		FROM attachments
		WHERE person_id = ? AND sha256 = ? AND deleted_at IS NULL
		LIMIT 1
	`, personID, sha256Hex)
	att, err := scanAttachmentRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return att, nil
}

type scanner interface {
	Scan(dest ...any) error
}

func scanAttachmentRow(s scanner) (*AttachmentMeta, error) {
	var (
		a          AttachmentMeta
		encID      sql.NullString
		mediaKind  string
		consentInt int
		recAt      string
		createdAt  string
		updatedAt  string
	)
	if err := s.Scan(&a.ID, &a.PersonID, &encID, &a.OriginalFilename, &a.MimeType, &mediaKind, &a.SizeBytes,
		&a.SHA256, &a.StorageRelPath, &a.EncryptionScheme, &consentInt, &a.Version,
		&a.UploadedByAccountID, &recAt, &createdAt, &updatedAt); err != nil {
		return nil, err
	}
	if encID.Valid && encID.String != "" {
		v := encID.String
		a.EncounterID = &v
	}
	a.MediaKind = MediaKind(mediaKind)
	a.ConsentRecorded = consentInt == 1
	a.RecordedAt, _ = parseFlexibleTime(recAt)
	a.CreatedAt, _ = parseFlexibleTime(createdAt)
	a.UpdatedAt, _ = parseFlexibleTime(updatedAt)
	return &a, nil
}

func scanImportJobRow(s scanner) (ImportJob, error) {
	var (
		j           ImportJob
		batchID     sql.NullString
		encID       sql.NullString
		attID       sql.NullString
		jobType     string
		status      string
		mismatchInt int
		warnJSON    string
		confirmedBy sql.NullString
		confirmedAt sql.NullString
		createdAt   string
		updatedAt   string
		sourceRefID sql.NullString
	)
	if err := s.Scan(&j.ID, &batchID, &j.PersonID, &encID, &attID, &jobType, &status,
		&j.CandidatePayloadJSON, &mismatchInt, &j.ExtractedPatientName,
		&warnJSON, &j.ErrorCode, &j.ErrorMessage, &j.RetryCount, &j.ComputeProvider,
		&j.CreatedByAccountID, &confirmedBy, &confirmedAt, &createdAt, &updatedAt, &sourceRefID); err != nil {
		return ImportJob{}, err
	}
	if batchID.Valid && batchID.String != "" {
		v := batchID.String
		j.BatchID = &v
	}
	if encID.Valid && encID.String != "" {
		v := encID.String
		j.EncounterID = &v
	}
	if attID.Valid && attID.String != "" {
		v := attID.String
		j.AttachmentID = &v
	}
	if sourceRefID.Valid && sourceRefID.String != "" {
		v := sourceRefID.String
		j.SourceRefID = &v
	}
	j.JobType = ImportJobType(jobType)
	j.Status = ImportJobStatus(status)
	j.NameMismatchDetected = mismatchInt == 1
	j.WarningFlags = []string{}
	if strings.TrimSpace(warnJSON) != "" {
		_ = json.Unmarshal([]byte(warnJSON), &j.WarningFlags)
	}
	if strings.TrimSpace(j.CandidatePayloadJSON) != "" {
		var m map[string]any
		if json.Unmarshal([]byte(j.CandidatePayloadJSON), &m) == nil {
			j.CandidatePayload = m
		}
	}
	if confirmedBy.Valid && confirmedBy.String != "" {
		v := confirmedBy.String
		j.ConfirmedByAccountID = &v
	}
	if confirmedAt.Valid && confirmedAt.String != "" {
		if t, err := parseFlexibleTime(confirmedAt.String); err == nil {
			j.ConfirmedAt = &t
		}
	}
	j.CreatedAt, _ = parseFlexibleTime(createdAt)
	j.UpdatedAt, _ = parseFlexibleTime(updatedAt)
	return j, nil
}

// InferMediaKind determines a MediaKind from MIME type and file extension.
func InferMediaKind(mimeType string, filename string) MediaKind {
	m := strings.ToLower(strings.TrimSpace(mimeType))
	ext := strings.ToLower(filepath.Ext(filename))
	switch {
	case strings.HasPrefix(m, "image/") || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp" || ext == ".svg":
		return MediaImage
	case m == "application/pdf" || ext == ".pdf":
		return MediaPDF
	case strings.HasPrefix(m, "audio/") || ext == ".mp3" || ext == ".m4a" || ext == ".wav" || ext == ".ogg":
		return MediaAudio
	case m == "text/csv" || ext == ".csv":
		return MediaCSV
	case strings.HasPrefix(m, "text/") || ext == ".txt" || ext == ".md":
		return MediaDocument
	default:
		return MediaOther
	}
}

func inferJobType(kind MediaKind) ImportJobType {
	switch kind {
	case MediaImage:
		return JobTypeOCRImage
	case MediaPDF:
		return JobTypePDFText
	case MediaAudio:
		return JobTypeAudioTranscript
	case MediaCSV:
		return JobTypeCSVDevice
	default:
		return JobTypeManualCapture
	}
}

func isSafeIDSegment(v string) bool {
	if len(v) == 0 || len(v) > 128 {
		return false
	}
	for _, r := range v {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-') {
			return false
		}
	}
	return true
}

func newImportID(prefix string) string {
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	return prefix + "_" + hex.EncodeToString(buf)
}

func nullStrPtr(p *string) any {
	if p == nil || strings.TrimSpace(*p) == "" {
		return nil
	}
	return strings.TrimSpace(*p)
}

func nullTimePtr(t *time.Time) any {
	if t == nil || t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339Nano)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func strFromMap(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if v, ok := m[key]; ok {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func parseMapTime(m map[string]any, key string) (time.Time, bool) {
	s := strFromMap(m, key)
	if s == "" {
		return time.Time{}, false
	}
	t, err := parseFlexibleTime(s)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

func parseFlexibleTime(s string) (time.Time, error) {
	trimmed := strings.TrimSpace(s)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, trimmed); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid timestamp %q", trimmed)
}
