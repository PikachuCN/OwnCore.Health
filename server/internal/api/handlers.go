package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/imports"
	"owncore.health/server/internal/records"
)

type ctxKey string

const (
	ctxKeyPrincipal ctxKey = "principal"
	ctxKeyToken     ctxKey = "bearer_token"
	ctxKeyGrant     ctxKey = "grant"
	ctxKeyPersonID  ctxKey = "person_id"
)

func principalFromContext(ctx context.Context) *auth.Principal {
	if p, ok := ctx.Value(ctxKeyPrincipal).(*auth.Principal); ok {
		return p
	}
	return nil
}

func bearerTokenFromContext(ctx context.Context) string {
	if t, ok := ctx.Value(ctxKeyToken).(string); ok {
		return t
	}
	return ""
}

func grantFromContext(ctx context.Context) *auth.Grant {
	if g, ok := ctx.Value(ctxKeyGrant).(*auth.Grant); ok {
		return g
	}
	return nil
}

func personIDFromContext(ctx context.Context) string {
	if pid, ok := ctx.Value(ctxKeyPersonID).(string); ok {
		return pid
	}
	return ""
}

func (s *server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if s.pinger == nil {
		writeJSON(w, http.StatusServiceUnavailable, HealthResponse{
			Status: "degraded",
			DB:     "unconfigured",
		})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()

	if err := s.pinger.PingContext(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, HealthResponse{
			Status: "degraded",
			DB:     "error",
		})
		return
	}
	writeJSON(w, http.StatusOK, HealthResponse{
		Status: "ok",
		DB:     "ok",
	})
}

func (s *server) handleMeta(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, MetaResponse{
		Service:              ServiceName,
		Version:              Version,
		AuthMode:             s.authProvider.Mode(),
		ComputeEnabled:       s.compute.Enabled(),
		ComputeProvider:      s.compute.Name(),
		SyntheticSeedEnabled: s.syntheticSeedEnabled,
		Capabilities: map[string]string{
			"healthz":                    "m1-implemented",
			"meta":                       "m1-implemented",
			"sqlite_baseline_schema":     "m1-implemented",
			"local_auth":                 "m1-implemented",
			"persons_and_grants":         "m1-implemented",
			"encounters_and_imports":     "m1-implemented",
			"private_attachments":        "m1-implemented",
			"follow_ups":                 "m1-implemented",
			"observations":               "m1-implemented",
			"medication_and_dose_events": "m1-implemented",
			"person_overview_and_trends": "m1-implemented",
			"person_export_and_backup":   "m1-implemented",
			"mobile_h5_pwa":              "m1-implemented",
			"care_goals":                 "m2-planned",
			"clinical_summary":           "m2-planned",
			"owncore_auth":               "external-unready",
			"owncore_compute":            "external-unready",
			"android_native_push":        "external-unready",
		},
	})
}

func (s *server) handleOwnCoreAuthUnready(w http.ResponseWriter, r *http.Request) {
	writeError(w, r, http.StatusServiceUnavailable, "owncore_auth_unready", "OwnCore external identity provider is not ready yet; use local authentication.")
}

func (s *server) handleOwnCoreComputeUnready(w http.ResponseWriter, r *http.Request) {
	writeError(w, r, http.StatusServiceUnavailable, "owncore_compute_unready", "Controlled compute is disabled and OwnCore compute provider is not ready yet.")
}

func (s *server) handlePlannedM2(w http.ResponseWriter, r *http.Request) {
	writeError(w, r, http.StatusNotImplemented, "not_implemented_in_m1", "This endpoint is planned for M2.")
}

func (s *server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := extractBearerToken(r.Header.Get("Authorization"))
		if token == "" {
			writeError(w, r, http.StatusUnauthorized, "unauthenticated", "Missing or invalid Bearer token.")
			return
		}
		principal, err := s.authProvider.AuthenticateToken(r.Context(), token)
		if err != nil {
			writeError(w, r, http.StatusUnauthorized, "unauthenticated", "Session is invalid, expired, or revoked.")
			return
		}
		ctx := context.WithValue(r.Context(), ctxKeyPrincipal, principal)
		ctx = context.WithValue(ctx, ctxKeyToken, token)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *server) requirePersonScope(requiredScope string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		principal := principalFromContext(r.Context())
		personID := strings.TrimSpace(chi.URLParam(r, "personId"))
		if personID == "" {
			writeError(w, r, http.StatusBadRequest, "invalid_person_id", "Missing personId path parameter.")
			return
		}
		grant, err := s.authProvider.AuthorizePerson(r.Context(), principal, personID, requiredScope)
		if err != nil {
			writeAuthError(w, r, err)
			return
		}
		ctx := context.WithValue(r.Context(), ctxKeyGrant, grant)
		ctx = context.WithValue(ctx, ctxKeyPersonID, personID)
		next(w, r.WithContext(ctx))
	}
}

func (s *server) requireImportCreateScope(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		principal := principalFromContext(r.Context())
		personID := strings.TrimSpace(chi.URLParam(r, "personId"))
		if personID == "" {
			writeError(w, r, http.StatusBadRequest, "invalid_person_id", "Missing personId path parameter.")
			return
		}
		grant, err := s.authProvider.AuthorizePerson(r.Context(), principal, personID, auth.ScopeRecordsWrite)
		if err != nil {
			// Also permit explicit agent candidate:write if granted.
			if errors.Is(err, auth.ErrForbidden) {
				if g2, err2 := s.authProvider.AuthorizePerson(r.Context(), principal, personID, auth.ScopeCandidateWrite); err2 == nil && g2.Role == auth.RoleAgent {
					ctx := context.WithValue(r.Context(), ctxKeyGrant, g2)
					ctx = context.WithValue(ctx, ctxKeyPersonID, personID)
					next(w, r.WithContext(ctx))
					return
				}
			}
			writeAuthError(w, r, err)
			return
		}
		ctx := context.WithValue(r.Context(), ctxKeyGrant, grant)
		ctx = context.WithValue(ctx, ctxKeyPersonID, personID)
		next(w, r.WithContext(ctx))
	}
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if s.localAuth == nil {
		writeError(w, r, http.StatusServiceUnavailable, "auth_unconfigured", "Local auth provider is not configured.")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid login request payload.")
		return
	}
	res, err := s.localAuth.Login(r.Context(), req.Username, req.Password, middleware.GetReqID(r.Context()))
	if err != nil {
		writeError(w, r, http.StatusUnauthorized, "invalid_credentials", "Invalid username or password.")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if s.localAuth == nil {
		writeError(w, r, http.StatusServiceUnavailable, "auth_unconfigured", "Local auth provider is not configured.")
		return
	}
	token := bearerTokenFromContext(r.Context())
	if err := s.localAuth.Logout(r.Context(), token, middleware.GetReqID(r.Context())); err != nil {
		writeError(w, r, http.StatusUnauthorized, "unauthenticated", "Session not found or already revoked.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleMe(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	count := 0
	if s.localAuth != nil {
		if ids, err := s.localAuth.ListAccessiblePersonIDs(r.Context(), principal.AccountID); err == nil {
			count = len(ids)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"account":                 principal,
		"accessible_person_count": count,
		"active_grants_count":     count,
	})
}

func (s *server) handleListPersons(w http.ResponseWriter, r *http.Request) {
	if s.records == nil {
		writeError(w, r, http.StatusServiceUnavailable, "store_unconfigured", "Records store is not configured.")
		return
	}
	principal := principalFromContext(r.Context())
	items, err := s.records.ListPersonsForAccount(r.Context(), principal.AccountID)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "list_persons_failed", "Failed to list accessible persons.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *server) handleCreatePerson(w http.ResponseWriter, r *http.Request) {
	if s.records == nil {
		writeError(w, r, http.StatusServiceUnavailable, "store_unconfigured", "Records store is not configured.")
		return
	}
	principal := principalFromContext(r.Context())
	var req struct {
		DisplayName   string  `json:"display_name"`
		RelationLabel string  `json:"relation_label"`
		BirthDate     *string `json:"birth_date"`
		BiologicalSex string  `json:"biological_sex"`
		IsMinor       bool    `json:"is_minor"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create person payload.")
		return
	}
	created, err := s.records.CreatePerson(r.Context(), records.CreatePersonInput{
		DisplayName:   req.DisplayName,
		RelationLabel: req.RelationLabel,
		BirthDate:     req.BirthDate,
		BiologicalSex: req.BiologicalSex,
		IsMinor:       req.IsMinor,
		ActorID:       principal.AccountID,
		RequestID:     middleware.GetReqID(r.Context()),
	})
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *server) handleGetPerson(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	person, err := s.records.GetPersonWithGrant(r.Context(), principal.AccountID, personID)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, person)
}

func (s *server) handleGetOverview(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	person, err := s.records.GetPersonWithGrant(r.Context(), principal.AccountID, personID)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	overview, err := s.records.GetOverview(r.Context(), personID, *person)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, overview)
}

func (s *server) handleListGrants(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	items, err := s.records.ListGrantsByPerson(r.Context(), personID)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *server) handleCreateGrant(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	grant := grantFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var req struct {
		GranteeAccountID string   `json:"grantee_account_id"`
		GranteeUsername  string   `json:"grantee_username"`
		Role             string   `json:"role"`
		Scopes           []string `json:"scopes"`
		ValidFrom        *string  `json:"valid_from"`
		ExpiresAt        *string  `json:"expires_at"`
		Notes            string   `json:"notes"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create grant payload.")
		return
	}
	validFrom, err := parseOptionalTimePtr(req.ValidFrom)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_valid_from", "Invalid valid_from timestamp.")
		return
	}
	expiresAt, err := parseOptionalTimePtr(req.ExpiresAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_expires_at", "Invalid expires_at timestamp.")
		return
	}

	item, err := s.records.CreateGrant(r.Context(), records.CreateGrantInput{
		PersonID:         personID,
		GranteeAccountID: req.GranteeAccountID,
		GranteeUsername:  req.GranteeUsername,
		GrantedByID:      principal.AccountID,
		ActorRole:        string(grant.Role),
		Role:             auth.Role(strings.TrimSpace(req.Role)),
		Scopes:           req.Scopes,
		ValidFrom:        validFrom,
		ExpiresAt:        expiresAt,
		Notes:            req.Notes,
		RequestID:        middleware.GetReqID(r.Context()),
	})
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (s *server) handleRevokeGrant(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	grant := grantFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	grantID := strings.TrimSpace(chi.URLParam(r, "grantId"))

	item, err := s.records.RevokeGrant(r.Context(), personID, grantID, principal.AccountID, string(grant.Role), middleware.GetReqID(r.Context()))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (s *server) handleListEncounters(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	q := r.URL.Query()
	res, err := s.records.ListEncounters(r.Context(), personID, records.EncounterFilter{
		From:       q.Get("from"),
		To:         q.Get("to"),
		BodyRegion: q.Get("body_region"),
	}, parsePageReq(r))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleCreateEncounter(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var req struct {
		EncounterType      string  `json:"encounter_type"`
		Title              string  `json:"title"`
		FacilityName       string  `json:"facility_name"`
		DepartmentName     string  `json:"department_name"`
		ClinicianName      string  `json:"clinician_name"`
		ChiefComplaint     string  `json:"chief_complaint"`
		Summary            string  `json:"summary"`
		BodyRegion         string  `json:"body_region"`
		OccurredAt         *string `json:"occurred_at"`
		SampledAt          *string `json:"sampled_at"`
		SourceOrigin       string  `json:"source_origin"`
		ConfirmationStatus string  `json:"confirmation_status"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create encounter payload.")
		return
	}
	occurredAt, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}
	sampledAt, err := parseOptionalTimePtr(req.SampledAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_sampled_at", "Invalid sampled_at timestamp.")
		return
	}
	enc := records.Encounter{
		EncounterType:      req.EncounterType,
		Title:              req.Title,
		FacilityName:       req.FacilityName,
		DepartmentName:     req.DepartmentName,
		ClinicianName:      req.ClinicianName,
		ChiefComplaint:     req.ChiefComplaint,
		Summary:            req.Summary,
		BodyRegion:         req.BodyRegion,
		SampledAt:          sampledAt,
		SourceOrigin:       req.SourceOrigin,
		ConfirmationStatus: records.ConfirmationStatus(req.ConfirmationStatus),
		CreatedByAccountID: principal.AccountID,
	}
	if occurredAt != nil {
		enc.OccurredAt = *occurredAt
	}
	created, err := s.records.CreateEncounter(r.Context(), personID, enc)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *server) handleUpdateEncounter(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	encounterID := strings.TrimSpace(chi.URLParam(r, "encounterId"))

	var req struct {
		EncounterType      *string `json:"encounter_type"`
		Title              *string `json:"title"`
		FacilityName       *string `json:"facility_name"`
		DepartmentName     *string `json:"department_name"`
		ClinicianName      *string `json:"clinician_name"`
		ChiefComplaint     *string `json:"chief_complaint"`
		Summary            *string `json:"summary"`
		BodyRegion         *string `json:"body_region"`
		OccurredAt         *string `json:"occurred_at"`
		SampledAt          *string `json:"sampled_at"`
		ConfirmationStatus *string `json:"confirmation_status"`
		ChangeReason       string  `json:"change_reason"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid update encounter payload.")
		return
	}
	occ, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}
	samp, err := parseOptionalTimePtr(req.SampledAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_sampled_at", "Invalid sampled_at timestamp.")
		return
	}
	var confStatus *records.ConfirmationStatus
	if req.ConfirmationStatus != nil {
		cs := records.ConfirmationStatus(*req.ConfirmationStatus)
		confStatus = &cs
	}

	updated, err := s.records.UpdateEncounter(r.Context(), personID, encounterID, records.UpdateEncounterInput{
		EncounterType:      req.EncounterType,
		Title:              req.Title,
		FacilityName:       req.FacilityName,
		DepartmentName:     req.DepartmentName,
		ClinicianName:      req.ClinicianName,
		ChiefComplaint:     req.ChiefComplaint,
		Summary:            req.Summary,
		BodyRegion:         req.BodyRegion,
		OccurredAt:         occ,
		SampledAt:          samp,
		ConfirmationStatus: confStatus,
		ChangeReason:       req.ChangeReason,
		ActorID:            principal.AccountID,
	})
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *server) handleListImports(w http.ResponseWriter, r *http.Request) {
	if s.imports == nil {
		writeError(w, r, http.StatusServiceUnavailable, "imports_unconfigured", "Import service is not configured.")
		return
	}
	personID := personIDFromContext(r.Context())
	q := r.URL.Query()
	page := parsePageReq(r)
	items, err := s.imports.ListForPerson(r.Context(), personID, q.Get("status"), q.Get("batch_id"), page.Limit)
	if err != nil {
		writeImportError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *server) handleCreateImport(w http.ResponseWriter, r *http.Request) {
	if s.imports == nil {
		writeError(w, r, http.StatusServiceUnavailable, "imports_unconfigured", "Import service is not configured.")
		return
	}
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	reqID := middleware.GetReqID(r.Context())

	in := imports.EnqueueInput{
		PersonID:       personID,
		AccountID:      principal.AccountID,
		IdempotencyKey: strings.TrimSpace(r.Header.Get("Idempotency-Key")),
		RequestID:      reqID,
	}

	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(strings.ToLower(ct), "multipart/form-data") {
		if err := r.ParseMultipartForm(imports.MaxUploadBytes + 1024*1024); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_multipart", "Failed to parse multipart upload.")
			return
		}
		if r.MultipartForm != nil {
			defer func() { _ = r.MultipartForm.RemoveAll() }()
		}
		file, header, err := r.FormFile("file")
		if err == nil {
			defer func() { _ = file.Close() }()
			in.HasFile = true
			in.Content = file
			in.OriginalFilename = header.Filename
			in.MimeType = header.Header.Get("Content-Type")
			if in.MimeType == "" || in.MimeType == "application/octet-stream" {
				in.MimeType = inferMimeFromFilename(header.Filename)
			}
		} else if !errors.Is(err, http.ErrMissingFile) {
			writeError(w, r, http.StatusBadRequest, "invalid_file_part", "Invalid file upload part.")
			return
		}

		in.Title = r.FormValue("title")
		in.EncounterType = r.FormValue("encounter_type")
		in.BodyRegion = r.FormValue("body_region")
		in.ChiefComplaint = r.FormValue("chief_complaint")
		in.Summary = r.FormValue("summary")
		in.Notes = r.FormValue("notes")
		in.ExtractedPatientName = r.FormValue("extracted_patient_name")
		if mk := strings.TrimSpace(r.FormValue("media_kind")); mk != "" {
			in.MediaKind = imports.MediaKind(mk)
		} else if in.HasFile {
			in.MediaKind = imports.InferMediaKind(in.MimeType, in.OriginalFilename)
		}
		if jt := strings.TrimSpace(r.FormValue("job_type")); jt != "" {
			in.JobType = imports.ImportJobType(jt)
		}
		if ar := strings.TrimSpace(r.FormValue("attribution_role")); ar != "" {
			in.AttributionRole = records.AttributionRole(ar)
		}
		if eid := strings.TrimSpace(r.FormValue("encounter_id")); eid != "" {
			in.EncounterID = &eid
		}
		if bid := strings.TrimSpace(r.FormValue("batch_id")); bid != "" {
			in.BatchID = &bid
		}
		if cr := strings.TrimSpace(r.FormValue("consent_recorded")); cr != "" {
			in.ConsentRecorded = cr == "true" || cr == "1"
		}
		if occStr := strings.TrimSpace(r.FormValue("occurred_at")); occStr != "" {
			t, err := parseFlexibleTimestamp(occStr)
			if err != nil {
				writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
				return
			}
			in.OccurredAt = &t
		}
		if sampStr := strings.TrimSpace(r.FormValue("sampled_at")); sampStr != "" {
			t, err := parseFlexibleTimestamp(sampStr)
			if err != nil {
				writeError(w, r, http.StatusBadRequest, "invalid_sampled_at", "Invalid sampled_at timestamp.")
				return
			}
			in.SampledAt = &t
		}
	} else {
		var req struct {
			EncounterID          *string `json:"encounter_id"`
			BatchID              *string `json:"batch_id"`
			Title                string  `json:"title"`
			EncounterType        string  `json:"encounter_type"`
			BodyRegion           string  `json:"body_region"`
			OccurredAt           *string `json:"occurred_at"`
			SampledAt            *string `json:"sampled_at"`
			ChiefComplaint       string  `json:"chief_complaint"`
			Summary              string  `json:"summary"`
			Notes                string  `json:"notes"`
			ExtractedPatientName string  `json:"extracted_patient_name"`
			AttributionRole      string  `json:"attribution_role"`
			JobType              string  `json:"job_type"`
		}
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid manual import payload.")
			return
		}
		occ, err := parseOptionalTimePtr(req.OccurredAt)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
			return
		}
		samp, err := parseOptionalTimePtr(req.SampledAt)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_sampled_at", "Invalid sampled_at timestamp.")
			return
		}
		in.EncounterID = req.EncounterID
		in.BatchID = req.BatchID
		in.Title = req.Title
		in.EncounterType = req.EncounterType
		in.BodyRegion = req.BodyRegion
		in.OccurredAt = occ
		in.SampledAt = samp
		in.ChiefComplaint = req.ChiefComplaint
		in.Summary = req.Summary
		in.Notes = req.Notes
		in.ExtractedPatientName = req.ExtractedPatientName
		if req.AttributionRole != "" {
			in.AttributionRole = records.AttributionRole(req.AttributionRole)
		}
		if req.JobType != "" {
			in.JobType = imports.ImportJobType(req.JobType)
		} else {
			in.JobType = imports.JobTypeManualCapture
		}
	}

	res, err := s.imports.Enqueue(r.Context(), in)
	if err != nil {
		writeImportError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, res)
}

func (s *server) handleGetImportJob(w http.ResponseWriter, r *http.Request) {
	if s.imports == nil {
		writeError(w, r, http.StatusServiceUnavailable, "imports_unconfigured", "Import service is not configured.")
		return
	}
	principal := principalFromContext(r.Context())
	importID := strings.TrimSpace(chi.URLParam(r, "importId"))
	job, err := s.imports.GetJobForAccount(r.Context(), principal, importID)
	if err != nil {
		writeImportError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *server) handleConfirmImportJob(w http.ResponseWriter, r *http.Request) {
	if s.imports == nil {
		writeError(w, r, http.StatusServiceUnavailable, "imports_unconfigured", "Import service is not configured.")
		return
	}
	principal := principalFromContext(r.Context())
	importID := strings.TrimSpace(chi.URLParam(r, "importId"))

	var req struct {
		Decision                string         `json:"decision"`
		AcknowledgeNameMismatch bool           `json:"acknowledge_name_mismatch"`
		NameMismatchReason      string         `json:"name_mismatch_reason"`
		Title                   string         `json:"title"`
		EncounterType           string         `json:"encounter_type"`
		BodyRegion              string         `json:"body_region"`
		OccurredAt              *string        `json:"occurred_at"`
		SampledAt               *string        `json:"sampled_at"`
		ChiefComplaint          string         `json:"chief_complaint"`
		Summary                 string         `json:"summary"`
		AttributionRole         string         `json:"attribution_role"`
		PageNumber              *int           `json:"page_number"`
		ConfirmedPayload        map[string]any `json:"confirmed_payload"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid confirm import payload.")
		return
	}
	occ, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}
	samp, err := parseOptionalTimePtr(req.SampledAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_sampled_at", "Invalid sampled_at timestamp.")
		return
	}

	res, err := s.imports.ConfirmJob(r.Context(), principal, importID, imports.ConfirmInput{
		Decision:                req.Decision,
		AcknowledgeNameMismatch: req.AcknowledgeNameMismatch,
		NameMismatchReason:      req.NameMismatchReason,
		Title:                   req.Title,
		EncounterType:           req.EncounterType,
		BodyRegion:              req.BodyRegion,
		OccurredAt:              occ,
		SampledAt:               samp,
		ChiefComplaint:          req.ChiefComplaint,
		Summary:                 req.Summary,
		AttributionRole:         records.AttributionRole(req.AttributionRole),
		PageNumber:              req.PageNumber,
		ConfirmedPayload:        req.ConfirmedPayload,
		RequestID:               middleware.GetReqID(r.Context()),
	})
	if err != nil {
		writeImportError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	if s.imports == nil {
		writeError(w, r, http.StatusServiceUnavailable, "imports_unconfigured", "Import service is not configured.")
		return
	}
	principal := principalFromContext(r.Context())
	grant := grantFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	attachmentID := strings.TrimSpace(chi.URLParam(r, "attachmentId"))

	meta, err := s.imports.GetAttachmentMeta(r.Context(), personID, attachmentID)
	if err != nil {
		writeImportError(w, r, err)
		return
	}
	rc, err := s.imports.AttachmentStore().OpenPrivateWithScheme(r.Context(), personID, meta.StorageRelPath, meta.EncryptionScheme)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "attachment_read_failed", "Failed to read private attachment.")
		return
	}
	defer func() { _ = rc.Close() }()

	if s.localAuth != nil {
		_ = s.localAuth.WriteAudit(r.Context(), auth.AuditEntry{
			ActorAccountID: principal.AccountID,
			ActorRole:      string(grant.Role),
			PersonID:       personID,
			Action:         "attachment_download",
			ResourceType:   "attachment",
			ResourceID:     meta.ID,
			Outcome:        "allowed",
			RequestID:      middleware.GetReqID(r.Context()),
		})
	}

	safeName := url.PathEscape(filepath.Base(meta.OriginalFilename))
	w.Header().Set("Content-Type", meta.MimeType)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Attachment-SHA256", meta.SHA256)
	w.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename*=UTF-8''%s", safeName))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, rc)
}

func (s *server) handleListFollowUps(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	q := r.URL.Query()
	res, err := s.records.ListFollowUps(r.Context(), personID, q.Get("status"), q.Get("body_region"), parsePageReq(r))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleCreateFollowUp(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var req struct {
		EncounterID *string `json:"encounter_id"`
		ConditionID *string `json:"condition_id"`
		SourceRefID *string `json:"source_ref_id"`
		Title       string  `json:"title"`
		Description string  `json:"description"`
		BodyRegion  string  `json:"body_region"`
		DueDate     *string `json:"due_date"`
		DateSource  string  `json:"date_source"`
		Status      string  `json:"status"`
		OccurredAt  *string `json:"occurred_at"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create follow-up payload.")
		return
	}
	occ, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}
	fu := records.FollowUp{
		EncounterID:        req.EncounterID,
		ConditionID:        req.ConditionID,
		SourceRefID:        req.SourceRefID,
		Title:              req.Title,
		Description:        req.Description,
		BodyRegion:         req.BodyRegion,
		DueDate:            req.DueDate,
		DateSource:         records.DateSource(req.DateSource),
		Status:             records.FollowUpStatus(req.Status),
		CreatedByAccountID: principal.AccountID,
	}
	if occ != nil {
		fu.OccurredAt = *occ
	}
	created, err := s.records.CreateFollowUp(r.Context(), personID, fu)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *server) handleUpdateFollowUp(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	followUpID := strings.TrimSpace(chi.URLParam(r, "followUpId"))

	var req struct {
		Title                 *string `json:"title"`
		Description           *string `json:"description"`
		BodyRegion            *string `json:"body_region"`
		DueDate               *string `json:"due_date"`
		DateSource            *string `json:"date_source"`
		Status                *string `json:"status"`
		ConfirmationStatus    *string `json:"confirmation_status"`
		CompletedEncounterID  *string `json:"completed_encounter_id"`
		CompletedAttachmentID *string `json:"completed_attachment_id"`
		ChangeReason          string  `json:"change_reason"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid update follow-up payload.")
		return
	}
	var ds *records.DateSource
	if req.DateSource != nil {
		v := records.DateSource(*req.DateSource)
		ds = &v
	}
	var st *records.FollowUpStatus
	if req.Status != nil {
		v := records.FollowUpStatus(*req.Status)
		st = &v
	}
	var cs *records.ConfirmationStatus
	if req.ConfirmationStatus != nil {
		v := records.ConfirmationStatus(*req.ConfirmationStatus)
		cs = &v
	}
	updated, err := s.records.UpdateFollowUp(r.Context(), personID, followUpID, records.UpdateFollowUpInput{
		Title:                 req.Title,
		Description:           req.Description,
		BodyRegion:            req.BodyRegion,
		DueDate:               req.DueDate,
		DateSource:            ds,
		Status:                st,
		ConfirmationStatus:    cs,
		CompletedEncounterID:  req.CompletedEncounterID,
		CompletedAttachmentID: req.CompletedAttachmentID,
		ChangeReason:          req.ChangeReason,
		ActorID:               principal.AccountID,
	})
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *server) handleListObservations(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	q := r.URL.Query()
	res, err := s.records.ListObservations(r.Context(), personID, records.ObservationFilter{
		MetricCode:   q.Get("metric_code"),
		UnitRaw:      q.Get("unit_raw"),
		SourceDevice: q.Get("source_device"),
		BodyRegion:   q.Get("body_region"),
		ContextTag:   q.Get("context_tag"),
		From:         q.Get("from"),
		To:           q.Get("to"),
	}, parsePageReq(r))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleCreateObservation(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var req struct {
		EncounterID  *string  `json:"encounter_id"`
		SourceRefID  *string  `json:"source_ref_id"`
		Category     string   `json:"category"`
		MetricCode   string   `json:"metric_code"`
		MetricName   string   `json:"metric_name"`
		BodyRegion   string   `json:"body_region"`
		ValueRaw     string   `json:"value_raw"`
		ValueNum     *float64 `json:"value_num"`
		UnitRaw      string   `json:"unit_raw"`
		RefRangeRaw  string   `json:"ref_range_raw"`
		AbnormalFlag string   `json:"abnormal_flag"`
		SampledAt    *string  `json:"sampled_at"`
		SampledTZ    string   `json:"sampled_tz"`
		SourceDevice string   `json:"source_device"`
		ContextTag   string   `json:"context_tag"`
		DedupKey     *string  `json:"dedup_key"`
		OccurredAt   *string  `json:"occurred_at"`
		Notes        string   `json:"notes"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create observation payload.")
		return
	}
	sampledAt, err := parseOptionalTimePtr(req.SampledAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_sampled_at", "Invalid sampled_at timestamp.")
		return
	}
	occAt, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}
	obs := records.Observation{
		EncounterID:        req.EncounterID,
		SourceRefID:        req.SourceRefID,
		Category:           req.Category,
		MetricCode:         req.MetricCode,
		MetricName:         req.MetricName,
		BodyRegion:         req.BodyRegion,
		ValueRaw:           req.ValueRaw,
		ValueNum:           req.ValueNum,
		UnitRaw:            req.UnitRaw,
		RefRangeRaw:        req.RefRangeRaw,
		AbnormalFlag:       req.AbnormalFlag,
		SampledTZ:          req.SampledTZ,
		SourceDevice:       req.SourceDevice,
		ContextTag:         records.ContextTag(req.ContextTag),
		DedupKey:           req.DedupKey,
		Notes:              req.Notes,
		CreatedByAccountID: principal.AccountID,
	}
	if sampledAt != nil {
		obs.SampledAt = *sampledAt
	}
	if occAt != nil {
		obs.OccurredAt = *occAt
	}
	created, deduplicated, err := s.records.CreateObservation(r.Context(), personID, obs)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	status := http.StatusCreated
	if deduplicated {
		status = http.StatusOK
	}
	writeJSON(w, status, created)
}

func (s *server) handleListMedicationPlans(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	res, err := s.records.ListMedicationPlans(r.Context(), personID, r.URL.Query().Get("status"), parsePageReq(r))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleCreateMedicationPlan(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var req struct {
		EncounterID    *string        `json:"encounter_id"`
		ConditionID    *string        `json:"condition_id"`
		SourceRefID    *string        `json:"source_ref_id"`
		MedicationName string         `json:"medication_name"`
		DoseAmount     string         `json:"dose_amount"`
		DoseUnit       string         `json:"dose_unit"`
		Route          string         `json:"route"`
		FrequencyType  string         `json:"frequency_type"`
		Schedule       map[string]any `json:"schedule"`
		ScheduleJSON   string         `json:"schedule_json"`
		BodyRegion     string         `json:"body_region"`
		Instructions   string         `json:"instructions"`
		PrescriberName string         `json:"prescriber_name"`
		IsPrescription *bool          `json:"is_prescription"`
		StartDate      string         `json:"start_date"`
		EndDate        *string        `json:"end_date"`
		OccurredAt     *string        `json:"occurred_at"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create medication plan payload.")
		return
	}
	occ, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}
	isRx := true
	if req.IsPrescription != nil {
		isRx = *req.IsPrescription
	}
	sched := req.Schedule
	if sched == nil && strings.TrimSpace(req.ScheduleJSON) != "" {
		_ = json.Unmarshal([]byte(req.ScheduleJSON), &sched)
	}
	if strings.TrimSpace(req.BodyRegion) != "" {
		if sched == nil {
			sched = map[string]any{}
		}
		if _, ok := sched["body_region"]; !ok {
			sched["body_region"] = strings.TrimSpace(req.BodyRegion)
		}
	}

	plan := records.MedicationPlan{
		EncounterID:        req.EncounterID,
		ConditionID:        req.ConditionID,
		SourceRefID:        req.SourceRefID,
		MedicationName:     req.MedicationName,
		DoseAmount:         req.DoseAmount,
		DoseUnit:           req.DoseUnit,
		Route:              req.Route,
		FrequencyType:      req.FrequencyType,
		Schedule:           sched,
		ScheduleJSON:       req.ScheduleJSON,
		Instructions:       req.Instructions,
		PrescriberName:     req.PrescriberName,
		IsPrescription:     isRx,
		StartDate:          req.StartDate,
		EndDate:            req.EndDate,
		CreatedByAccountID: principal.AccountID,
	}
	if occ != nil {
		plan.OccurredAt = *occ
	}
	created, err := s.records.CreateMedicationPlan(r.Context(), personID, plan)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *server) handleUpdateMedicationPlan(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())
	planID := strings.TrimSpace(chi.URLParam(r, "planId"))

	var req struct {
		Status       *string        `json:"status"`
		DoseAmount   *string        `json:"dose_amount"`
		DoseUnit     *string        `json:"dose_unit"`
		Schedule     map[string]any `json:"schedule"`
		Instructions *string        `json:"instructions"`
		EndDate      *string        `json:"end_date"`
		StoppedAt    *string        `json:"stopped_at"`
		StopReason   *string        `json:"stop_reason"`
		ChangeReason string         `json:"change_reason"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid update medication plan payload.")
		return
	}
	stoppedAt, err := parseOptionalTimePtr(req.StoppedAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_stopped_at", "Invalid stopped_at timestamp.")
		return
	}
	updated, err := s.records.UpdateMedicationPlan(r.Context(), personID, planID, records.UpdateMedicationPlanInput{
		Status:       req.Status,
		DoseAmount:   req.DoseAmount,
		DoseUnit:     req.DoseUnit,
		Schedule:     req.Schedule,
		Instructions: req.Instructions,
		EndDate:      req.EndDate,
		StoppedAt:    stoppedAt,
		StopReason:   req.StopReason,
		ChangeReason: req.ChangeReason,
		ActorID:      principal.AccountID,
	})
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *server) handleListDoseEvents(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	q := r.URL.Query()
	res, err := s.records.ListDoseEvents(r.Context(), personID, q.Get("medication_plan_id"), q.Get("from"), q.Get("to"), parsePageReq(r))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleCreateDoseEvent(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var req struct {
		MedicationPlanID string  `json:"medication_plan_id"`
		ScheduledTime    *string `json:"scheduled_time"`
		ActualTime       *string `json:"actual_time"`
		ActualDose       string  `json:"actual_dose"`
		ActualDoseUnit   string  `json:"actual_dose_unit"`
		Status           string  `json:"status"`
		SnoozedUntil     *string `json:"snoozed_until"`
		Notes            string  `json:"notes"`
		OccurredAt       *string `json:"occurred_at"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "Invalid create dose event payload.")
		return
	}
	sched, err := parseOptionalTimePtr(req.ScheduledTime)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_scheduled_time", "Invalid scheduled_time timestamp.")
		return
	}
	actual, err := parseOptionalTimePtr(req.ActualTime)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_actual_time", "Invalid actual_time timestamp.")
		return
	}
	snoozed, err := parseOptionalTimePtr(req.SnoozedUntil)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_snoozed_until", "Invalid snoozed_until timestamp.")
		return
	}
	occ, err := parseOptionalTimePtr(req.OccurredAt)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_occurred_at", "Invalid occurred_at timestamp.")
		return
	}

	ev := records.DoseEvent{
		MedicationPlanID:    req.MedicationPlanID,
		ScheduledTime:       sched,
		ActualTime:          actual,
		ActualDose:          req.ActualDose,
		ActualDoseUnit:      req.ActualDoseUnit,
		Status:              records.DoseStatus(req.Status),
		SnoozedUntil:        snoozed,
		Notes:               req.Notes,
		RecordedByAccountID: principal.AccountID,
	}
	if occ != nil {
		ev.OccurredAt = *occ
	}
	created, err := s.records.CreateDoseEvent(r.Context(), personID, ev)
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *server) handleGetTimeline(w http.ResponseWriter, r *http.Request) {
	personID := personIDFromContext(r.Context())
	q := r.URL.Query()
	filter := records.TimelineFilter{
		From:       q.Get("from"),
		To:         q.Get("to"),
		BodyRegion: q.Get("body_region"),
	}
	if yearStr := strings.TrimSpace(q.Get("year")); yearStr != "" {
		if y, err := strconv.Atoi(yearStr); err == nil {
			filter.Year = y
		}
	}
	if typesStr := strings.TrimSpace(q.Get("item_types")); typesStr != "" {
		filter.ItemTypes = make(map[string]bool)
		for _, t := range strings.Split(typesStr, ",") {
			if cleaned := strings.TrimSpace(t); cleaned != "" {
				filter.ItemTypes[cleaned] = true
			}
		}
	}
	res, err := s.records.GetTimeline(r.Context(), personID, filter, parsePageReq(r))
	if err != nil {
		writeStoreError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleExportPerson(w http.ResponseWriter, r *http.Request) {
	principal := principalFromContext(r.Context())
	grant := grantFromContext(r.Context())
	personID := personIDFromContext(r.Context())

	var opener records.AttachmentOpener
	if s.imports != nil {
		opener = s.imports.AttachmentStore()
	}

	if s.localAuth != nil {
		_ = s.localAuth.WriteAudit(r.Context(), auth.AuditEntry{
			ActorAccountID: principal.AccountID,
			ActorRole:      string(grant.Role),
			PersonID:       personID,
			Action:         "person_export",
			ResourceType:   "person",
			ResourceID:     personID,
			Outcome:        "allowed",
			RequestID:      middleware.GetReqID(r.Context()),
		})
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"owncore-export-%s.zip\"", personID))
	w.WriteHeader(http.StatusOK)
	_ = s.records.ExportPersonZip(r.Context(), personID, opener, w)
}

func extractBearerToken(headerVal string) string {
	trimmed := strings.TrimSpace(headerVal)
	if len(trimmed) < 7 || !strings.EqualFold(trimmed[:7], "Bearer ") {
		return ""
	}
	return strings.TrimSpace(trimmed[7:])
}

func decodeJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return errors.New("empty body")
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024))
	return dec.Decode(dst)
}

func parsePageReq(r *http.Request) records.PageRequest {
	q := r.URL.Query()
	limit := 50
	if l := strings.TrimSpace(q.Get("limit")); l != "" {
		if n, err := strconv.Atoi(l); err == nil && n > 0 {
			limit = n
		}
	}
	return records.PageRequest{
		Cursor: strings.TrimSpace(q.Get("cursor")),
		Limit:  limit,
	}
}

func parseOptionalTimePtr(raw *string) (*time.Time, error) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil, nil
	}
	t, err := parseFlexibleTimestamp(*raw)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func parseFlexibleTimestamp(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, errors.New("invalid timestamp")
}

func inferMimeFromFilename(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".pdf":
		return "application/pdf"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".svg":
		return "image/svg+xml"
	case ".txt", ".md":
		return "text/plain; charset=utf-8"
	case ".csv":
		return "text/csv; charset=utf-8"
	case ".mp3":
		return "audio/mpeg"
	case ".m4a":
		return "audio/mp4"
	case ".wav":
		return "audio/wav"
	default:
		return "application/octet-stream"
	}
}

func writeAuthError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrUnauthenticated):
		writeError(w, r, http.StatusUnauthorized, "unauthenticated", "Authentication required.")
	case errors.Is(err, auth.ErrGrantRevoked):
		writeError(w, r, http.StatusForbidden, "forbidden_grant_revoked", "Access denied: grant has been revoked.")
	case errors.Is(err, auth.ErrGrantExpired):
		writeError(w, r, http.StatusForbidden, "forbidden_grant_expired", "Access denied: grant has expired.")
	default:
		writeError(w, r, http.StatusForbidden, "forbidden_missing_grant", "Access denied: missing valid grant for this person.")
	}
}

func writeStoreError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrUnauthenticated), errors.Is(err, auth.ErrForbidden), errors.Is(err, auth.ErrGrantRevoked), errors.Is(err, auth.ErrGrantExpired):
		writeAuthError(w, r, err)
	case errors.Is(err, records.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "Requested resource was not found.")
	case errors.Is(err, records.ErrInvalidInput):
		writeError(w, r, http.StatusBadRequest, "invalid_input", "Request validation failed.")
	default:
		writeError(w, r, http.StatusInternalServerError, "internal_error", "Internal server error.")
	}
}

func writeImportError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrUnauthenticated), errors.Is(err, auth.ErrForbidden), errors.Is(err, auth.ErrGrantRevoked), errors.Is(err, auth.ErrGrantExpired):
		writeAuthError(w, r, err)
	case errors.Is(err, imports.ErrEmptyFile):
		writeError(w, r, http.StatusUnprocessableEntity, "corrupted_empty_file", "Uploaded file is empty (0 bytes).")
	case errors.Is(err, imports.ErrFileTooLarge):
		writeError(w, r, http.StatusRequestEntityTooLarge, "file_too_large", "Uploaded file exceeds 25 MiB limit.")
	case errors.Is(err, imports.ErrAudioConsentRequired):
		writeError(w, r, http.StatusUnprocessableEntity, "audio_consent_required", "Audio upload requires consent_recorded=true.")
	case errors.Is(err, imports.ErrNameMismatchUnacknowledged):
		writeError(w, r, http.StatusConflict, "name_mismatch_confirmation_required", "Extracted patient name does not match target person; explicit human confirmation is required.")
	case errors.Is(err, imports.ErrAlreadyConfirmed):
		writeError(w, r, http.StatusConflict, "import_already_confirmed", "Import job has already been confirmed.")
	case errors.Is(err, imports.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "Import job or attachment not found.")
	default:
		writeError(w, r, http.StatusInternalServerError, "import_error", "Failed to process import request.")
	}
}
