package records

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"
)

// ExportAttachmentManifestItem describes one exported attachment and its verified plaintext SHA-256.
type ExportAttachmentManifestItem struct {
	AttachmentID     string `json:"attachment_id"`
	OriginalFilename string `json:"original_filename"`
	MimeType         string `json:"mime_type"`
	SHA256           string `json:"sha256"`
	SizeBytes        int64  `json:"size_bytes"`
	ArchivePath      string `json:"archive_path"`
}

// ExportManifest is written as manifest.json inside a per-person ZIP archive.
type ExportManifest struct {
	SchemaVersion     string                         `json:"schema_version"`
	PersonID          string                         `json:"person_id"`
	PersonDisplayName string                         `json:"person_display_name"`
	ExportedAt        time.Time                      `json:"exported_at"`
	RecordCounts      map[string]int                 `json:"record_counts"`
	Attachments       []ExportAttachmentManifestItem `json:"attachments"`
}

// ExportRecordsBundle is written as records.json containing exclusively one person's records.
type ExportRecordsBundle struct {
	Person          Person           `json:"person"`
	Encounters      []Encounter      `json:"encounters"`
	Observations    []Observation    `json:"observations"`
	Conditions      []Condition      `json:"conditions"`
	MedicationPlans []MedicationPlan `json:"medication_plans"`
	DoseEvents      []DoseEvent      `json:"dose_events"`
	FollowUps       []FollowUp       `json:"follow_ups"`
	CareGoals       []CareGoal       `json:"care_goals"`
	SourceRefs      []SourceRef      `json:"source_refs"`
	Revisions       []Revision       `json:"revisions"`
}

// ExportPersonZip writes a standard ZIP archive containing manifest.json, records.json,
// and attachments/<id>_<safe_filename> raw decrypted bytes exclusively for personID.
// ZERO data from any other person is ever included.
func (s *Store) ExportPersonZip(ctx context.Context, personID string, opener AttachmentOpener, w io.Writer) error {
	person, err := s.GetPerson(ctx, personID)
	if err != nil {
		return err
	}

	encounters, err := s.ListEncounters(ctx, personID, EncounterFilter{}, PageRequest{Limit: 100})
	if err != nil {
		return err
	}
	observations, err := s.ListObservations(ctx, personID, ObservationFilter{}, PageRequest{Limit: 100})
	if err != nil {
		return err
	}
	medPlans, err := s.ListMedicationPlans(ctx, personID, "", PageRequest{Limit: 100})
	if err != nil {
		return err
	}
	doseEvents, err := s.ListDoseEvents(ctx, personID, "", "", "", PageRequest{Limit: 100})
	if err != nil {
		return err
	}
	followUps, err := s.ListFollowUps(ctx, personID, "", "", PageRequest{Limit: 100})
	if err != nil {
		return err
	}
	conditions, err := s.listConditionsForExport(ctx, personID)
	if err != nil {
		return err
	}
	careGoals, err := s.listCareGoalsForExport(ctx, personID)
	if err != nil {
		return err
	}
	sourceRefs, err := s.listSourceRefsForExport(ctx, personID)
	if err != nil {
		return err
	}
	revisions, err := s.listRevisionsForExport(ctx, personID)
	if err != nil {
		return err
	}

	type expAtt struct {
		id               string
		originalFilename string
		mimeType         string
		sha256           string
		sizeBytes        int64
		storageRelPath   string
		encryptionScheme string
	}
	attRows, err := s.db.QueryContext(ctx, `
		SELECT id, original_filename, mime_type, sha256, size_bytes, storage_rel_path, encryption_scheme
		FROM attachments
		WHERE person_id = ? AND deleted_at IS NULL
		ORDER BY created_at ASC
	`, personID)
	if err != nil {
		return fmt.Errorf("query attachments for export: %w", err)
	}
	var atts []expAtt
	for attRows.Next() {
		var a expAtt
		if err := attRows.Scan(&a.id, &a.originalFilename, &a.mimeType, &a.sha256, &a.sizeBytes, &a.storageRelPath, &a.encryptionScheme); err != nil {
			_ = attRows.Close()
			return err
		}
		atts = append(atts, a)
	}
	_ = attRows.Close()

	zw := zip.NewWriter(w)

	manifestAtts := make([]ExportAttachmentManifestItem, 0, len(atts))
	for _, a := range atts {
		safeName := sanitizeExportFilename(a.originalFilename)
		archivePath := fmt.Sprintf("attachments/%s_%s", a.id, safeName)

		var rawBytes []byte
		if opener != nil {
			rc, err := opener.OpenPrivateWithScheme(ctx, personID, a.storageRelPath, a.encryptionScheme)
			if err != nil {
				_ = zw.Close()
				return fmt.Errorf("open attachment %s for export: %w", a.id, err)
			}
			rawBytes, err = io.ReadAll(rc)
			_ = rc.Close()
			if err != nil {
				_ = zw.Close()
				return fmt.Errorf("read attachment %s for export: %w", a.id, err)
			}
		}

		sum := sha256.Sum256(rawBytes)
		computedSHA := hex.EncodeToString(sum[:])

		entry, err := zw.Create(archivePath)
		if err != nil {
			_ = zw.Close()
			return err
		}
		if _, err := entry.Write(rawBytes); err != nil {
			_ = zw.Close()
			return err
		}

		manifestAtts = append(manifestAtts, ExportAttachmentManifestItem{
			AttachmentID:     a.id,
			OriginalFilename: a.originalFilename,
			MimeType:         a.mimeType,
			SHA256:           computedSHA,
			SizeBytes:        int64(len(rawBytes)),
			ArchivePath:      archivePath,
		})
	}

	bundle := ExportRecordsBundle{
		Person:          *person,
		Encounters:      encounters.Items,
		Observations:    observations.Items,
		Conditions:      conditions,
		MedicationPlans: medPlans.Items,
		DoseEvents:      doseEvents.Items,
		FollowUps:       followUps.Items,
		CareGoals:       careGoals,
		SourceRefs:      sourceRefs,
		Revisions:       revisions,
	}
	recordsJSON, err := json.MarshalIndent(bundle, "", "  ")
	if err != nil {
		_ = zw.Close()
		return err
	}
	recEntry, err := zw.Create("records.json")
	if err != nil {
		_ = zw.Close()
		return err
	}
	if _, err := recEntry.Write(recordsJSON); err != nil {
		_ = zw.Close()
		return err
	}

	manifest := ExportManifest{
		SchemaVersion:     "1.0.0",
		PersonID:          person.ID,
		PersonDisplayName: person.DisplayName,
		ExportedAt:        s.nowFn().UTC(),
		RecordCounts: map[string]int{
			"encounters":       len(bundle.Encounters),
			"observations":     len(bundle.Observations),
			"conditions":       len(bundle.Conditions),
			"medication_plans": len(bundle.MedicationPlans),
			"dose_events":      len(bundle.DoseEvents),
			"follow_ups":       len(bundle.FollowUps),
			"care_goals":       len(bundle.CareGoals),
			"source_refs":      len(bundle.SourceRefs),
			"revisions":        len(bundle.Revisions),
			"attachments":      len(manifestAtts),
		},
		Attachments: manifestAtts,
	}
	manifestJSON, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		_ = zw.Close()
		return err
	}
	manEntry, err := zw.Create("manifest.json")
	if err != nil {
		_ = zw.Close()
		return err
	}
	if _, err := manEntry.Write(manifestJSON); err != nil {
		_ = zw.Close()
		return err
	}

	return zw.Close()
}

func (s *Store) listConditionsForExport(ctx context.Context, personID string) ([]Condition, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, person_id, encounter_id, source_ref_id, name, body_region, clinical_status,
		       assertion_source, severity, summary, occurred_at, recorded_at, confirmation_status,
		       version, created_by_account_id, created_at, updated_at
		FROM conditions WHERE person_id = ? ORDER BY occurred_at DESC
	`, personID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]Condition, 0)
	for rows.Next() {
		var (
			c                        Condition
			encID, srID              sql.NullString
			occ, rec, conf, cre, upd string
		)
		if err := rows.Scan(&c.ID, &c.PersonID, &encID, &srID, &c.Name, &c.BodyRegion, &c.ClinicalStatus,
			&c.AssertionSource, &c.Severity, &c.Summary, &occ, &rec, &conf, &c.Version,
			&c.CreatedByAccountID, &cre, &upd); err != nil {
			return nil, err
		}
		c.EncounterID = nullStrToPtr(encID)
		c.SourceRefID = nullStrToPtr(srID)
		c.OccurredAt, _ = parseTime(occ)
		c.RecordedAt, _ = parseTime(rec)
		c.ConfirmationStatus = ConfirmationStatus(conf)
		c.CreatedAt, _ = parseTime(cre)
		c.UpdatedAt, _ = parseTime(upd)
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) listCareGoalsForExport(ctx context.Context, personID string) ([]CareGoal, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, person_id, condition_id, source_ref_id, category, title, agreed_action,
		       responsible_label, next_review_at, progress_note, is_medical_order, status,
		       occurred_at, recorded_at, confirmation_status, version, created_by_account_id,
		       created_at, updated_at
		FROM care_goals WHERE person_id = ? ORDER BY created_at DESC
	`, personID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]CareGoal, 0)
	for rows.Next() {
		var (
			g                            CareGoal
			condID, srID, nextRev        sql.NullString
			isMed                        int
			st, occ, rec, conf, cre, upd string
		)
		if err := rows.Scan(&g.ID, &g.PersonID, &condID, &srID, &g.Category, &g.Title, &g.AgreedAction,
			&g.ResponsibleLabel, &nextRev, &g.ProgressNote, &isMed, &st,
			&occ, &rec, &conf, &g.Version, &g.CreatedByAccountID, &cre, &upd); err != nil {
			return nil, err
		}
		g.ConditionID = nullStrToPtr(condID)
		g.SourceRefID = nullStrToPtr(srID)
		g.NextReviewAt = parseNullTime(nextRev)
		g.IsMedicalOrder = isMed == 1
		g.Status = CareGoalStatus(st)
		g.OccurredAt, _ = parseTime(occ)
		g.RecordedAt, _ = parseTime(rec)
		g.ConfirmationStatus = ConfirmationStatus(conf)
		g.CreatedAt, _ = parseTime(cre)
		g.UpdatedAt, _ = parseTime(upd)
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *Store) listSourceRefsForExport(ctx context.Context, personID string) ([]SourceRef, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, person_id, attachment_id, import_job_id, target_entity_type, target_entity_id,
		       attribution_role, page_number, bbox_json, audio_start_ms, audio_end_ms, excerpt_label, created_at
		FROM source_refs WHERE person_id = ? ORDER BY created_at DESC
	`, personID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]SourceRef, 0)
	for rows.Next() {
		var (
			sr                   SourceRef
			attID, jobID, bbox   sql.NullString
			page, aStart, aEnd   sql.NullInt64
			attrRole, createdStr string
		)
		if err := rows.Scan(&sr.ID, &sr.PersonID, &attID, &jobID, &sr.TargetEntityType, &sr.TargetEntityID,
			&attrRole, &page, &bbox, &aStart, &aEnd, &sr.ExcerptLabel, &createdStr); err != nil {
			return nil, err
		}
		sr.AttachmentID = nullStrToPtr(attID)
		sr.ImportJobID = nullStrToPtr(jobID)
		sr.AttributionRole = AttributionRole(attrRole)
		if page.Valid {
			v := int(page.Int64)
			sr.PageNumber = &v
		}
		sr.BBoxJSON = nullStrToPtr(bbox)
		if aStart.Valid {
			v := aStart.Int64
			sr.AudioStartMS = &v
		}
		if aEnd.Valid {
			v := aEnd.Int64
			sr.AudioEndMS = &v
		}
		sr.CreatedAt, _ = parseTime(createdStr)
		out = append(out, sr)
	}
	return out, rows.Err()
}

func (s *Store) listRevisionsForExport(ctx context.Context, personID string) ([]Revision, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, person_id, entity_type, entity_id, version, change_reason, snapshot_json, changed_by_account_id, created_at
		FROM revisions WHERE person_id = ? ORDER BY created_at DESC
	`, personID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]Revision, 0)
	for rows.Next() {
		var r Revision
		var createdStr string
		if err := rows.Scan(&r.ID, &r.PersonID, &r.EntityType, &r.EntityID, &r.Version, &r.ChangeReason, &r.SnapshotJSON, &r.ChangedByAccountID, &createdStr); err != nil {
			return nil, err
		}
		r.CreatedAt, _ = parseTime(createdStr)
		out = append(out, r)
	}
	return out, rows.Err()
}

func sanitizeExportFilename(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" || base == `\` {
		return "file.bin"
	}
	var b strings.Builder
	for _, r := range base {
		switch {
		case r == '/' || r == '\\' || r == ':' || r == '*' || r == '?' || r == '"' || r == '<' || r == '>' || r == '|' || r < 32:
			b.WriteByte('_')
		default:
			b.WriteRune(r)
		}
	}
	cleaned := strings.Trim(b.String(), ". ")
	if cleaned == "" {
		return "file.bin"
	}
	return cleaned
}
