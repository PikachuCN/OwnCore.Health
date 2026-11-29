package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/compute"
	"owncore.health/server/internal/storage"
)

type failingDBPinger struct{}

func (failingDBPinger) PingContext(context.Context) error {
	return errors.New("simulated database outage")
}

func TestHealthzOKAndDegraded(t *testing.T) {
	ctx := context.Background()
	db, err := storage.OpenSQLite(ctx, filepath.Join(t.TempDir(), "health.db"))
	if err != nil {
		t.Fatalf("OpenSQLite() error: %v", err)
	}
	defer func() { _ = db.Close() }()

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

	handler := NewRouter(Dependencies{
		DB:      db,
		Auth:    auth.NewLocalAuthProvider(db),
		Compute: compute.NewDisabledAdapter(),
		Logger:  logger,
	})

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /healthz status = %d, want 200", rec.Code)
	}
	var resp HealthResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode /healthz response: %v", err)
	}
	if resp.Status != "ok" || resp.DB != "ok" {
		t.Fatalf("GET /healthz body = %+v, want {Status:ok DB:ok}", resp)
	}

	degradedHandler := NewRouter(Dependencies{
		DB:     failingDBPinger{},
		Logger: logger,
	})
	rec2 := httptest.NewRecorder()
	degradedHandler.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec2.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET /healthz (degraded) status = %d, want 503", rec2.Code)
	}
}

func TestV1MetaCapabilitiesAndExternalUnreadyFlags(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

	handler := NewRouter(Dependencies{
		Auth:                 auth.NewLocalAuthProvider(nil),
		Compute:              compute.NewDisabledAdapter(),
		Logger:               logger,
		SyntheticSeedEnabled: true,
	})

	req := httptest.NewRequest(http.MethodGet, "/v1/meta", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /v1/meta status = %d, want 200", rec.Code)
	}

	var meta MetaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &meta); err != nil {
		t.Fatalf("decode /v1/meta response: %v", err)
	}
	if meta.Service != ServiceName {
		t.Fatalf("service = %q, want %q", meta.Service, ServiceName)
	}
	if meta.Version != "0.2.0-m1" {
		t.Fatalf("version = %q, want 0.2.0-m1", meta.Version)
	}
	if meta.AuthMode != "local" {
		t.Fatalf("auth_mode = %q, want local", meta.AuthMode)
	}
	if meta.ComputeEnabled {
		t.Fatalf("compute_enabled = true, want false by default")
	}
	if !meta.SyntheticSeedEnabled {
		t.Fatalf("synthetic_seed_enabled = false, want true")
	}
	if _, hasWechat := meta.Capabilities["wechat_subscribe"]; hasWechat {
		t.Fatalf("capabilities must NOT contain retired wechat_subscribe key")
	}

	wantCaps := map[string]string{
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
	}
	for key, want := range wantCaps {
		if got := meta.Capabilities[key]; got != want {
			t.Fatalf("capabilities[%q] = %q, want %q", key, got, want)
		}
	}
}

func TestSanitizedLoggingOmitsQueryBodyAndAuthHeader(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

	handler := NewRouter(Dependencies{
		Auth:    auth.NewLocalAuthProvider(nil),
		Compute: compute.NewDisabledAdapter(),
		Logger:  logger,
	})

	req := httptest.NewRequest(http.MethodPost, "/v1/persons/person_lin_mingyuan/imports?patient_name=SENSITIVE_PHI&glucose=19.8", strings.NewReader(`{"note":"SENSITIVE_BODY"}`))
	req.Header.Set("Authorization", "Bearer SUPER_SECRET_TOKEN")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated POST /v1/persons/.../imports status = %d, want 401", rec.Code)
	}

	var resp ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode 401 response: %v", err)
	}
	if resp.RequestID == "" {
		t.Fatalf("expected non-empty request_id in error response")
	}
	if rec.Header().Get("X-Request-Id") != resp.RequestID {
		t.Fatalf("X-Request-Id header = %q, want %q", rec.Header().Get("X-Request-Id"), resp.RequestID)
	}

	logOutput := logBuf.String()
	for _, forbidden := range []string{"SENSITIVE_PHI", "SENSITIVE_BODY", "SUPER_SECRET_TOKEN", "glucose=19.8"} {
		if strings.Contains(logOutput, forbidden) {
			t.Fatalf("structured log leaked forbidden value %q: %s", forbidden, logOutput)
		}
	}
	if !strings.Contains(logOutput, `"/v1/persons/person_lin_mingyuan/imports"`) {
		t.Fatalf("structured log missing sanitized path: %s", logOutput)
	}
}
