package records

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"owncore.health/server/internal/auth"
)

// Store provides explicit person-scoped SQL persistence for all health archive entities.
type Store struct {
	db    *sql.DB
	auth  *auth.LocalAuthProvider
	nowFn func() time.Time
}

// NewStore constructs a SQLite-backed Store.
func NewStore(db *sql.DB, authProvider *auth.LocalAuthProvider) *Store {
	return &Store{
		db:    db,
		auth:  authProvider,
		nowFn: func() time.Time { return time.Now().UTC() },
	}
}

// CreatePersonInput holds parameters for creating a Person + initial owner/guardian Grant.
type CreatePersonInput struct {
	ID            string
	DisplayName   string
	RelationLabel string
	BirthDate     *string
	BiologicalSex string
	IsMinor       bool
	ActorID       string
	RequestID     string
}

// ListPersonsForAccount returns ONLY persons for which accountID has an active, unrevoked, unexpired Grant.
// Accounts with is_system_admin=1 and zero Grants receive an empty slice [].
func (s *Store) ListPersonsForAccount(ctx context.Context, accountID string) ([]PersonWithGrant, error) {
	personIDs, err := s.auth.ListAccessiblePersonIDs(ctx, accountID)
	if err != nil {
		return nil, err
	}
	result := make([]PersonWithGrant, 0, len(personIDs))
	for _, pid := range personIDs {
		p, err := s.GetPersonWithGrant(ctx, accountID, pid)
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				continue
			}
			return nil, err
		}
		result = append(result, *p)
	}
	return result, nil
}

// GetPersonWithGrant loads a Person along with the caller's active Grant role/scopes and data_updated_at.
func (s *Store) GetPersonWithGrant(ctx context.Context, accountID string, personID string) (*PersonWithGrant, error) {
	p, err := s.GetPerson(ctx, personID)
	if err != nil {
		return nil, err
	}
	grant, err := s.auth.GetActiveGrant(ctx, accountID, personID)
	if err != nil {
		return nil, err
	}
	if grant == nil {
		return nil, auth.ErrForbidden
	}
	scopes := grant.Scopes
	if scopes == nil {
		scopes = []string{}
	}
	updatedAt, err := s.ComputeDataUpdatedAt(ctx, personID)
	if err != nil {
		return nil, err
	}
	return &PersonWithGrant{
		Person:        *p,
		MyRole:        string(grant.Role),
		MyScopes:      scopes,
		DataUpdatedAt: updatedAt,
	}, nil
}

// GetPerson loads a Person row by ID.
func (s *Store) GetPerson(ctx context.Context, personID string) (*Person, error) {
	var (
		p          Person
		birthDate  sql.NullString
		isMinorInt int
		archivedAt sql.NullString
		createdAt  string
		updatedAt  string
	)
	err := s.db.QueryRowContext(ctx, `
		SELECT id, display_name, relation_label, birth_date, biological_sex, is_minor,
		       created_by_account_id, archived_at, created_at, updated_at
		FROM persons
		WHERE id = ?
	`, personID).Scan(&p.ID, &p.DisplayName, &p.RelationLabel, &birthDate, &p.BiologicalSex,
		&isMinorInt, &p.CreatedByAccountID, &archivedAt, &createdAt, &updatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if birthDate.Valid && strings.TrimSpace(birthDate.String) != "" {
		v := birthDate.String
		p.BirthDate = &v
	}
	p.IsMinor = isMinorInt == 1
	if archivedAt.Valid && strings.TrimSpace(archivedAt.String) != "" {
		if t, err := parseTime(archivedAt.String); err == nil {
			p.ArchivedAt = &t
		}
	}
	p.CreatedAt, _ = parseTime(createdAt)
	p.UpdatedAt, _ = parseTime(updatedAt)
	return &p, nil
}

// CreatePerson atomically creates a Person and binds an initial owner (!is_minor) or guardian (is_minor) Grant.
func (s *Store) CreatePerson(ctx context.Context, in CreatePersonInput) (*PersonWithGrant, error) {
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		return nil, fmt.Errorf("%w: display_name is required", ErrInvalidInput)
	}
	bioSex := strings.TrimSpace(in.BiologicalSex)
	if bioSex == "" {
		bioSex = "unknown"
	}
	switch bioSex {
	case "female", "male", "other", "unknown":
	default:
		return nil, fmt.Errorf("%w: invalid biological_sex", ErrInvalidInput)
	}

	personID := strings.TrimSpace(in.ID)
	if personID == "" {
		personID = newRecID("person")
	}
	relLabel := strings.TrimSpace(in.RelationLabel)
	if relLabel == "" {
		if in.IsMinor {
			relLabel = "受监护成员"
		} else {
			relLabel = "本人"
		}
	}
	isMinorInt := 0
	role := auth.RoleOwner
	if in.IsMinor {
		isMinorInt = 1
		role = auth.RoleGuardian
	}
	scopes := auth.DefaultScopesForRole(role)
	scopesBytes, _ := json.Marshal(scopes)

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	grantID := newRecID("grant")

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO persons (id, display_name, relation_label, birth_date, biological_sex, is_minor, created_by_account_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, personID, displayName, relLabel, nullStrPtr(in.BirthDate), bioSex, isMinorInt, in.ActorID, nowStr, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert person: %w", err)
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO grants (id, person_id, grantee_account_id, granted_by_account_id, role, scopes_json, notes, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, 'initial_creator_grant', ?, ?)
	`, grantID, personID, in.ActorID, in.ActorID, string(role), string(scopesBytes), nowStr, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert initial grant: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	if s.auth != nil {
		_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
			ActorAccountID: in.ActorID,
			ActorRole:      string(role),
			PersonID:       personID,
			Action:         "person_create",
			ResourceType:   "person",
			ResourceID:     personID,
			Outcome:        "allowed",
			RequestID:      in.RequestID,
		})
	}

	return &PersonWithGrant{
		Person: Person{
			ID:                 personID,
			DisplayName:        displayName,
			RelationLabel:      relLabel,
			BirthDate:          in.BirthDate,
			BiologicalSex:      bioSex,
			IsMinor:            in.IsMinor,
			CreatedByAccountID: in.ActorID,
			CreatedAt:          now,
			UpdatedAt:          now,
		},
		MyRole:        string(role),
		MyScopes:      scopes,
		DataUpdatedAt: nil,
	}, nil
}

// ComputeDataUpdatedAt finds the maximum updated_at across all health records belonging to personID (nil if none).
func (s *Store) ComputeDataUpdatedAt(ctx context.Context, personID string) (*time.Time, error) {
	var maxTS sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT MAX(ts) FROM (
			SELECT MAX(updated_at) AS ts FROM encounters WHERE person_id = ?
			UNION ALL
			SELECT MAX(updated_at) AS ts FROM observations WHERE person_id = ?
			UNION ALL
			SELECT MAX(updated_at) AS ts FROM medication_plans WHERE person_id = ?
			UNION ALL
			SELECT MAX(updated_at) AS ts FROM dose_events WHERE person_id = ?
			UNION ALL
			SELECT MAX(updated_at) AS ts FROM follow_ups WHERE person_id = ?
			UNION ALL
			SELECT MAX(updated_at) AS ts FROM attachments WHERE person_id = ? AND deleted_at IS NULL
			UNION ALL
			SELECT MAX(updated_at) AS ts FROM conditions WHERE person_id = ?
		)
	`, personID, personID, personID, personID, personID, personID, personID).Scan(&maxTS)
	if err != nil {
		return nil, err
	}
	if !maxTS.Valid || strings.TrimSpace(maxTS.String) == "" {
		return nil, nil
	}
	t, err := parseTime(maxTS.String)
	if err != nil {
		return nil, nil
	}
	return &t, nil
}

// CreateGrantInput holds parameters for creating a least-privilege Grant.
type CreateGrantInput struct {
	PersonID         string
	GranteeAccountID string
	GranteeUsername  string
	GrantedByID      string
	ActorRole        string
	Role             auth.Role
	Scopes           []string
	ValidFrom        *time.Time
	ExpiresAt        *time.Time
	Notes            string
	RequestID        string
}

// ListGrantsByPerson returns all grants (active and historical) for personID joined with account identifiers.
func (s *Store) ListGrantsByPerson(ctx context.Context, personID string) ([]GrantItem, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT g.id, g.person_id, g.grantee_account_id, a.username, a.display_name,
		       g.granted_by_account_id, g.role, g.scopes_json, g.valid_from, g.expires_at,
		       g.revoked_at, g.notes, g.created_at, g.updated_at
		FROM grants g
		JOIN accounts a ON a.id = g.grantee_account_id
		WHERE g.person_id = ?
		ORDER BY g.revoked_at IS NOT NULL ASC, g.created_at DESC
	`, personID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	items := make([]GrantItem, 0)
	for rows.Next() {
		item, err := scanGrantItemRow(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// CreateGrant creates a least-privilege Grant for an existing account (resolved by ID or username).
func (s *Store) CreateGrant(ctx context.Context, in CreateGrantInput) (*GrantItem, error) {
	if !in.Role.Valid() {
		return nil, fmt.Errorf("%w: invalid grant role", ErrInvalidInput)
	}

	var granteeID, granteeUser, granteeDisplay string
	if strings.TrimSpace(in.GranteeAccountID) != "" {
		err := s.db.QueryRowContext(ctx, `
			SELECT id, username, display_name FROM accounts WHERE id = ?
		`, strings.TrimSpace(in.GranteeAccountID)).Scan(&granteeID, &granteeUser, &granteeDisplay)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNotFound
			}
			return nil, err
		}
	} else if strings.TrimSpace(in.GranteeUsername) != "" {
		err := s.db.QueryRowContext(ctx, `
			SELECT id, username, display_name FROM accounts WHERE username = ?
		`, strings.TrimSpace(in.GranteeUsername)).Scan(&granteeID, &granteeUser, &granteeDisplay)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNotFound
			}
			return nil, err
		}
	} else {
		return nil, fmt.Errorf("%w: grantee_account_id or grantee_username is required", ErrInvalidInput)
	}

	scopes := in.Scopes
	if len(scopes) == 0 {
		scopes = auth.DefaultScopesForRole(in.Role)
	}
	// Enforce least-privilege ceilings: caregiver may never be assigned grants:manage or person:delete.
	if in.Role == auth.RoleCaregiver {
		for _, sc := range scopes {
			if sc == auth.ScopeGrantsManage || sc == auth.ScopePersonDelete {
				return nil, fmt.Errorf("%w: caregiver cannot hold %s", ErrInvalidInput, sc)
			}
		}
	}
	scopesJSON, _ := json.Marshal(scopes)

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	grantID := newRecID("grant")

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO grants (
			id, person_id, grantee_account_id, granted_by_account_id, role, scopes_json,
			valid_from, expires_at, notes, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, grantID, in.PersonID, granteeID, in.GrantedByID, string(in.Role), string(scopesJSON),
		nullTimePtr(in.ValidFrom), nullTimePtr(in.ExpiresAt), strings.TrimSpace(in.Notes), nowStr, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert grant: %w", err)
	}

	if s.auth != nil {
		_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
			ActorAccountID: in.GrantedByID,
			ActorRole:      in.ActorRole,
			PersonID:       in.PersonID,
			Action:         "grant_create",
			ResourceType:   "grant",
			ResourceID:     grantID,
			Outcome:        "allowed",
			RequestID:      in.RequestID,
			Metadata: map[string]any{
				"role": string(in.Role),
			},
		})
	}

	return &GrantItem{
		ID:                 grantID,
		PersonID:           in.PersonID,
		GranteeAccountID:   granteeID,
		GranteeUsername:    granteeUser,
		GranteeDisplayName: granteeDisplay,
		GrantedByAccountID: in.GrantedByID,
		Role:               string(in.Role),
		Scopes:             scopes,
		ValidFrom:          in.ValidFrom,
		ExpiresAt:          in.ExpiresAt,
		Notes:              strings.TrimSpace(in.Notes),
		CreatedAt:          now,
		UpdatedAt:          now,
	}, nil
}

// RevokeGrant sets revoked_at immediately so the grantee loses access on the very next request.
func (s *Store) RevokeGrant(ctx context.Context, personID string, grantID string, actorID string, actorRole string, requestID string) (*GrantItem, error) {
	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)

	res, err := s.db.ExecContext(ctx, `
		UPDATE grants
		SET revoked_at = COALESCE(revoked_at, ?), revoked_by_account_id = COALESCE(revoked_by_account_id, ?), updated_at = ?
		WHERE id = ? AND person_id = ?
	`, nowStr, actorID, nowStr, grantID, personID)
	if err != nil {
		return nil, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return nil, ErrNotFound
	}

	row := s.db.QueryRowContext(ctx, `
		SELECT g.id, g.person_id, g.grantee_account_id, a.username, a.display_name,
		       g.granted_by_account_id, g.role, g.scopes_json, g.valid_from, g.expires_at,
		       g.revoked_at, g.notes, g.created_at, g.updated_at
		FROM grants g
		JOIN accounts a ON a.id = g.grantee_account_id
		WHERE g.id = ? AND g.person_id = ?
	`, grantID, personID)
	item, err := scanGrantItemRow(row)
	if err != nil {
		return nil, err
	}

	if s.auth != nil {
		_ = s.auth.WriteAudit(ctx, auth.AuditEntry{
			ActorAccountID: actorID,
			ActorRole:      actorRole,
			PersonID:       personID,
			Action:         "grant_revoke",
			ResourceType:   "grant",
			ResourceID:     grantID,
			Outcome:        "allowed",
			RequestID:      requestID,
		})
	}
	return &item, nil
}

// EncounterFilter narrows encounter listings for a single Person.
type EncounterFilter struct {
	From       string
	To         string
	BodyRegion string
}

// ListEncounters lists encounters strictly scoped to personID.
func (s *Store) ListEncounters(ctx context.Context, personID string, filter EncounterFilter, page PageRequest) (PageResult[Encounter], error) {
	limit := normalizeLimit(page.Limit)
	query := `
		SELECT e.id, e.person_id, e.encounter_type, e.title, e.facility_name, e.department_name, e.clinician_name,
		       e.chief_complaint, e.summary, e.body_region, e.occurred_at, e.sampled_at, e.recorded_at,
		       e.source_origin, e.confirmation_status, e.version, e.created_by_account_id,
		       e.confirmed_by_account_id, e.confirmed_at, e.created_at, e.updated_at,
		       (SELECT sr.id FROM source_refs sr WHERE sr.person_id = e.person_id AND sr.target_entity_type = 'encounter' AND sr.target_entity_id = e.id ORDER BY sr.created_at DESC LIMIT 1) AS source_ref_id
		FROM encounters e
		WHERE e.person_id = ?
	`
	args := []any{personID}
	if strings.TrimSpace(filter.From) != "" {
		query += " AND e.occurred_at >= ?"
		args = append(args, strings.TrimSpace(filter.From))
	}
	if strings.TrimSpace(filter.To) != "" {
		query += " AND e.occurred_at <= ?"
		args = append(args, endOfDayIfDateOnly(filter.To))
	}
	if strings.TrimSpace(filter.BodyRegion) != "" {
		query += " AND e.body_region = ?"
		args = append(args, strings.TrimSpace(filter.BodyRegion))
	}
	offset := parseOffsetCursor(page.Cursor)
	query += " ORDER BY e.occurred_at DESC, e.created_at DESC LIMIT ? OFFSET ?"
	args = append(args, limit+1, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return PageResult[Encounter]{}, err
	}
	defer func() { _ = rows.Close() }()

	items := make([]Encounter, 0)
	for rows.Next() {
		e, err := scanEncounterRow(rows)
		if err != nil {
			return PageResult[Encounter]{}, err
		}
		items = append(items, e)
	}
	if err := rows.Err(); err != nil {
		return PageResult[Encounter]{}, err
	}
	nextCursor := ""
	if len(items) > limit {
		items = items[:limit]
		nextCursor = encodeOffsetCursor(offset + limit)
	}
	return PageResult[Encounter]{Items: items, NextCursor: nextCursor}, nil
}

// CreateEncounter inserts a new person-scoped Encounter.
func (s *Store) CreateEncounter(ctx context.Context, personID string, enc Encounter) (*Encounter, error) {
	if strings.TrimSpace(enc.Title) == "" {
		return nil, fmt.Errorf("%w: title is required", ErrInvalidInput)
	}
	now := s.nowFn().UTC()
	if enc.ID == "" {
		enc.ID = newRecID("enc")
	}
	enc.PersonID = personID
	if enc.EncounterType == "" {
		enc.EncounterType = "outpatient"
	}
	if enc.SourceOrigin == "" {
		enc.SourceOrigin = "user_manual"
	}
	if enc.ConfirmationStatus == "" {
		enc.ConfirmationStatus = ConfirmationConfirmed
	}
	if enc.OccurredAt.IsZero() {
		enc.OccurredAt = now
	}
	if enc.RecordedAt.IsZero() {
		enc.RecordedAt = now
	}
	enc.Version = 1
	enc.CreatedAt = now
	enc.UpdatedAt = now
	if enc.ConfirmationStatus == ConfirmationConfirmed && enc.ConfirmedAt == nil {
		enc.ConfirmedAt = &now
		enc.ConfirmedByAccount = &enc.CreatedByAccountID
	}

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO encounters (
			id, person_id, encounter_type, title, facility_name, department_name, clinician_name,
			chief_complaint, summary, body_region, occurred_at, sampled_at, recorded_at,
			source_origin, confirmation_status, version, created_by_account_id,
			confirmed_by_account_id, confirmed_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, enc.ID, enc.PersonID, enc.EncounterType, enc.Title, enc.FacilityName, enc.DepartmentName, enc.ClinicianName,
		enc.ChiefComplaint, enc.Summary, enc.BodyRegion, enc.OccurredAt.UTC().Format(time.RFC3339Nano),
		nullTimePtr(enc.SampledAt), enc.RecordedAt.UTC().Format(time.RFC3339Nano), enc.SourceOrigin,
		string(enc.ConfirmationStatus), enc.Version, enc.CreatedByAccountID,
		nullStrPtr(enc.ConfirmedByAccount), nullTimePtr(enc.ConfirmedAt),
		now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return nil, fmt.Errorf("insert encounter: %w", err)
	}
	return &enc, nil
}

// UpdateEncounterInput carries optional fields for updating an Encounter while preserving revision history.
type UpdateEncounterInput struct {
	EncounterType      *string
	Title              *string
	FacilityName       *string
	DepartmentName     *string
	ClinicianName      *string
	ChiefComplaint     *string
	Summary            *string
	BodyRegion         *string
	OccurredAt         *time.Time
	SampledAt          *time.Time
	ConfirmationStatus *ConfirmationStatus
	ChangeReason       string
	ActorID            string
}

// UpdateEncounter archives the prior Encounter snapshot to revisions, increments version, and applies edits.
func (s *Store) UpdateEncounter(ctx context.Context, personID string, encounterID string, in UpdateEncounterInput) (*Encounter, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `
		SELECT e.id, e.person_id, e.encounter_type, e.title, e.facility_name, e.department_name, e.clinician_name,
		       e.chief_complaint, e.summary, e.body_region, e.occurred_at, e.sampled_at, e.recorded_at,
		       e.source_origin, e.confirmation_status, e.version, e.created_by_account_id,
		       e.confirmed_by_account_id, e.confirmed_at, e.created_at, e.updated_at,
		       (SELECT sr.id FROM source_refs sr WHERE sr.person_id = e.person_id AND sr.target_entity_type = 'encounter' AND sr.target_entity_id = e.id ORDER BY sr.created_at DESC LIMIT 1) AS source_ref_id
		FROM encounters e
		WHERE e.id = ? AND e.person_id = ?
	`, encounterID, personID)
	cur, err := scanEncounterRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	if err := insertRevisionTx(ctx, tx, personID, "encounter", cur.ID, cur.Version, firstNonEmpty(in.ChangeReason, "encounter_updated"), cur, in.ActorID, nowStr); err != nil {
		return nil, err
	}

	if in.EncounterType != nil && strings.TrimSpace(*in.EncounterType) != "" {
		cur.EncounterType = strings.TrimSpace(*in.EncounterType)
	}
	if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
		cur.Title = strings.TrimSpace(*in.Title)
	}
	if in.FacilityName != nil {
		cur.FacilityName = strings.TrimSpace(*in.FacilityName)
	}
	if in.DepartmentName != nil {
		cur.DepartmentName = strings.TrimSpace(*in.DepartmentName)
	}
	if in.ClinicianName != nil {
		cur.ClinicianName = strings.TrimSpace(*in.ClinicianName)
	}
	if in.ChiefComplaint != nil {
		cur.ChiefComplaint = strings.TrimSpace(*in.ChiefComplaint)
	}
	if in.Summary != nil {
		cur.Summary = strings.TrimSpace(*in.Summary)
	}
	if in.BodyRegion != nil {
		cur.BodyRegion = strings.TrimSpace(*in.BodyRegion)
	}
	if in.OccurredAt != nil && !in.OccurredAt.IsZero() {
		cur.OccurredAt = in.OccurredAt.UTC()
	}
	if in.SampledAt != nil {
		t := in.SampledAt.UTC()
		cur.SampledAt = &t
	}
	if in.ConfirmationStatus != nil && *in.ConfirmationStatus != "" {
		cur.ConfirmationStatus = *in.ConfirmationStatus
		if cur.ConfirmationStatus == ConfirmationConfirmed && cur.ConfirmedAt == nil {
			cur.ConfirmedAt = &now
			cur.ConfirmedByAccount = &in.ActorID
		}
	}
	cur.Version++
	cur.UpdatedAt = now

	_, err = tx.ExecContext(ctx, `
		UPDATE encounters
		SET encounter_type = ?, title = ?, facility_name = ?, department_name = ?, clinician_name = ?,
		    chief_complaint = ?, summary = ?, body_region = ?, occurred_at = ?, sampled_at = ?,
		    confirmation_status = ?, version = ?, confirmed_by_account_id = ?, confirmed_at = ?, updated_at = ?
		WHERE id = ? AND person_id = ?
	`, cur.EncounterType, cur.Title, cur.FacilityName, cur.DepartmentName, cur.ClinicianName,
		cur.ChiefComplaint, cur.Summary, cur.BodyRegion, cur.OccurredAt.Format(time.RFC3339Nano),
		nullTimePtr(cur.SampledAt), string(cur.ConfirmationStatus), cur.Version,
		nullStrPtr(cur.ConfirmedByAccount), nullTimePtr(cur.ConfirmedAt), nowStr, cur.ID, personID)
	if err != nil {
		return nil, fmt.Errorf("update encounter: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &cur, nil
}

// ListFollowUps queries follow-ups strictly scoped to personID.
func (s *Store) ListFollowUps(ctx context.Context, personID string, statusFilter string, bodyRegion string, page PageRequest) (PageResult[FollowUp], error) {
	limit := normalizeLimit(page.Limit)
	query := `
		SELECT id, person_id, encounter_id, condition_id, source_ref_id, completed_encounter_id,
		       completed_attachment_id, title, description, body_region, due_date, date_source,
		       status, occurred_at, recorded_at, confirmation_status, version, created_by_account_id,
		       completed_at, created_at, updated_at
		FROM follow_ups
		WHERE person_id = ?
	`
	args := []any{personID}
	if strings.TrimSpace(statusFilter) != "" {
		query += " AND status = ?"
		args = append(args, strings.TrimSpace(statusFilter))
	}
	if strings.TrimSpace(bodyRegion) != "" {
		query += " AND body_region = ?"
		args = append(args, strings.TrimSpace(bodyRegion))
	}
	offset := parseOffsetCursor(page.Cursor)
	query += " ORDER BY CASE status WHEN 'overdue' THEN 1 WHEN 'due' THEN 2 WHEN 'pending' THEN 3 WHEN 'completed' THEN 4 ELSE 5 END, due_date ASC, created_at DESC LIMIT ? OFFSET ?"
	args = append(args, limit+1, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return PageResult[FollowUp]{}, err
	}
	defer func() { _ = rows.Close() }()

	items := make([]FollowUp, 0)
	for rows.Next() {
		f, err := scanFollowUpRow(rows)
		if err != nil {
			return PageResult[FollowUp]{}, err
		}
		items = append(items, f)
	}
	if err := rows.Err(); err != nil {
		return PageResult[FollowUp]{}, err
	}
	nextCursor := ""
	if len(items) > limit {
		items = items[:limit]
		nextCursor = encodeOffsetCursor(offset + limit)
	}
	return PageResult[FollowUp]{Items: items, NextCursor: nextCursor}, nil
}

// CreateFollowUp inserts a person-scoped FollowUp, enforcing inferred_pending -> pending / pending_review.
func (s *Store) CreateFollowUp(ctx context.Context, personID string, fu FollowUp) (*FollowUp, error) {
	if strings.TrimSpace(fu.Title) == "" {
		return nil, fmt.Errorf("%w: title is required", ErrInvalidInput)
	}
	if fu.DateSource == "" {
		fu.DateSource = DateSourceUserSet
	}
	switch fu.DateSource {
	case DateSourceDoctorExplicit, DateSourceUserSet, DateSourceInferredPending:
	default:
		return nil, fmt.Errorf("%w: invalid date_source", ErrInvalidInput)
	}

	now := s.nowFn().UTC()
	if fu.ID == "" {
		fu.ID = newRecID("fu")
	}
	fu.PersonID = personID
	if fu.DateSource == DateSourceInferredPending {
		// Inferred dates MUST start as pending & pending_review until human confirmation.
		fu.Status = FollowUpPending
		fu.ConfirmationStatus = ConfirmationPendingReview
	} else {
		if fu.Status == "" {
			fu.Status = FollowUpPending
		}
		if fu.ConfirmationStatus == "" {
			fu.ConfirmationStatus = ConfirmationConfirmed
		}
	}
	if fu.OccurredAt.IsZero() {
		fu.OccurredAt = now
	}
	if fu.RecordedAt.IsZero() {
		fu.RecordedAt = now
	}
	fu.Version = 1
	fu.CreatedAt = now
	fu.UpdatedAt = now

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO follow_ups (
			id, person_id, encounter_id, condition_id, source_ref_id, completed_encounter_id,
			completed_attachment_id, title, description, body_region, due_date, date_source,
			status, occurred_at, recorded_at, confirmation_status, version, created_by_account_id,
			completed_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, fu.ID, fu.PersonID, nullStrPtr(fu.EncounterID), nullStrPtr(fu.ConditionID), nullStrPtr(fu.SourceRefID),
		nullStrPtr(fu.CompletedEncounterID), nullStrPtr(fu.CompletedAttachmentID), fu.Title, fu.Description,
		fu.BodyRegion, nullStrPtr(fu.DueDate), string(fu.DateSource), string(fu.Status),
		fu.OccurredAt.UTC().Format(time.RFC3339Nano), fu.RecordedAt.UTC().Format(time.RFC3339Nano),
		string(fu.ConfirmationStatus), fu.Version, fu.CreatedByAccountID, nullTimePtr(fu.CompletedAt),
		now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return nil, fmt.Errorf("insert follow_up: %w", err)
	}
	return &fu, nil
}

// UpdateFollowUpInput carries fields for updating a FollowUp, including completion report linking.
type UpdateFollowUpInput struct {
	Title                 *string
	Description           *string
	BodyRegion            *string
	DueDate               *string
	DateSource            *DateSource
	Status                *FollowUpStatus
	ConfirmationStatus    *ConfirmationStatus
	CompletedEncounterID  *string
	CompletedAttachmentID *string
	ChangeReason          string
	ActorID               string
}

// UpdateFollowUp archives prior FollowUp state into revisions, validates linked IDs belong to personID, and updates.
func (s *Store) UpdateFollowUp(ctx context.Context, personID string, followUpID string, in UpdateFollowUpInput) (*FollowUp, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `
		SELECT id, person_id, encounter_id, condition_id, source_ref_id, completed_encounter_id,
		       completed_attachment_id, title, description, body_region, due_date, date_source,
		       status, occurred_at, recorded_at, confirmation_status, version, created_by_account_id,
		       completed_at, created_at, updated_at
		FROM follow_ups
		WHERE id = ? AND person_id = ?
	`, followUpID, personID)
	cur, err := scanFollowUpRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	// Ensure cross-person completed encounter/attachment IDs can NEVER be linked.
	if in.CompletedEncounterID != nil && strings.TrimSpace(*in.CompletedEncounterID) != "" {
		var found string
		if err := tx.QueryRowContext(ctx, "SELECT id FROM encounters WHERE id = ? AND person_id = ?", strings.TrimSpace(*in.CompletedEncounterID), personID).Scan(&found); err != nil {
			return nil, fmt.Errorf("%w: completed_encounter_id does not belong to person", ErrInvalidInput)
		}
	}
	if in.CompletedAttachmentID != nil && strings.TrimSpace(*in.CompletedAttachmentID) != "" {
		var found string
		if err := tx.QueryRowContext(ctx, "SELECT id FROM attachments WHERE id = ? AND person_id = ? AND deleted_at IS NULL", strings.TrimSpace(*in.CompletedAttachmentID), personID).Scan(&found); err != nil {
			return nil, fmt.Errorf("%w: completed_attachment_id does not belong to person", ErrInvalidInput)
		}
	}

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	if err := insertRevisionTx(ctx, tx, personID, "follow_up", cur.ID, cur.Version, firstNonEmpty(in.ChangeReason, "follow_up_updated"), cur, in.ActorID, nowStr); err != nil {
		return nil, err
	}

	if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
		cur.Title = strings.TrimSpace(*in.Title)
	}
	if in.Description != nil {
		cur.Description = strings.TrimSpace(*in.Description)
	}
	if in.BodyRegion != nil {
		cur.BodyRegion = strings.TrimSpace(*in.BodyRegion)
	}
	if in.DueDate != nil {
		v := strings.TrimSpace(*in.DueDate)
		if v == "" {
			cur.DueDate = nil
		} else {
			cur.DueDate = &v
		}
	}
	if in.DateSource != nil && *in.DateSource != "" {
		cur.DateSource = *in.DateSource
	}
	if in.Status != nil && *in.Status != "" {
		cur.Status = *in.Status
		if cur.Status == FollowUpCompleted && cur.CompletedAt == nil {
			cur.CompletedAt = &now
		}
	}
	if in.ConfirmationStatus != nil && *in.ConfirmationStatus != "" {
		cur.ConfirmationStatus = *in.ConfirmationStatus
	}
	if in.CompletedEncounterID != nil {
		v := strings.TrimSpace(*in.CompletedEncounterID)
		if v == "" {
			cur.CompletedEncounterID = nil
		} else {
			cur.CompletedEncounterID = &v
		}
	}
	if in.CompletedAttachmentID != nil {
		v := strings.TrimSpace(*in.CompletedAttachmentID)
		if v == "" {
			cur.CompletedAttachmentID = nil
		} else {
			cur.CompletedAttachmentID = &v
		}
	}
	cur.Version++
	cur.UpdatedAt = now

	_, err = tx.ExecContext(ctx, `
		UPDATE follow_ups
		SET title = ?, description = ?, body_region = ?, due_date = ?, date_source = ?,
		    status = ?, confirmation_status = ?, completed_encounter_id = ?, completed_attachment_id = ?,
		    completed_at = ?, version = ?, updated_at = ?
		WHERE id = ? AND person_id = ?
	`, cur.Title, cur.Description, cur.BodyRegion, nullStrPtr(cur.DueDate), string(cur.DateSource),
		string(cur.Status), string(cur.ConfirmationStatus), nullStrPtr(cur.CompletedEncounterID),
		nullStrPtr(cur.CompletedAttachmentID), nullTimePtr(cur.CompletedAt), cur.Version, nowStr, cur.ID, personID)
	if err != nil {
		return nil, fmt.Errorf("update follow_up: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &cur, nil
}

// ObservationFilter filters observations strictly within a single Person.
type ObservationFilter struct {
	MetricCode   string
	UnitRaw      string
	SourceDevice string
	BodyRegion   string
	ContextTag   string
	From         string
	To           string
}

// ListObservations lists observations strictly scoped to personID, preserving raw units and devices.
func (s *Store) ListObservations(ctx context.Context, personID string, filter ObservationFilter, page PageRequest) (PageResult[Observation], error) {
	limit := normalizeLimit(page.Limit)
	query := `
		SELECT id, person_id, encounter_id, source_ref_id, category, metric_code, metric_name,
		       body_region, value_raw, value_num, unit_raw, ref_range_raw, abnormal_flag,
		       sampled_at, sampled_tz, source_device, context_tag, dedup_key, occurred_at,
		       recorded_at, confirmation_status, notes, version, created_by_account_id,
		       created_at, updated_at
		FROM observations
		WHERE person_id = ?
	`
	args := []any{personID}
	if strings.TrimSpace(filter.MetricCode) != "" {
		query += " AND metric_code = ?"
		args = append(args, strings.TrimSpace(filter.MetricCode))
	}
	if strings.TrimSpace(filter.UnitRaw) != "" {
		query += " AND unit_raw = ?"
		args = append(args, strings.TrimSpace(filter.UnitRaw))
	}
	if strings.TrimSpace(filter.SourceDevice) != "" {
		query += " AND source_device = ?"
		args = append(args, strings.TrimSpace(filter.SourceDevice))
	}
	if strings.TrimSpace(filter.BodyRegion) != "" {
		query += " AND body_region = ?"
		args = append(args, strings.TrimSpace(filter.BodyRegion))
	}
	if strings.TrimSpace(filter.ContextTag) != "" {
		query += " AND context_tag = ?"
		args = append(args, strings.TrimSpace(filter.ContextTag))
	}
	if strings.TrimSpace(filter.From) != "" {
		query += " AND sampled_at >= ?"
		args = append(args, strings.TrimSpace(filter.From))
	}
	if strings.TrimSpace(filter.To) != "" {
		query += " AND sampled_at <= ?"
		args = append(args, endOfDayIfDateOnly(filter.To))
	}
	offset := parseOffsetCursor(page.Cursor)
	query += " ORDER BY sampled_at DESC, created_at DESC LIMIT ? OFFSET ?"
	args = append(args, limit+1, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return PageResult[Observation]{}, err
	}
	defer func() { _ = rows.Close() }()

	items := make([]Observation, 0)
	for rows.Next() {
		o, err := scanObservationRow(rows)
		if err != nil {
			return PageResult[Observation]{}, err
		}
		items = append(items, o)
	}
	if err := rows.Err(); err != nil {
		return PageResult[Observation]{}, err
	}
	nextCursor := ""
	if len(items) > limit {
		items = items[:limit]
		nextCursor = encodeOffsetCursor(offset + limit)
	}
	return PageResult[Observation]{Items: items, NextCursor: nextCursor}, nil
}

// CreateObservation inserts an Observation, deduplicating gracefully on (person_id, source_device, dedup_key)
// without ever merging distinct readings that omit dedup_key.
func (s *Store) CreateObservation(ctx context.Context, personID string, obs Observation) (*Observation, bool, error) {
	if strings.TrimSpace(obs.MetricCode) == "" || strings.TrimSpace(obs.ValueRaw) == "" {
		return nil, false, fmt.Errorf("%w: metric_code and value_raw are required", ErrInvalidInput)
	}
	now := s.nowFn().UTC()
	obs.PersonID = personID
	if obs.ID == "" {
		obs.ID = newRecID("obs")
	}
	if strings.TrimSpace(obs.MetricName) == "" {
		obs.MetricName = obs.MetricCode
	}
	if strings.TrimSpace(obs.BodyRegion) == "" {
		obs.BodyRegion = "metabolic"
	}
	if strings.TrimSpace(obs.Category) == "" {
		obs.Category = obs.BodyRegion
	}
	if obs.ValueNum == nil {
		if parsed, err := strconv.ParseFloat(strings.TrimSpace(obs.ValueRaw), 64); err == nil {
			obs.ValueNum = &parsed
		}
	}
	if strings.TrimSpace(obs.AbnormalFlag) == "" {
		obs.AbnormalFlag = "unknown"
	}
	if obs.SampledAt.IsZero() {
		obs.SampledAt = now
	}
	if strings.TrimSpace(obs.SampledTZ) == "" {
		obs.SampledTZ = "+08:00"
	}
	if strings.TrimSpace(obs.SourceDevice) == "" {
		obs.SourceDevice = "manual"
	}
	if obs.ContextTag == "" {
		obs.ContextTag = ContextUnknown
	}
	if obs.OccurredAt.IsZero() {
		obs.OccurredAt = obs.SampledAt
	}
	if obs.RecordedAt.IsZero() {
		obs.RecordedAt = now
	}
	if obs.ConfirmationStatus == "" {
		obs.ConfirmationStatus = ConfirmationConfirmed
	}
	obs.Version = 1
	obs.CreatedAt = now
	obs.UpdatedAt = now

	// Check (person_id, source_device, dedup_key) before insert to return existing row gracefully.
	if obs.DedupKey != nil && strings.TrimSpace(*obs.DedupKey) != "" {
		trimmedKey := strings.TrimSpace(*obs.DedupKey)
		obs.DedupKey = &trimmedKey
		row := s.db.QueryRowContext(ctx, `
			SELECT id, person_id, encounter_id, source_ref_id, category, metric_code, metric_name,
			       body_region, value_raw, value_num, unit_raw, ref_range_raw, abnormal_flag,
			       sampled_at, sampled_tz, source_device, context_tag, dedup_key, occurred_at,
			       recorded_at, confirmation_status, notes, version, created_by_account_id,
			       created_at, updated_at
			FROM observations
			WHERE person_id = ? AND source_device = ? AND dedup_key = ?
		`, personID, obs.SourceDevice, trimmedKey)
		existing, err := scanObservationRow(row)
		if err == nil {
			return &existing, true, nil
		}
	}

	var valueNumArg any
	if obs.ValueNum != nil {
		valueNumArg = *obs.ValueNum
	}

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO observations (
			id, person_id, encounter_id, source_ref_id, category, metric_code, metric_name,
			body_region, value_raw, value_num, unit_raw, ref_range_raw, abnormal_flag,
			sampled_at, sampled_tz, source_device, context_tag, dedup_key, occurred_at,
			recorded_at, confirmation_status, notes, version, created_by_account_id,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, obs.ID, obs.PersonID, nullStrPtr(obs.EncounterID), nullStrPtr(obs.SourceRefID), obs.Category,
		obs.MetricCode, obs.MetricName, obs.BodyRegion, obs.ValueRaw, valueNumArg, obs.UnitRaw,
		obs.RefRangeRaw, obs.AbnormalFlag, obs.SampledAt.UTC().Format(time.RFC3339Nano), obs.SampledTZ,
		obs.SourceDevice, string(obs.ContextTag), nullStrPtr(obs.DedupKey),
		obs.OccurredAt.UTC().Format(time.RFC3339Nano), obs.RecordedAt.UTC().Format(time.RFC3339Nano),
		string(obs.ConfirmationStatus), obs.Notes, obs.Version, obs.CreatedByAccountID,
		now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return nil, false, fmt.Errorf("insert observation: %w", err)
	}
	return &obs, false, nil
}

// ListMedicationPlans queries medication plans (active & historical) strictly for personID.
func (s *Store) ListMedicationPlans(ctx context.Context, personID string, statusFilter string, page PageRequest) (PageResult[MedicationPlan], error) {
	limit := normalizeLimit(page.Limit)
	query := `
		SELECT id, person_id, encounter_id, condition_id, source_ref_id, medication_name,
		       dose_amount, dose_unit, route, frequency_type, schedule_json, instructions,
		       prescriber_name, is_prescription, status, start_date, end_date, stopped_at,
		       stop_reason, occurred_at, recorded_at, confirmation_status, version,
		       created_by_account_id, created_at, updated_at
		FROM medication_plans
		WHERE person_id = ?
	`
	args := []any{personID}
	if strings.TrimSpace(statusFilter) != "" {
		query += " AND status = ?"
		args = append(args, strings.TrimSpace(statusFilter))
	}
	offset := parseOffsetCursor(page.Cursor)
	query += " ORDER BY CASE status WHEN 'active' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, start_date DESC, created_at DESC LIMIT ? OFFSET ?"
	args = append(args, limit+1, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return PageResult[MedicationPlan]{}, err
	}
	defer func() { _ = rows.Close() }()

	items := make([]MedicationPlan, 0)
	for rows.Next() {
		m, err := scanMedicationPlanRow(rows)
		if err != nil {
			return PageResult[MedicationPlan]{}, err
		}
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return PageResult[MedicationPlan]{}, err
	}
	nextCursor := ""
	if len(items) > limit {
		items = items[:limit]
		nextCursor = encodeOffsetCursor(offset + limit)
	}
	return PageResult[MedicationPlan]{Items: items, NextCursor: nextCursor}, nil
}

// CreateMedicationPlan inserts a new MedicationPlan strictly scoped to personID.
func (s *Store) CreateMedicationPlan(ctx context.Context, personID string, plan MedicationPlan) (*MedicationPlan, error) {
	if strings.TrimSpace(plan.MedicationName) == "" || strings.TrimSpace(plan.DoseAmount) == "" || strings.TrimSpace(plan.DoseUnit) == "" {
		return nil, fmt.Errorf("%w: medication_name, dose_amount, and dose_unit are required", ErrInvalidInput)
	}
	now := s.nowFn().UTC()
	plan.PersonID = personID
	if plan.ID == "" {
		plan.ID = newRecID("med")
	}
	if strings.TrimSpace(plan.Route) == "" {
		plan.Route = "oral"
	}
	if strings.TrimSpace(plan.FrequencyType) == "" {
		plan.FrequencyType = "daily"
	}
	if strings.TrimSpace(plan.Status) == "" {
		plan.Status = "active"
	}
	if strings.TrimSpace(plan.StartDate) == "" {
		plan.StartDate = now.Format("2006-01-02")
	}
	if plan.Schedule != nil {
		if b, err := json.Marshal(plan.Schedule); err == nil {
			plan.ScheduleJSON = string(b)
		}
	}
	if strings.TrimSpace(plan.ScheduleJSON) == "" {
		plan.ScheduleJSON = "{}"
	}
	if plan.OccurredAt.IsZero() {
		if t, err := parseTime(plan.StartDate); err == nil {
			plan.OccurredAt = t
		} else {
			plan.OccurredAt = now
		}
	}
	if plan.RecordedAt.IsZero() {
		plan.RecordedAt = now
	}
	if plan.ConfirmationStatus == "" {
		plan.ConfirmationStatus = ConfirmationConfirmed
	}
	plan.Version = 1
	plan.CreatedAt = now
	plan.UpdatedAt = now

	isRxInt := 0
	if plan.IsPrescription {
		isRxInt = 1
	}

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO medication_plans (
			id, person_id, encounter_id, condition_id, source_ref_id, medication_name,
			dose_amount, dose_unit, route, frequency_type, schedule_json, instructions,
			prescriber_name, is_prescription, status, start_date, end_date, stopped_at,
			stop_reason, occurred_at, recorded_at, confirmation_status, version,
			created_by_account_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, plan.ID, plan.PersonID, nullStrPtr(plan.EncounterID), nullStrPtr(plan.ConditionID), nullStrPtr(plan.SourceRefID),
		plan.MedicationName, plan.DoseAmount, plan.DoseUnit, plan.Route, plan.FrequencyType, plan.ScheduleJSON,
		plan.Instructions, plan.PrescriberName, isRxInt, plan.Status, plan.StartDate, nullStrPtr(plan.EndDate),
		nullTimePtr(plan.StoppedAt), plan.StopReason, plan.OccurredAt.UTC().Format(time.RFC3339Nano),
		plan.RecordedAt.UTC().Format(time.RFC3339Nano), string(plan.ConfirmationStatus), plan.Version,
		plan.CreatedByAccountID, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return nil, fmt.Errorf("insert medication_plan: %w", err)
	}
	return &plan, nil
}

// UpdateMedicationPlanInput updates or stops a MedicationPlan while preserving full history & dose events.
type UpdateMedicationPlanInput struct {
	Status       *string
	DoseAmount   *string
	DoseUnit     *string
	Schedule     map[string]any
	Instructions *string
	EndDate      *string
	StoppedAt    *time.Time
	StopReason   *string
	ChangeReason string
	ActorID      string
}

// UpdateMedicationPlan archives prior version into revisions, increments version, and updates (stopping NEVER deletes).
func (s *Store) UpdateMedicationPlan(ctx context.Context, personID string, planID string, in UpdateMedicationPlanInput) (*MedicationPlan, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `
		SELECT id, person_id, encounter_id, condition_id, source_ref_id, medication_name,
		       dose_amount, dose_unit, route, frequency_type, schedule_json, instructions,
		       prescriber_name, is_prescription, status, start_date, end_date, stopped_at,
		       stop_reason, occurred_at, recorded_at, confirmation_status, version,
		       created_by_account_id, created_at, updated_at
		FROM medication_plans
		WHERE id = ? AND person_id = ?
	`, planID, personID)
	cur, err := scanMedicationPlanRow(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	now := s.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	if err := insertRevisionTx(ctx, tx, personID, "medication_plan", cur.ID, cur.Version, firstNonEmpty(in.ChangeReason, "medication_plan_updated"), cur, in.ActorID, nowStr); err != nil {
		return nil, err
	}

	if in.DoseAmount != nil && strings.TrimSpace(*in.DoseAmount) != "" {
		cur.DoseAmount = strings.TrimSpace(*in.DoseAmount)
	}
	if in.DoseUnit != nil && strings.TrimSpace(*in.DoseUnit) != "" {
		cur.DoseUnit = strings.TrimSpace(*in.DoseUnit)
	}
	if in.Schedule != nil {
		cur.Schedule = in.Schedule
		if b, err := json.Marshal(in.Schedule); err == nil {
			cur.ScheduleJSON = string(b)
		}
	}
	if in.Instructions != nil {
		cur.Instructions = strings.TrimSpace(*in.Instructions)
	}
	if in.EndDate != nil {
		v := strings.TrimSpace(*in.EndDate)
		if v == "" {
			cur.EndDate = nil
		} else {
			cur.EndDate = &v
		}
	}
	if in.StopReason != nil {
		cur.StopReason = strings.TrimSpace(*in.StopReason)
	}
	if in.StoppedAt != nil {
		t := in.StoppedAt.UTC()
		cur.StoppedAt = &t
	}
	if in.Status != nil && strings.TrimSpace(*in.Status) != "" {
		st := strings.TrimSpace(*in.Status)
		switch st {
		case "active", "paused", "stopped", "completed":
		default:
			return nil, fmt.Errorf("%w: invalid medication plan status", ErrInvalidInput)
		}
		cur.Status = st
		if st == "stopped" && cur.StoppedAt == nil {
			cur.StoppedAt = &now
		}
	}
	cur.Version++
	cur.UpdatedAt = now

	_, err = tx.ExecContext(ctx, `
		UPDATE medication_plans
		SET dose_amount = ?, dose_unit = ?, schedule_json = ?, instructions = ?,
		    status = ?, end_date = ?, stopped_at = ?, stop_reason = ?, version = ?, updated_at = ?
		WHERE id = ? AND person_id = ?
	`, cur.DoseAmount, cur.DoseUnit, cur.ScheduleJSON, cur.Instructions,
		cur.Status, nullStrPtr(cur.EndDate), nullTimePtr(cur.StoppedAt), cur.StopReason,
		cur.Version, nowStr, cur.ID, personID)
	if err != nil {
		return nil, fmt.Errorf("update medication_plan: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &cur, nil
}

// ListDoseEvents queries actual dose adherence records strictly for personID.
func (s *Store) ListDoseEvents(ctx context.Context, personID string, planID string, from string, to string, page PageRequest) (PageResult[DoseEvent], error) {
	limit := normalizeLimit(page.Limit)
	query := `
		SELECT id, person_id, medication_plan_id, scheduled_time, actual_time, actual_dose,
		       actual_dose_unit, status, snoozed_until, notes, occurred_at, recorded_at,
		       confirmation_status, version, recorded_by_account_id, created_at, updated_at
		FROM dose_events
		WHERE person_id = ?
	`
	args := []any{personID}
	if strings.TrimSpace(planID) != "" {
		query += " AND medication_plan_id = ?"
		args = append(args, strings.TrimSpace(planID))
	}
	if strings.TrimSpace(from) != "" {
		query += " AND occurred_at >= ?"
		args = append(args, strings.TrimSpace(from))
	}
	if strings.TrimSpace(to) != "" {
		query += " AND occurred_at <= ?"
		args = append(args, endOfDayIfDateOnly(to))
	}
	offset := parseOffsetCursor(page.Cursor)
	query += " ORDER BY occurred_at DESC, created_at DESC LIMIT ? OFFSET ?"
	args = append(args, limit+1, offset)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return PageResult[DoseEvent]{}, err
	}
	defer func() { _ = rows.Close() }()

	items := make([]DoseEvent, 0)
	for rows.Next() {
		d, err := scanDoseEventRow(rows)
		if err != nil {
			return PageResult[DoseEvent]{}, err
		}
		items = append(items, d)
	}
	if err := rows.Err(); err != nil {
		return PageResult[DoseEvent]{}, err
	}
	nextCursor := ""
	if len(items) > limit {
		items = items[:limit]
		nextCursor = encodeOffsetCursor(offset + limit)
	}
	return PageResult[DoseEvent]{Items: items, NextCursor: nextCursor}, nil
}

// CreateDoseEvent records an actual dose check-in (taken|skipped|snoozed|backfilled|unknown).
// Unlogged remains unknown (never auto-missed); skipped NEVER generates catch-up dose advice.
func (s *Store) CreateDoseEvent(ctx context.Context, personID string, ev DoseEvent) (*DoseEvent, error) {
	if strings.TrimSpace(ev.MedicationPlanID) == "" {
		return nil, fmt.Errorf("%w: medication_plan_id is required", ErrInvalidInput)
	}
	switch ev.Status {
	case DoseStatusTaken, DoseStatusSkipped, DoseStatusSnoozed, DoseStatusBackfilled, DoseStatusUnknown:
	default:
		return nil, fmt.Errorf("%w: invalid dose status", ErrInvalidInput)
	}

	// Ensure medication_plan belongs to personID (strict cross-person isolation).
	var planDose, planUnit string
	if err := s.db.QueryRowContext(ctx, `
		SELECT dose_amount, dose_unit FROM medication_plans WHERE id = ? AND person_id = ?
	`, ev.MedicationPlanID, personID).Scan(&planDose, &planUnit); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	now := s.nowFn().UTC()
	ev.PersonID = personID
	if ev.ID == "" {
		ev.ID = newRecID("dose")
	}
	if ev.Status == DoseStatusTaken || ev.Status == DoseStatusBackfilled {
		if ev.ActualTime == nil {
			t := now
			ev.ActualTime = &t
		}
		if strings.TrimSpace(ev.ActualDose) == "" {
			ev.ActualDose = planDose
		}
		if strings.TrimSpace(ev.ActualDoseUnit) == "" {
			ev.ActualDoseUnit = planUnit
		}
	}
	if ev.OccurredAt.IsZero() {
		if ev.ActualTime != nil {
			ev.OccurredAt = ev.ActualTime.UTC()
		} else if ev.ScheduledTime != nil {
			ev.OccurredAt = ev.ScheduledTime.UTC()
		} else {
			ev.OccurredAt = now
		}
	}
	if ev.RecordedAt.IsZero() {
		ev.RecordedAt = now
	}
	if ev.ConfirmationStatus == "" {
		ev.ConfirmationStatus = ConfirmationConfirmed
	}
	ev.Version = 1
	ev.CreatedAt = now
	ev.UpdatedAt = now

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO dose_events (
			id, person_id, medication_plan_id, scheduled_time, actual_time, actual_dose,
			actual_dose_unit, status, snoozed_until, notes, occurred_at, recorded_at,
			confirmation_status, version, recorded_by_account_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, ev.ID, ev.PersonID, ev.MedicationPlanID, nullTimePtr(ev.ScheduledTime), nullTimePtr(ev.ActualTime),
		ev.ActualDose, ev.ActualDoseUnit, string(ev.Status), nullTimePtr(ev.SnoozedUntil), ev.Notes,
		ev.OccurredAt.UTC().Format(time.RFC3339Nano), ev.RecordedAt.UTC().Format(time.RFC3339Nano),
		string(ev.ConfirmationStatus), ev.Version, ev.RecordedByAccountID,
		now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return nil, fmt.Errorf("insert dose_event: %w", err)
	}
	return &ev, nil
}

func insertRevisionTx(ctx context.Context, tx *sql.Tx, personID string, entityType string, entityID string, version int, reason string, snapshot any, actorID string, nowStr string) error {
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO revisions (id, person_id, entity_type, entity_id, version, change_reason, snapshot_json, changed_by_account_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, newRecID("rev"), personID, entityType, entityID, version, reason, string(raw), actorID, nowStr)
	return err
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanGrantItemRow(s rowScanner) (GrantItem, error) {
	var (
		g          GrantItem
		scopesJSON string
		validFrom  sql.NullString
		expiresAt  sql.NullString
		revokedAt  sql.NullString
		createdAt  string
		updatedAt  string
	)
	if err := s.Scan(&g.ID, &g.PersonID, &g.GranteeAccountID, &g.GranteeUsername, &g.GranteeDisplayName,
		&g.GrantedByAccountID, &g.Role, &scopesJSON, &validFrom, &expiresAt, &revokedAt,
		&g.Notes, &createdAt, &updatedAt); err != nil {
		return GrantItem{}, err
	}
	g.Scopes = []string{}
	if strings.TrimSpace(scopesJSON) != "" {
		_ = json.Unmarshal([]byte(scopesJSON), &g.Scopes)
	}
	g.ValidFrom = parseNullTime(validFrom)
	g.ExpiresAt = parseNullTime(expiresAt)
	g.RevokedAt = parseNullTime(revokedAt)
	g.CreatedAt, _ = parseTime(createdAt)
	g.UpdatedAt, _ = parseTime(updatedAt)
	return g, nil
}

func scanEncounterRow(s rowScanner) (Encounter, error) {
	var (
		e           Encounter
		occurredAt  string
		sampledAt   sql.NullString
		recordedAt  string
		confStatus  string
		confirmedBy sql.NullString
		confirmedAt sql.NullString
		createdAt   string
		updatedAt   string
		sourceRefID sql.NullString
	)
	if err := s.Scan(&e.ID, &e.PersonID, &e.EncounterType, &e.Title, &e.FacilityName, &e.DepartmentName, &e.ClinicianName,
		&e.ChiefComplaint, &e.Summary, &e.BodyRegion, &occurredAt, &sampledAt, &recordedAt,
		&e.SourceOrigin, &confStatus, &e.Version, &e.CreatedByAccountID,
		&confirmedBy, &confirmedAt, &createdAt, &updatedAt, &sourceRefID); err != nil {
		return Encounter{}, err
	}
	e.OccurredAt, _ = parseTime(occurredAt)
	e.SampledAt = parseNullTime(sampledAt)
	e.RecordedAt, _ = parseTime(recordedAt)
	e.ConfirmationStatus = ConfirmationStatus(confStatus)
	e.ConfirmedByAccount = nullStrToPtr(confirmedBy)
	e.ConfirmedAt = parseNullTime(confirmedAt)
	e.CreatedAt, _ = parseTime(createdAt)
	e.UpdatedAt, _ = parseTime(updatedAt)
	e.SourceRefID = nullStrToPtr(sourceRefID)
	return e, nil
}

func scanFollowUpRow(s rowScanner) (FollowUp, error) {
	var (
		f           FollowUp
		encID       sql.NullString
		condID      sql.NullString
		srID        sql.NullString
		compEncID   sql.NullString
		compAttID   sql.NullString
		dueDate     sql.NullString
		dateSrc     string
		status      string
		occurredAt  string
		recordedAt  string
		confStatus  string
		completedAt sql.NullString
		createdAt   string
		updatedAt   string
	)
	if err := s.Scan(&f.ID, &f.PersonID, &encID, &condID, &srID, &compEncID, &compAttID,
		&f.Title, &f.Description, &f.BodyRegion, &dueDate, &dateSrc, &status,
		&occurredAt, &recordedAt, &confStatus, &f.Version, &f.CreatedByAccountID,
		&completedAt, &createdAt, &updatedAt); err != nil {
		return FollowUp{}, err
	}
	f.EncounterID = nullStrToPtr(encID)
	f.ConditionID = nullStrToPtr(condID)
	f.SourceRefID = nullStrToPtr(srID)
	f.CompletedEncounterID = nullStrToPtr(compEncID)
	f.CompletedAttachmentID = nullStrToPtr(compAttID)
	f.DueDate = nullStrToPtr(dueDate)
	f.DateSource = DateSource(dateSrc)
	f.Status = FollowUpStatus(status)
	f.OccurredAt, _ = parseTime(occurredAt)
	f.RecordedAt, _ = parseTime(recordedAt)
	f.ConfirmationStatus = ConfirmationStatus(confStatus)
	f.CompletedAt = parseNullTime(completedAt)
	f.CreatedAt, _ = parseTime(createdAt)
	f.UpdatedAt, _ = parseTime(updatedAt)
	return f, nil
}

func scanObservationRow(s rowScanner) (Observation, error) {
	var (
		o          Observation
		encID      sql.NullString
		srID       sql.NullString
		valNum     sql.NullFloat64
		sampledAt  string
		contextTag string
		dedupKey   sql.NullString
		occurredAt string
		recordedAt string
		confStatus string
		createdAt  string
		updatedAt  string
	)
	if err := s.Scan(&o.ID, &o.PersonID, &encID, &srID, &o.Category, &o.MetricCode, &o.MetricName,
		&o.BodyRegion, &o.ValueRaw, &valNum, &o.UnitRaw, &o.RefRangeRaw, &o.AbnormalFlag,
		&sampledAt, &o.SampledTZ, &o.SourceDevice, &contextTag, &dedupKey, &occurredAt,
		&recordedAt, &confStatus, &o.Notes, &o.Version, &o.CreatedByAccountID,
		&createdAt, &updatedAt); err != nil {
		return Observation{}, err
	}
	o.EncounterID = nullStrToPtr(encID)
	o.SourceRefID = nullStrToPtr(srID)
	if valNum.Valid {
		v := valNum.Float64
		o.ValueNum = &v
	}
	o.SampledAt, _ = parseTime(sampledAt)
	o.ContextTag = ContextTag(contextTag)
	o.DedupKey = nullStrToPtr(dedupKey)
	o.OccurredAt, _ = parseTime(occurredAt)
	o.RecordedAt, _ = parseTime(recordedAt)
	o.ConfirmationStatus = ConfirmationStatus(confStatus)
	o.CreatedAt, _ = parseTime(createdAt)
	o.UpdatedAt, _ = parseTime(updatedAt)
	return o, nil
}

func scanMedicationPlanRow(s rowScanner) (MedicationPlan, error) {
	var (
		m          MedicationPlan
		encID      sql.NullString
		condID     sql.NullString
		srID       sql.NullString
		isRxInt    int
		endDate    sql.NullString
		stoppedAt  sql.NullString
		occurredAt string
		recordedAt string
		confStatus string
		createdAt  string
		updatedAt  string
	)
	if err := s.Scan(&m.ID, &m.PersonID, &encID, &condID, &srID, &m.MedicationName,
		&m.DoseAmount, &m.DoseUnit, &m.Route, &m.FrequencyType, &m.ScheduleJSON, &m.Instructions,
		&m.PrescriberName, &isRxInt, &m.Status, &m.StartDate, &endDate, &stoppedAt,
		&m.StopReason, &occurredAt, &recordedAt, &confStatus, &m.Version,
		&m.CreatedByAccountID, &createdAt, &updatedAt); err != nil {
		return MedicationPlan{}, err
	}
	m.EncounterID = nullStrToPtr(encID)
	m.ConditionID = nullStrToPtr(condID)
	m.SourceRefID = nullStrToPtr(srID)
	m.IsPrescription = isRxInt == 1
	m.EndDate = nullStrToPtr(endDate)
	m.StoppedAt = parseNullTime(stoppedAt)
	m.OccurredAt, _ = parseTime(occurredAt)
	m.RecordedAt, _ = parseTime(recordedAt)
	m.ConfirmationStatus = ConfirmationStatus(confStatus)
	m.CreatedAt, _ = parseTime(createdAt)
	m.UpdatedAt, _ = parseTime(updatedAt)
	if strings.TrimSpace(m.ScheduleJSON) != "" {
		var sched map[string]any
		if json.Unmarshal([]byte(m.ScheduleJSON), &sched) == nil {
			m.Schedule = sched
		}
	}
	return m, nil
}

func scanDoseEventRow(s rowScanner) (DoseEvent, error) {
	var (
		d          DoseEvent
		schedTime  sql.NullString
		actualTime sql.NullString
		status     string
		snoozed    sql.NullString
		occurredAt string
		recordedAt string
		confStatus string
		createdAt  string
		updatedAt  string
	)
	if err := s.Scan(&d.ID, &d.PersonID, &d.MedicationPlanID, &schedTime, &actualTime, &d.ActualDose,
		&d.ActualDoseUnit, &status, &snoozed, &d.Notes, &occurredAt, &recordedAt,
		&confStatus, &d.Version, &d.RecordedByAccountID, &createdAt, &updatedAt); err != nil {
		return DoseEvent{}, err
	}
	d.ScheduledTime = parseNullTime(schedTime)
	d.ActualTime = parseNullTime(actualTime)
	d.Status = DoseStatus(status)
	d.SnoozedUntil = parseNullTime(snoozed)
	d.OccurredAt, _ = parseTime(occurredAt)
	d.RecordedAt, _ = parseTime(recordedAt)
	d.ConfirmationStatus = ConfirmationStatus(confStatus)
	d.CreatedAt, _ = parseTime(createdAt)
	d.UpdatedAt, _ = parseTime(updatedAt)
	return d, nil
}

func parseTime(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid timestamp")
}

func parseNullTime(ns sql.NullString) *time.Time {
	if !ns.Valid || strings.TrimSpace(ns.String) == "" {
		return nil
	}
	if t, err := parseTime(ns.String); err == nil {
		return &t
	}
	return nil
}

func nullStrToPtr(ns sql.NullString) *string {
	if !ns.Valid || strings.TrimSpace(ns.String) == "" {
		return nil
	}
	v := ns.String
	return &v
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

func normalizeLimit(limit int) int {
	if limit <= 0 {
		return 50
	}
	if limit > 100 {
		return 100
	}
	return limit
}

func parseOffsetCursor(cursor string) int {
	if strings.TrimSpace(cursor) == "" {
		return 0
	}
	n, err := strconv.Atoi(strings.TrimPrefix(strings.TrimSpace(cursor), "off_"))
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func encodeOffsetCursor(offset int) string {
	return fmt.Sprintf("off_%d", offset)
}

func endOfDayIfDateOnly(v string) string {
	s := strings.TrimSpace(v)
	if len(s) == 10 {
		return s + "T23:59:59.999999999Z"
	}
	return s
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func newRecID(prefix string) string {
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	return prefix + "_" + hex.EncodeToString(buf)
}
