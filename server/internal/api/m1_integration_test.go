package api_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"owncore.health/server/internal/api"
	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/compute"
	"owncore.health/server/internal/imports"
	"owncore.health/server/internal/records"
	"owncore.health/server/internal/seed"
	"owncore.health/server/internal/storage"
)

const (
	testJWTSecret     = "TEST_JWT_SECRET_NEVER_LOG_987654321"
	testAttachmentKey = "TEST_ATTACHMENT_KEY_NEVER_LOG_123456789"
)

type testEnv struct {
	t        *testing.T
	dir      string
	dbPath   string
	attDir   string
	db       *sql.DB
	attStore *imports.FSAttachmentStore
	handler  http.Handler
	logBuf   *bytes.Buffer
}

func setupM1TestEnv(t *testing.T, withSeed bool) *testEnv {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "health.db")
	attDir := filepath.Join(dir, "attachments")

	db, err := storage.OpenSQLite(ctx, dbPath)
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if err := storage.MigrateUp(ctx, db); err != nil {
		t.Fatalf("MigrateUp: %v", err)
	}

	attStore, err := imports.NewFSAttachmentStore(attDir, testAttachmentKey)
	if err != nil {
		t.Fatalf("NewFSAttachmentStore: %v", err)
	}

	if withSeed {
		if err := seed.SeedSynthetic(ctx, db, attStore); err != nil {
			t.Fatalf("SeedSynthetic: %v", err)
		}
		// Verify seeding is idempotent by running a second time.
		if err := seed.SeedSynthetic(ctx, db, attStore); err != nil {
			t.Fatalf("SeedSynthetic (idempotent replay): %v", err)
		}
	}

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	authProvider := auth.NewLocalAuthProviderWithSecret(db, testJWTSecret, logger)
	recStore := records.NewStore(db, authProvider)
	impSvc := imports.NewImportService(db, authProvider, attStore)

	handler := api.NewRouter(api.Dependencies{
		DB:                   db,
		SQLDB:                db,
		Auth:                 authProvider,
		LocalAuth:            authProvider,
		Records:              recStore,
		Imports:              impSvc,
		Compute:              compute.NewDisabledAdapter(),
		Logger:               logger,
		SyntheticSeedEnabled: withSeed,
	})

	return &testEnv{
		t:        t,
		dir:      dir,
		dbPath:   dbPath,
		attDir:   attDir,
		db:       db,
		attStore: attStore,
		handler:  handler,
		logBuf:   &logBuf,
	}
}

func (e *testEnv) doJSON(method string, path string, token string, body any, extraHeaders map[string]string) *httptest.ResponseRecorder {
	e.t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal request body: %v", err)
		}
		r = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec
}

func (e *testEnv) doMultipartUpload(path string, token string, fields map[string]string, fileName string, fileBytes []byte, extraHeaders map[string]string) *httptest.ResponseRecorder {
	e.t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range fields {
		if err := mw.WriteField(k, v); err != nil {
			e.t.Fatalf("write multipart field %s: %v", k, err)
		}
	}
	if fileName != "" {
		part, err := mw.CreateFormFile("file", fileName)
		if err != nil {
			e.t.Fatalf("create multipart file: %v", err)
		}
		if _, err := part.Write(fileBytes); err != nil {
			e.t.Fatalf("write multipart file bytes: %v", err)
		}
	}
	if err := mw.Close(); err != nil {
		e.t.Fatalf("close multipart writer: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec
}

func (e *testEnv) login(username string, password string) string {
	e.t.Helper()
	rec := e.doJSON(http.MethodPost, "/v1/auth/login", "", map[string]string{
		"username": username,
		"password": password,
	}, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("login(%s) status = %d, body = %s", username, rec.Code, rec.Body.String())
	}
	var resp struct {
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		e.t.Fatalf("decode login response: %v", err)
	}
	if resp.AccessToken == "" || resp.TokenType != "Bearer" {
		e.t.Fatalf("invalid login response: %+v", resp)
	}
	return resp.AccessToken
}

func TestM1AuthLoginMeLogoutImmediateInvalidation(t *testing.T) {
	env := setupM1TestEnv(t, true)

	// Invalid credentials return 401.
	bad := env.doJSON(http.MethodPost, "/v1/auth/login", "", map[string]string{
		"username": "lin_family",
		"password": "WrongPassword",
	}, nil)
	if bad.Code != http.StatusUnauthorized {
		t.Fatalf("bad login status = %d, want 401", bad.Code)
	}

	token := env.login("lin_family", "DemoPass#2026")

	me := env.doJSON(http.MethodGet, "/v1/auth/me", token, nil, nil)
	if me.Code != http.StatusOK {
		t.Fatalf("GET /v1/auth/me status = %d, want 200", me.Code)
	}
	var meBody struct {
		Account struct {
			Username      string `json:"username"`
			IsSystemAdmin bool   `json:"is_system_admin"`
		} `json:"account"`
		AccessiblePersonCount int `json:"accessible_person_count"`
	}
	if err := json.Unmarshal(me.Body.Bytes(), &meBody); err != nil {
		t.Fatalf("decode /v1/auth/me: %v", err)
	}
	if meBody.Account.Username != "lin_family" || meBody.AccessiblePersonCount != 2 {
		t.Fatalf("unexpected /v1/auth/me payload: %+v", meBody)
	}

	// Logout revokes token IMMEDIATELY.
	lo := env.doJSON(http.MethodPost, "/v1/auth/logout", token, nil, nil)
	if lo.Code != http.StatusNoContent {
		t.Fatalf("POST /v1/auth/logout status = %d, want 204", lo.Code)
	}
	meAfter := env.doJSON(http.MethodGet, "/v1/auth/me", token, nil, nil)
	if meAfter.Code != http.StatusUnauthorized {
		t.Fatalf("GET /v1/auth/me after logout status = %d, want 401", meAfter.Code)
	}
}

func TestM1CrossPersonIsolationAndSystemAdminZeroAccess(t *testing.T) {
	env := setupM1TestEnv(t, true)

	tokenA := env.login("lin_family", "DemoPass#2026")
	tokenB := env.login("zhou_isolated", "DemoPass#2026")
	tokenAdmin := env.login("ops_admin", "AdminPass#2026")

	// 1. Account A sees ONLY 林明远 & 林小禾 (never 周启航).
	recA := env.doJSON(http.MethodGet, "/v1/persons", tokenA, nil, nil)
	if recA.Code != http.StatusOK {
		t.Fatalf("Account A GET /v1/persons = %d", recA.Code)
	}
	if strings.Contains(recA.Body.String(), "person_zhou_qihang") || strings.Contains(recA.Body.String(), "周启航") {
		t.Fatalf("Account A persons leaked 周启航: %s", recA.Body.String())
	}

	// 2. ops_admin gets [] on GET /v1/persons and accessible_person_count == 0.
	recAdminPersons := env.doJSON(http.MethodGet, "/v1/persons", tokenAdmin, nil, nil)
	if recAdminPersons.Code != http.StatusOK {
		t.Fatalf("ops_admin GET /v1/persons = %d, want 200", recAdminPersons.Code)
	}
	var adminPersons struct {
		Items []records.PersonWithGrant `json:"items"`
	}
	if err := json.Unmarshal(recAdminPersons.Body.Bytes(), &adminPersons); err != nil {
		t.Fatalf("decode ops_admin persons: %v", err)
	}
	if len(adminPersons.Items) != 0 {
		t.Fatalf("ops_admin must have 0 accessible persons, got %d", len(adminPersons.Items))
	}

	// 3. Cross-person 403 matrix across ALL endpoints for BOTH Account B AND ops_admin!
	probes := []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodGet, "/v1/persons/person_lin_mingyuan", nil},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/overview", nil},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/timeline", nil},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/encounters", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/encounters", map[string]any{"title": "probe"}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/follow-ups", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/follow-ups", map[string]any{"title": "probe", "date_source": "user_set"}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/observations", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", map[string]any{"metric_code": "glucose", "value_raw": "5.5", "unit_raw": "mmol/L"}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/medication-plans", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/medication-plans", map[string]any{"medication_name": "x", "dose_amount": "1", "dose_unit": "mg"}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/dose-events", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/dose-events", map[string]any{"medication_plan_id": "med_lin_metformin", "status": "taken"}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/grants", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/grants", map[string]any{"grantee_username": "zhou_isolated", "role": "viewer"}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/imports", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/imports", map[string]any{"title": "probe"}},
		{http.MethodGet, "/v1/imports/imp_lin_name_mismatch", nil},
		{http.MethodPost, "/v1/imports/imp_lin_name_mismatch/confirm", map[string]any{"acknowledge_name_mismatch": true}},
		{http.MethodGet, "/v1/persons/person_lin_mingyuan/attachments/att_lin_metabolic_report", nil},
		{http.MethodPost, "/v1/persons/person_lin_mingyuan/export", map[string]any{}},
	}

	for _, actor := range []struct {
		name  string
		token string
	}{
		{"AccountB(zhou_isolated)", tokenB},
		{"SystemAdmin(ops_admin)", tokenAdmin},
	} {
		for _, p := range probes {
			rec := env.doJSON(p.method, p.path, actor.token, p.body, nil)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s %s %s = %d, want 403 (body=%s)", actor.name, p.method, p.path, rec.Code, rec.Body.String())
			}
			for _, leak := range []string{"林明远", "林明渊", "二甲双胍", "512", "att_lin_metabolic_report"} {
				if strings.Contains(rec.Body.String(), leak) {
					t.Fatalf("%s %s %s leaked %q in 403 body: %s", actor.name, p.method, p.path, leak, rec.Body.String())
				}
			}
		}
	}

	// Unauthenticated attachment download MUST return 401.
	unauthAtt := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/attachments/att_lin_metabolic_report", "", nil, nil)
	if unauthAtt.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated attachment download = %d, want 401", unauthAtt.Code)
	}

	// Authorized attachment download has Cache-Control: private, no-store and X-Content-Type-Options: nosniff.
	authAtt := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/attachments/att_lin_metabolic_report", tokenA, nil, nil)
	if authAtt.Code != http.StatusOK {
		t.Fatalf("Account A attachment download = %d, want 200", authAtt.Code)
	}
	if authAtt.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("Cache-Control = %q, want private, no-store", authAtt.Header().Get("Cache-Control"))
	}
	if authAtt.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", authAtt.Header().Get("X-Content-Type-Options"))
	}
}

func TestM1PerPersonAttachmentDedupIsolationAndCorruptedEmptyFile(t *testing.T) {
	env := setupM1TestEnv(t, true)
	tokenA := env.login("lin_family", "DemoPass#2026")
	tokenB := env.login("zhou_isolated", "DemoPass#2026")

	// 1. 0-byte corrupted file returns 422 corrupted_empty_file.
	emptyRec := env.doMultipartUpload("/v1/persons/person_lin_mingyuan/imports", tokenA, map[string]string{
		"title":      "损坏的空PDF",
		"media_kind": "pdf",
	}, "corrupted_empty.pdf", []byte{}, map[string]string{"Idempotency-Key": "idem-empty-001"})
	if emptyRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("0-byte upload status = %d, want 422 (body=%s)", emptyRec.Code, emptyRec.Body.String())
	}
	if !strings.Contains(emptyRec.Body.String(), "corrupted_empty_file") {
		t.Fatalf("expected corrupted_empty_file code, got: %s", emptyRec.Body.String())
	}

	// 2. Identical bytes uploaded twice to 林明远 -> 1st succeeds, 2nd triggers duplicate_in_person=true.
	sharedContent := []byte("SYNTHETIC_SHARED_PDF_CONTENT_2026_DEDUP_ISOLATION_TEST")
	u1 := env.doMultipartUpload("/v1/persons/person_lin_mingyuan/imports", tokenA, map[string]string{
		"title": "检验报告原件1",
	}, "lab_shared.pdf", sharedContent, map[string]string{"Idempotency-Key": "idem-dedup-a1"})
	if u1.Code != http.StatusCreated {
		t.Fatalf("Account A 1st upload status = %d, want 201: %s", u1.Code, u1.Body.String())
	}
	var res1 imports.EnqueueResult
	_ = json.Unmarshal(u1.Body.Bytes(), &res1)
	if res1.DuplicateInPerson || res1.Attachment == nil {
		t.Fatalf("Account A 1st upload should not be duplicate: %+v", res1)
	}

	u2 := env.doMultipartUpload("/v1/persons/person_lin_mingyuan/imports", tokenA, map[string]string{
		"title": "检验报告原件重复上传",
	}, "lab_shared_copy.pdf", sharedContent, map[string]string{"Idempotency-Key": "idem-dedup-a2"})
	if u2.Code != http.StatusCreated {
		t.Fatalf("Account A 2nd upload status = %d, want 201: %s", u2.Code, u2.Body.String())
	}
	var res2 imports.EnqueueResult
	_ = json.Unmarshal(u2.Body.Bytes(), &res2)
	if !res2.DuplicateInPerson || res2.ImportJob.Status != imports.JobStatusDuplicateSkipped {
		t.Fatalf("Account A 2nd upload should be duplicate_in_person=true & duplicate_skipped, got: %+v", res2)
	}

	// 3. EXACT SAME bytes uploaded to 周启航 by Account B -> MUST succeed with duplicate_in_person=false (ZERO cross-person leak!).
	uB := env.doMultipartUpload("/v1/persons/person_zhou_qihang/imports", tokenB, map[string]string{
		"title": "周启航检验报告",
	}, "zhou_lab.pdf", sharedContent, map[string]string{"Idempotency-Key": "idem-dedup-b1"})
	if uB.Code != http.StatusCreated {
		t.Fatalf("Account B identical-bytes upload status = %d, want 201: %s", uB.Code, uB.Body.String())
	}
	var resB imports.EnqueueResult
	_ = json.Unmarshal(uB.Body.Bytes(), &resB)
	if resB.DuplicateInPerson || resB.Attachment == nil || resB.Attachment.PersonID != "person_zhou_qihang" {
		t.Fatalf("Account B upload MUST succeed independently without duplicate hint, got: %+v", resB)
	}
	if resB.Attachment.ID == res1.Attachment.ID {
		t.Fatalf("Account B attachment must be a distinct copy under person_zhou_qihang")
	}
}

func TestM1CaregiverViewerLeastPrivilegeAndImmediateRevocation(t *testing.T) {
	env := setupM1TestEnv(t, true)
	tokenOwner := env.login("lin_family", "DemoPass#2026")
	tokenCare := env.login("caregiver_demo", "DemoPass#2026")

	// Initially caregiver_demo has zero grants -> 403.
	if rec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/overview", tokenCare, nil, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver before grant = %d, want 403", rec.Code)
	}

	// Owner grants caregiver role to caregiver_demo with Idempotency-Key replay protection.
	grantPayload := map[string]any{
		"grantee_username": "caregiver_demo",
		"role":             "caregiver",
		"notes":            "协助每日打卡与记录血糖",
	}
	grantRec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/grants", tokenOwner, grantPayload, map[string]string{
		"Idempotency-Key": "idem-grant-care-001",
	})
	if grantRec.Code != http.StatusCreated {
		t.Fatalf("create caregiver grant = %d: %s", grantRec.Code, grantRec.Body.String())
	}
	var careGrant records.GrantItem
	_ = json.Unmarshal(grantRec.Body.Bytes(), &careGrant)

	// Replaying identical POST /grants with same Idempotency-Key returns cached 201 and creates 0 duplicate grants.
	grantReplay := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/grants", tokenOwner, grantPayload, map[string]string{
		"Idempotency-Key": "idem-grant-care-001",
	})
	if grantReplay.Code != http.StatusCreated || grantReplay.Header().Get("X-Idempotency-Replayed") != "true" {
		t.Fatalf("replay POST /grants = %d (replayed=%q), want 201 replayed=true", grantReplay.Code, grantReplay.Header().Get("X-Idempotency-Replayed"))
	}
	var careGrantReplay records.GrantItem
	_ = json.Unmarshal(grantReplay.Body.Bytes(), &careGrantReplay)
	if careGrantReplay.ID != careGrant.ID {
		t.Fatalf("replayed grant ID = %s, want %s", careGrantReplay.ID, careGrant.ID)
	}
	// Mismatched payload with same Idempotency-Key returns 409 idempotency_key_conflict.
	grantConflict := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/grants", tokenOwner, map[string]any{
		"grantee_username": "caregiver_demo",
		"role":             "viewer",
	}, map[string]string{"Idempotency-Key": "idem-grant-care-001"})
	if grantConflict.Code != http.StatusConflict {
		t.Fatalf("mismatched POST /grants idempotency = %d, want 409", grantConflict.Code)
	}

	// Caregiver CAN read overview, record dose-events, record observations, download attachments.
	if rec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/overview", tokenCare, nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("caregiver overview = %d, want 200", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/dose-events", tokenCare, map[string]any{
		"medication_plan_id": "med_lin_metformin",
		"status":             "taken",
		"notes":              "照护者代记",
	}, nil); rec.Code != http.StatusCreated {
		t.Fatalf("caregiver POST dose-events = %d, want 201: %s", rec.Code, rec.Body.String())
	}
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", tokenCare, map[string]any{
		"metric_code":   "glucose",
		"metric_name":   "指尖空腹血糖",
		"value_raw":     "5.9",
		"unit_raw":      "mmol/L",
		"source_device": "fingerstick_meter",
		"context_tag":   "fasting",
	}, nil); rec.Code != http.StatusCreated {
		t.Fatalf("caregiver POST observations = %d, want 201: %s", rec.Code, rec.Body.String())
	}

	// Caregiver CANNOT delegate grants, create medication plans, confirm imports, or export ZIP!
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/grants", tokenCare, map[string]any{"grantee_username": "zhou_isolated", "role": "viewer"}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver POST grants = %d, want 403", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/medication-plans", tokenCare, map[string]any{"medication_name": "x", "dose_amount": "1", "dose_unit": "mg"}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver POST medication-plans = %d, want 403", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/v1/imports/imp_lin_name_mismatch/confirm", tokenCare, map[string]any{"acknowledge_name_mismatch": true}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver confirm import = %d, want 403", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/export", tokenCare, map[string]any{}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver export = %d, want 403", rec.Code)
	}

	// Owner revokes caregiver grant -> IMMEDIATE 403 on the very next request!
	revRec := env.doJSON(http.MethodDelete, "/v1/persons/person_lin_mingyuan/grants/"+careGrant.ID, tokenOwner, nil, nil)
	if revRec.Code != http.StatusOK {
		t.Fatalf("revoke caregiver grant = %d: %s", revRec.Code, revRec.Body.String())
	}
	if rec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/overview", tokenCare, nil, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver overview after revoke = %d, want 403", rec.Code)
	}
	if rec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/attachments/att_lin_metabolic_report", tokenCare, nil, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("caregiver attachment after revoke = %d, want 403", rec.Code)
	}

	// Grant viewer role -> read-only; CANNOT write dose-events, observations, or encounters.
	vGrantRec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/grants", tokenOwner, map[string]any{
		"grantee_username": "caregiver_demo",
		"role":             "viewer",
	}, nil)
	if vGrantRec.Code != http.StatusCreated {
		t.Fatalf("create viewer grant = %d", vGrantRec.Code)
	}
	var viewerGrant records.GrantItem
	_ = json.Unmarshal(vGrantRec.Body.Bytes(), &viewerGrant)

	if rec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/timeline", tokenCare, nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("viewer timeline = %d, want 200", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/dose-events", tokenCare, map[string]any{"medication_plan_id": "med_lin_metformin", "status": "taken"}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("viewer POST dose-events = %d, want 403", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", tokenCare, map[string]any{"metric_code": "glucose", "value_raw": "5.8", "unit_raw": "mmol/L"}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("viewer POST observations = %d, want 403", rec.Code)
	}

	// Revoke viewer grant -> IMMEDIATE 403!
	if rec := env.doJSON(http.MethodDelete, "/v1/persons/person_lin_mingyuan/grants/"+viewerGrant.ID, tokenOwner, nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("revoke viewer grant = %d", rec.Code)
	}
	if rec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/timeline", tokenCare, nil, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("viewer timeline after revoke = %d, want 403", rec.Code)
	}
}

func TestM1IdempotencyNameMismatchRevisionsMedStopAndObsDedup(t *testing.T) {
	env := setupM1TestEnv(t, true)
	tokenA := env.login("lin_family", "DemoPass#2026")

	// 1. Idempotency-Key replay on multipart upload (different boundaries!) creates exactly 1 row & 1 attachment.
	fileData := []byte("SYNTHETIC_IDEMPOTENT_SCAN_PAYLOAD_2026")
	r1 := env.doMultipartUpload("/v1/persons/person_lin_mingyuan/imports", tokenA, map[string]string{
		"title":       "弱网重试测试原件",
		"body_region": "metabolic",
	}, "retry_scan.png", fileData, map[string]string{"Idempotency-Key": "idem-upload-xyz-001"})
	if r1.Code != http.StatusCreated {
		t.Fatalf("1st idempotent upload = %d: %s", r1.Code, r1.Body.String())
	}
	r2 := env.doMultipartUpload("/v1/persons/person_lin_mingyuan/imports", tokenA, map[string]string{
		"title":       "弱网重试测试原件",
		"body_region": "metabolic",
	}, "retry_scan.png", fileData, map[string]string{"Idempotency-Key": "idem-upload-xyz-001"})
	if r2.Code != http.StatusCreated {
		t.Fatalf("2nd idempotent replay = %d: %s", r2.Code, r2.Body.String())
	}
	if r2.Header().Get("X-Idempotency-Replayed") != "true" {
		t.Fatalf("expected X-Idempotency-Replayed=true on replay")
	}
	var j1, j2 imports.EnqueueResult
	_ = json.Unmarshal(r1.Body.Bytes(), &j1)
	_ = json.Unmarshal(r2.Body.Bytes(), &j2)
	if j1.ImportJob.ID != j2.ImportJob.ID || j1.Attachment.ID != j2.Attachment.ID {
		t.Fatalf("idempotent replay produced different IDs: %s vs %s", j1.ImportJob.ID, j2.ImportJob.ID)
	}

	// Mismatched body with same Idempotency-Key returns 409 idempotency_key_conflict.
	rConflict := env.doMultipartUpload("/v1/persons/person_lin_mingyuan/imports", tokenA, map[string]string{
		"title":       "不同的内容",
		"body_region": "thyroid",
	}, "retry_scan.png", fileData, map[string]string{"Idempotency-Key": "idem-upload-xyz-001"})
	if rConflict.Code != http.StatusConflict {
		t.Fatalf("idempotency mismatch status = %d, want 409", rConflict.Code)
	}

	// 1b. Verify GET /v1/persons/{id}/imports lists attachment-backed imports cleanly without SQLite MaxOpenConns(1) deadlock!
	listImpRec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/imports", tokenA, nil, nil)
	if listImpRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/persons/person_lin_mingyuan/imports = %d: %s", listImpRec.Code, listImpRec.Body.String())
	}
	var listImpPage struct {
		Items []imports.ImportJobWithAttachment `json:"items"`
	}
	if err := json.Unmarshal(listImpRec.Body.Bytes(), &listImpPage); err != nil {
		t.Fatalf("decode list imports: %v", err)
	}
	foundMismatchWithAtt := false
	for _, it := range listImpPage.Items {
		if it.ID == "imp_lin_name_mismatch" && it.NameMismatchDetected && it.Attachment != nil && it.Attachment.ID == "att_lin_mismatch_scan" {
			foundMismatchWithAtt = true
		}
	}
	if !foundMismatchWithAtt {
		t.Fatalf("expected imp_lin_name_mismatch with attached att_lin_mismatch_scan in GET /imports, got %+v", listImpPage.Items)
	}

	// 2. 林明渊 name mismatch: 409 without acknowledge_name_mismatch, 200 with acknowledgement + SourceRef + Revision + Idempotency replay.
	unack := env.doJSON(http.MethodPost, "/v1/imports/imp_lin_name_mismatch/confirm", tokenA, map[string]any{
		"acknowledge_name_mismatch": false,
		"title":                     "门诊化验单核对发布",
	}, nil)
	if unack.Code != http.StatusConflict || !strings.Contains(unack.Body.String(), "name_mismatch_confirmation_required") {
		t.Fatalf("unacknowledged name mismatch = %d (%s), want 409 name_mismatch_confirmation_required", unack.Code, unack.Body.String())
	}

	confirmPayload := map[string]any{
		"acknowledge_name_mismatch": true,
		"title":                     "核对通过：门诊空腹血糖复测单",
		"body_region":               "metabolic",
		"occurred_at":               "2026-10-19T08:30:00Z",
		"sampled_at":                "2026-10-19T07:45:00Z",
		"attribution_role":          "lab_report",
		"page_number":               1,
	}
	ack := env.doJSON(http.MethodPost, "/v1/imports/imp_lin_name_mismatch/confirm", tokenA, confirmPayload, map[string]string{
		"Idempotency-Key": "idem-confirm-mismatch-001",
	})
	if ack.Code != http.StatusOK {
		t.Fatalf("acknowledged confirm status = %d, want 200: %s", ack.Code, ack.Body.String())
	}
	var confRes imports.ConfirmResult
	if err := json.Unmarshal(ack.Body.Bytes(), &confRes); err != nil {
		t.Fatalf("decode confirm result: %v", err)
	}
	if confRes.ImportJob.Status != imports.JobStatusConfirmed || confRes.Encounter == nil || confRes.SourceRef == nil {
		t.Fatalf("unexpected confirm result: %+v", confRes)
	}
	if confRes.SourceRef.AttachmentID == nil || *confRes.SourceRef.AttachmentID != "att_lin_mismatch_scan" {
		t.Fatalf("expected source_ref linked to att_lin_mismatch_scan, got: %+v", confRes.SourceRef)
	}

	// Replaying identical POST /imports/{id}/confirm with same Idempotency-Key replays cached 200 instead of 409 import_already_confirmed.
	ackReplay := env.doJSON(http.MethodPost, "/v1/imports/imp_lin_name_mismatch/confirm", tokenA, confirmPayload, map[string]string{
		"Idempotency-Key": "idem-confirm-mismatch-001",
	})
	if ackReplay.Code != http.StatusOK || ackReplay.Header().Get("X-Idempotency-Replayed") != "true" {
		t.Fatalf("replay POST /imports/{id}/confirm = %d (replayed=%q), want 200 replayed=true", ackReplay.Code, ackReplay.Header().Get("X-Idempotency-Replayed"))
	}
	var confReplay imports.ConfirmResult
	_ = json.Unmarshal(ackReplay.Body.Bytes(), &confReplay)
	if confReplay.Encounter == nil || confReplay.Encounter.ID != confRes.Encounter.ID {
		t.Fatalf("replayed confirm returned mismatched encounter ID")
	}

	// 2b. Verify 林小禾 timeline resolves medication_plan & dose_event body_region from linked encounter/schedule ("respiratory", NOT hardcoded "metabolic").
	xhTLRec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_xiaohe/timeline?body_region=respiratory", tokenA, nil, nil)
	if xhTLRec.Code != http.StatusOK {
		t.Fatalf("GET 林小禾 respiratory timeline = %d: %s", xhTLRec.Code, xhTLRec.Body.String())
	}
	var xhTL records.TimelinePage
	if err := json.Unmarshal(xhTLRec.Body.Bytes(), &xhTL); err != nil {
		t.Fatalf("decode 林小禾 timeline: %v", err)
	}
	foundMedPlanResp := false
	foundDoseEventResp := false
	for _, it := range xhTL.Items {
		if it.BodyRegion != "respiratory" {
			t.Fatalf("filtered respiratory timeline item %s has body_region=%q", it.ID, it.BodyRegion)
		}
		if it.ItemType == "medication_plan" && it.ID == "med_xiaohe_nasal" {
			foundMedPlanResp = true
		}
		if it.ItemType == "dose_event" && (it.ID == "dose_xiaohe_01" || it.ID == "dose_xiaohe_02") {
			foundDoseEventResp = true
		}
	}
	if !foundMedPlanResp || !foundDoseEventResp {
		t.Fatalf("expected 林小禾 respiratory timeline to include medication_plan & dose_events, got items: %+v", xhTL.Items)
	}

	// Complete a follow-up and link the newly confirmed encounter & attachment (preserves revision!).
	fuPatch := env.doJSON(http.MethodPatch, "/v1/persons/person_lin_mingyuan/follow-ups/fu_lin_metabolic_pending", tokenA, map[string]any{
		"status":                  "completed",
		"completed_encounter_id":  confRes.Encounter.ID,
		"completed_attachment_id": "att_lin_mismatch_scan",
	}, nil)
	if fuPatch.Code != http.StatusOK {
		t.Fatalf("PATCH follow-up complete = %d: %s", fuPatch.Code, fuPatch.Body.String())
	}

	// 3. Stopping a medication plan preserves historical plan + all dose events + writes revision.
	stopRec := env.doJSON(http.MethodPatch, "/v1/persons/person_lin_mingyuan/medication-plans/med_lin_febuxostat", tokenA, map[string]any{
		"status":        "stopped",
		"stop_reason":   "血尿酸稳定达标，遵医嘱停药观察",
		"change_reason": "clinician_stop",
	}, nil)
	if stopRec.Code != http.StatusOK {
		t.Fatalf("PATCH stop medication = %d: %s", stopRec.Code, stopRec.Body.String())
	}
	var stoppedPlan records.MedicationPlan
	_ = json.Unmarshal(stopRec.Body.Bytes(), &stoppedPlan)
	if stoppedPlan.Status != "stopped" || stoppedPlan.StoppedAt == nil || stoppedPlan.Version != 2 {
		t.Fatalf("unexpected stopped plan: %+v", stoppedPlan)
	}
	dosesAfterStop := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/dose-events?medication_plan_id=med_lin_febuxostat", tokenA, nil, nil)
	var dosePage records.PageResult[records.DoseEvent]
	_ = json.Unmarshal(dosesAfterStop.Body.Bytes(), &dosePage)
	if len(dosePage.Items) < 3 {
		t.Fatalf("stopping medication must preserve all historical dose events, got %d", len(dosePage.Items))
	}

	// 4. Observations dedup via (person_id, source_device, dedup_key) prevents duplicates without merging distinct minute readings.
	o1 := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", tokenA, map[string]any{
		"metric_code":   "glucose",
		"metric_name":   "动态血糖 CGM",
		"value_raw":     "118",
		"unit_raw":      "mg/dL",
		"source_device": "cgm_sensor",
		"sampled_at":    "2026-10-19T12:00:00Z",
		"dedup_key":     "cgm-dup-test-01",
	}, nil)
	o2 := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", tokenA, map[string]any{
		"metric_code":   "glucose",
		"metric_name":   "动态血糖 CGM",
		"value_raw":     "118",
		"unit_raw":      "mg/dL",
		"source_device": "cgm_sensor",
		"sampled_at":    "2026-10-19T12:00:00Z",
		"dedup_key":     "cgm-dup-test-01",
	}, nil)
	var obs1, obs2 records.Observation
	_ = json.Unmarshal(o1.Body.Bytes(), &obs1)
	_ = json.Unmarshal(o2.Body.Bytes(), &obs2)
	if obs1.ID != obs2.ID {
		t.Fatalf("duplicate (person, device, dedup_key) should return existing row: %s vs %s", obs1.ID, obs2.ID)
	}

	// Two manual readings at the exact same minute with NULL dedup_key MUST NOT be merged!
	m1 := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", tokenA, map[string]any{
		"metric_code":   "glucose",
		"metric_name":   "指尖血糖",
		"value_raw":     "6.1",
		"unit_raw":      "mmol/L",
		"source_device": "fingerstick_meter",
		"sampled_at":    "2026-10-19T08:00:00Z",
	}, nil)
	m2 := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/observations", tokenA, map[string]any{
		"metric_code":   "glucose",
		"metric_name":   "指尖血糖",
		"value_raw":     "6.3",
		"unit_raw":      "mmol/L",
		"source_device": "fingerstick_meter",
		"sampled_at":    "2026-10-19T08:00:00Z",
	}, nil)
	var mo1, mo2 records.Observation
	_ = json.Unmarshal(m1.Body.Bytes(), &mo1)
	_ = json.Unmarshal(m2.Body.Bytes(), &mo2)
	if mo1.ID == mo2.ID {
		t.Fatalf("two distinct manual readings in the same minute must NOT be merged")
	}

	// 5. Verify Overview returns 4-state body_regions, separated metric_series, and medication_markers!
	ovRec := env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/overview", tokenA, nil, nil)
	if ovRec.Code != http.StatusOK {
		t.Fatalf("GET overview = %d: %s", ovRec.Code, ovRec.Body.String())
	}
	var ov records.PersonOverview
	if err := json.Unmarshal(ovRec.Body.Bytes(), &ov); err != nil {
		t.Fatalf("decode overview: %v", err)
	}
	regionStatus := map[string]string{}
	for _, br := range ov.BodyRegions {
		regionStatus[br.RegionCode] = br.Status
	}
	if regionStatus["metabolic"] != "report_abnormal" {
		t.Fatalf("metabolic status = %q, want report_abnormal", regionStatus["metabolic"])
	}
	if regionStatus["thyroid"] != "follow_up_needed" {
		t.Fatalf("thyroid status = %q, want follow_up_needed", regionStatus["thyroid"])
	}
	if regionStatus["respiratory"] != "no_data" {
		t.Fatalf("respiratory status = %q, want no_data", regionStatus["respiratory"])
	}
	if len(ov.MetricSeries) != 4 {
		t.Fatalf("expected 4 separated metric_series (glucose mmol/L, glucose mg/dL, uric_acid μmol/L, uric_acid mg/dL), got %d", len(ov.MetricSeries))
	}
	hasPlanStart := false
	hasPlanStop := false
	for _, mk := range ov.MedicationMarkers {
		if mk.EventType == "plan_started" {
			hasPlanStart = true
		}
		if mk.EventType == "plan_stopped" {
			hasPlanStop = true
		}
	}
	if !hasPlanStart || !hasPlanStop {
		t.Fatalf("expected both plan_started and plan_stopped markers in overview, got %+v", ov.MedicationMarkers)
	}
}

func TestM1PerPersonZipExportBackupRestoreAndZeroPHILogs(t *testing.T) {
	ctx := context.Background()
	env := setupM1TestEnv(t, true)

	tokenA := env.login("lin_family", "DemoPass#2026")
	tokenB := env.login("zhou_isolated", "DemoPass#2026")
	tokenAdmin := env.login("ops_admin", "AdminPass#2026")

	// Create a clinical encounter with sensitive complaint text to verify it NEVER hits logs.
	const sensitiveComplaint = "SYNTHETIC_CLINICAL_COMPLAINT_MUST_NOT_LOG_4412"
	encRec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/encounters", tokenA, map[string]any{
		"title":           "复诊记录",
		"body_region":     "metabolic",
		"chief_complaint": sensitiveComplaint,
		"occurred_at":     "2026-10-20T09:00:00Z",
	}, map[string]string{"Idempotency-Key": "idem-enc-log-test"})
	if encRec.Code != http.StatusCreated {
		t.Fatalf("create encounter = %d: %s", encRec.Code, encRec.Body.String())
	}
	var createdEnc records.Encounter
	_ = json.Unmarshal(encRec.Body.Bytes(), &createdEnc)

	// Link completion of a follow-up to this encounter and an existing attachment.
	fuUpd := env.doJSON(http.MethodPatch, "/v1/persons/person_lin_mingyuan/follow-ups/fu_lin_thyroid_due", tokenA, map[string]any{
		"status":                  "completed",
		"completed_encounter_id":  createdEnc.ID,
		"completed_attachment_id": "att_lin_thyroid_ultrasound",
	}, nil)
	if fuUpd.Code != http.StatusOK {
		t.Fatalf("complete follow-up = %d: %s", fuUpd.Code, fuUpd.Body.String())
	}

	// 1. Per-person ZIP export isolation test.
	expRec := env.doJSON(http.MethodPost, "/v1/persons/person_lin_mingyuan/export", tokenA, map[string]any{}, nil)
	if expRec.Code != http.StatusOK {
		t.Fatalf("POST export = %d: %s", expRec.Code, expRec.Body.String())
	}
	if expRec.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("export Content-Type = %q, want application/zip", expRec.Header().Get("Content-Type"))
	}

	zr, err := zip.NewReader(bytes.NewReader(expRec.Body.Bytes()), int64(expRec.Body.Len()))
	if err != nil {
		t.Fatalf("open exported zip: %v", err)
	}
	files := map[string][]byte{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open zip entry %s: %v", f.Name, err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read zip entry %s: %v", f.Name, err)
		}
		files[f.Name] = data
	}

	var manifest records.ExportManifest
	if err := json.Unmarshal(files["manifest.json"], &manifest); err != nil {
		t.Fatalf("parse export manifest.json: %v", err)
	}
	if manifest.PersonID != "person_lin_mingyuan" || len(manifest.Attachments) == 0 {
		t.Fatalf("unexpected export manifest: %+v", manifest)
	}
	for _, att := range manifest.Attachments {
		raw, ok := files[att.ArchivePath]
		if !ok {
			t.Fatalf("missing exported attachment %s", att.ArchivePath)
		}
		sum := sha256.Sum256(raw)
		if hex.EncodeToString(sum[:]) != att.SHA256 {
			t.Fatalf("exported attachment %s sha256 mismatch", att.ArchivePath)
		}
	}
	recordsStr := string(files["records.json"])
	for _, forbiddenOther := range []string{"林小禾", "person_lin_xiaohe", "周启航", "person_zhou_qihang"} {
		if strings.Contains(recordsStr, forbiddenOther) {
			t.Fatalf("林明远 export leaked other person data %q", forbiddenOther)
		}
	}

	// 2. Consistent online backup -> clean empty-directory restore -> re-open healthd router & verify!
	backupDir := filepath.Join(t.TempDir(), "consistent-backup")
	if _, err := storage.BackupConsistent(ctx, env.db, env.attDir, backupDir); err != nil {
		t.Fatalf("BackupConsistent: %v", err)
	}

	restoreDir := filepath.Join(t.TempDir(), "clean-empty-restore")
	report, err := storage.RestoreToEmptyDir(ctx, backupDir, restoreDir, testAttachmentKey)
	if err != nil {
		t.Fatalf("RestoreToEmptyDir: %v", err)
	}
	if report.VerifiedAttachmentRows < 5 || report.ForeignKeyViolations != 0 {
		t.Fatalf("unexpected restore report: %+v", report)
	}

	// Open a fresh healthd stack on the restored directory!
	restoredDB, err := storage.OpenSQLite(ctx, report.RestoredDBPath)
	if err != nil {
		t.Fatalf("OpenSQLite(restored): %v", err)
	}
	defer func() { _ = restoredDB.Close() }()

	restoredAttStore, err := imports.NewFSAttachmentStore(report.RestoredAttachmentsDir, testAttachmentKey)
	if err != nil {
		t.Fatalf("NewFSAttachmentStore(restored): %v", err)
	}
	restoredAuth := auth.NewLocalAuthProviderWithSecret(restoredDB, testJWTSecret, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	restoredRouter := api.NewRouter(api.Dependencies{
		DB:        restoredDB,
		SQLDB:     restoredDB,
		Auth:      restoredAuth,
		LocalAuth: restoredAuth,
		Records:   records.NewStore(restoredDB, restoredAuth),
		Imports:   imports.NewImportService(restoredDB, restoredAuth, restoredAttStore),
		Compute:   compute.NewDisabledAdapter(),
		Logger:    slog.New(slog.NewJSONHandler(io.Discard, nil)),
	})

	// Verify restored /healthz == 200 OK.
	hz := httptest.NewRecorder()
	restoredRouter.ServeHTTP(hz, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if hz.Code != http.StatusOK {
		t.Fatalf("restored /healthz = %d, want 200", hz.Code)
	}

	// Verify Account A can download attachment and read restored follow-up -> encounter -> attachment links.
	reqAtt := httptest.NewRequest(http.MethodGet, "/v1/persons/person_lin_mingyuan/attachments/att_lin_thyroid_ultrasound", nil)
	reqAtt.Header.Set("Authorization", "Bearer "+tokenA)
	recAtt := httptest.NewRecorder()
	restoredRouter.ServeHTTP(recAtt, reqAtt)
	if recAtt.Code != http.StatusOK {
		t.Fatalf("restored attachment download = %d, want 200", recAtt.Code)
	}
	dlSum := sha256.Sum256(recAtt.Body.Bytes())
	if hex.EncodeToString(dlSum[:]) != recAtt.Header().Get("X-Attachment-SHA256") {
		t.Fatalf("restored attachment downloaded bytes SHA-256 mismatch")
	}

	reqFU := httptest.NewRequest(http.MethodGet, "/v1/persons/person_lin_mingyuan/follow-ups", nil)
	reqFU.Header.Set("Authorization", "Bearer "+tokenA)
	recFU := httptest.NewRecorder()
	restoredRouter.ServeHTTP(recFU, reqFU)
	if recFU.Code != http.StatusOK || !strings.Contains(recFU.Body.String(), createdEnc.ID) || !strings.Contains(recFU.Body.String(), "att_lin_thyroid_ultrasound") {
		t.Fatalf("restored follow-up missing completed encounter/attachment links: %s", recFU.Body.String())
	}

	// Verify Account B STILL gets 403 on restored instance!
	reqB := httptest.NewRequest(http.MethodGet, "/v1/persons/person_lin_mingyuan/timeline", nil)
	reqB.Header.Set("Authorization", "Bearer "+tokenB)
	recB := httptest.NewRecorder()
	restoredRouter.ServeHTTP(recB, reqB)
	if recB.Code != http.StatusForbidden {
		t.Fatalf("Account B on restored instance got %d, want 403", recB.Code)
	}

	// Also probe admin denial so its log line is checked for zero PHI.
	_ = env.doJSON(http.MethodGet, "/v1/persons/person_lin_mingyuan/timeline", tokenAdmin, nil, nil)

	// 3. Zero-PHI / zero-secret structured log assertion across the ENTIRE workflow!
	logs := env.logBuf.String()
	forbiddenSecretsAndPHI := []string{
		"林明远", "林小禾", "周启航", "林明渊",
		"DemoPass", "AdminPass",
		testJWTSecret, testAttachmentKey,
		tokenA, tokenB, tokenAdmin,
		sensitiveComplaint,
	}
	for _, needle := range forbiddenSecretsAndPHI {
		if strings.Contains(logs, needle) {
			t.Fatalf("structured log leaked forbidden PHI/secret %q!\nLogs:\n%s", needle, logs)
		}
	}
}
