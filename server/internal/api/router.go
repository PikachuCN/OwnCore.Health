package api

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/compute"
)

const (
	ServiceName = "healthd"
	Version     = "0.1.0-m0"
)

// DBPinger checks SQLite liveness without exposing database internals.
type DBPinger interface {
	PingContext(ctx context.Context) error
}

// Dependencies supplies runtime services to the HTTP router.
type Dependencies struct {
	DB      DBPinger
	Auth    auth.AuthProvider
	Compute compute.ComputeAdapter
	Logger  *slog.Logger
}

// HealthResponse is returned by GET /healthz.
type HealthResponse struct {
	Status string `json:"status"`
	DB     string `json:"db"`
}

// MetaResponse is returned by GET /v1/meta to communicate M0 readiness and unready external boundaries.
type MetaResponse struct {
	Service         string            `json:"service"`
	Version         string            `json:"version"`
	AuthMode        string            `json:"auth_mode"`
	ComputeEnabled  bool              `json:"compute_enabled"`
	ComputeProvider string            `json:"compute_provider"`
	Capabilities    map[string]string `json:"capabilities"`
}

// ErrorResponse is the structured JSON error payload aligned with the Web client and OpenAPI contract.
type ErrorResponse struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"request_id,omitempty"`
}

// NewRouter builds the M0 chi HTTP router with RequestID, Recoverer, and PHI-free structured logging.
func NewRouter(deps Dependencies) http.Handler {
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}

	authProvider := deps.Auth
	if authProvider == nil {
		authProvider = auth.NewLocalAuthProvider(nil)
	}

	computeAdapter := deps.Compute
	if computeAdapter == nil {
		computeAdapter = compute.NewDisabledAdapter()
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.Recoverer)
	r.Use(sanitizedRequestLogger(logger))

	r.Get("/healthz", func(w http.ResponseWriter, req *http.Request) {
		if deps.DB == nil {
			writeJSON(w, http.StatusServiceUnavailable, HealthResponse{
				Status: "degraded",
				DB:     "unconfigured",
			})
			return
		}
		ctx, cancel := context.WithTimeout(req.Context(), 2*time.Second)
		defer cancel()

		if err := deps.DB.PingContext(ctx); err != nil {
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
	})

	r.Route("/v1", func(v1 chi.Router) {
		v1.Get("/meta", func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusOK, MetaResponse{
				Service:         ServiceName,
				Version:         Version,
				AuthMode:        authProvider.Mode(),
				ComputeEnabled:  computeAdapter.Enabled(),
				ComputeProvider: computeAdapter.Name(),
				Capabilities: map[string]string{
					"healthz":                    "m0-scaffold",
					"meta":                       "m0-scaffold",
					"sqlite_baseline_schema":     "m0-scaffold",
					"local_auth":                 "m1-planned",
					"persons_and_grants":         "m1-planned",
					"encounters_and_imports":     "m1-planned",
					"private_attachments":        "m1-planned",
					"follow_ups":                 "m1-planned",
					"observations":               "m2-planned",
					"medication_and_dose_events": "m2-planned",
					"care_goals":                 "m2-planned",
					"owncore_auth":               "external-unready",
					"owncore_compute":            "external-unready",
					"mobile_push":                "external-unready",
					"wechat_subscribe":           "external-unready",
				},
			})
		})

		// Planned /v1/* endpoints return structured 501 JSON in M0.
		v1.HandleFunc("/*", func(w http.ResponseWriter, req *http.Request) {
			writeJSON(w, http.StatusNotImplemented, ErrorResponse{
				Code:      "not_implemented_in_m0",
				Message:   "This endpoint is planned for a subsequent milestone and is not implemented in the M0 baseline scaffold.",
				RequestID: middleware.GetReqID(req.Context()),
			})
		})
	})

	return r
}

// sanitizedRequestLogger logs ONLY non-sensitive HTTP metadata (method, path, status, duration).
// It strictly omits query strings, headers, and request/response bodies to prevent PHI or secret leaks.
func sanitizedRequestLogger(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			reqID := middleware.GetReqID(r.Context())
			if reqID != "" {
				w.Header().Set("X-Request-Id", reqID)
			}
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)

			next.ServeHTTP(ww, r)

			status := ww.Status()
			if status == 0 {
				status = http.StatusOK
			}

			logger.Info(
				"http_request",
				slog.String("request_id", reqID),
				slog.String("method", r.Method),
				slog.String("path", r.URL.Path),
				slog.Int("status", status),
				slog.Int64("duration_ms", time.Since(start).Milliseconds()),
			)
		})
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
