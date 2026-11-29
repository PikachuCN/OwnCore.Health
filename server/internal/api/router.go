package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/compute"
	"owncore.health/server/internal/imports"
	"owncore.health/server/internal/records"
)

const (
	ServiceName = "healthd"
	Version     = "0.2.0-m1"
)

// DBPinger checks SQLite liveness without exposing database internals.
type DBPinger interface {
	PingContext(ctx context.Context) error
}

// Dependencies supplies runtime services to the HTTP router.
type Dependencies struct {
	DB                   DBPinger
	SQLDB                *sql.DB
	Auth                 auth.AuthProvider
	LocalAuth            *auth.LocalAuthProvider
	Records              *records.Store
	Imports              *imports.ImportService
	Compute              compute.ComputeAdapter
	Logger               *slog.Logger
	SyntheticSeedEnabled bool
}

// HealthResponse is returned by GET /healthz.
type HealthResponse struct {
	Status string `json:"status"`
	DB     string `json:"db"`
}

// MetaResponse is returned by GET /v1/meta to communicate M1 readiness and unready external boundaries.
type MetaResponse struct {
	Service              string            `json:"service"`
	Version              string            `json:"version"`
	AuthMode             string            `json:"auth_mode"`
	ComputeEnabled       bool              `json:"compute_enabled"`
	ComputeProvider      string            `json:"compute_provider"`
	SyntheticSeedEnabled bool              `json:"synthetic_seed_enabled"`
	Capabilities         map[string]string `json:"capabilities"`
}

// ErrorResponse is the structured JSON error payload aligned with the Web client and OpenAPI contract.
type ErrorResponse struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"request_id,omitempty"`
}

type server struct {
	db                   *sql.DB
	pinger               DBPinger
	authProvider         auth.AuthProvider
	localAuth            *auth.LocalAuthProvider
	records              *records.Store
	imports              *imports.ImportService
	compute              compute.ComputeAdapter
	logger               *slog.Logger
	syntheticSeedEnabled bool
}

// NewRouter builds the M1 chi HTTP router with RequestID, Recoverer, PHI-free structured logging,
// local session authentication, strict server-side Grant enforcement, and Idempotency-Key protection.
func NewRouter(deps Dependencies) http.Handler {
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}

	sqlDB := deps.SQLDB
	if sqlDB == nil {
		if concrete, ok := deps.DB.(*sql.DB); ok {
			sqlDB = concrete
		}
	}

	localAuth := deps.LocalAuth
	authProvider := deps.Auth
	if localAuth == nil {
		if la, ok := authProvider.(*auth.LocalAuthProvider); ok {
			localAuth = la
		} else if authProvider == nil {
			localAuth = auth.NewLocalAuthProvider(sqlDB)
			authProvider = localAuth
		}
	}
	if authProvider == nil {
		authProvider = localAuth
	}

	computeAdapter := deps.Compute
	if computeAdapter == nil {
		computeAdapter = compute.NewDisabledAdapter()
	}

	recStore := deps.Records
	if recStore == nil && sqlDB != nil && localAuth != nil {
		recStore = records.NewStore(sqlDB, localAuth)
	}

	srv := &server{
		db:                   sqlDB,
		pinger:               deps.DB,
		authProvider:         authProvider,
		localAuth:            localAuth,
		records:              recStore,
		imports:              deps.Imports,
		compute:              computeAdapter,
		logger:               logger,
		syntheticSeedEnabled: deps.SyntheticSeedEnabled,
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.Recoverer)
	r.Use(sanitizedRequestLogger(logger))

	r.Get("/healthz", srv.handleHealthz)

	r.Route("/v1", func(v1 chi.Router) {
		v1.Get("/meta", srv.handleMeta)

		// Public local authentication & external unready contract.
		v1.Post("/auth/login", srv.handleLogin)
		v1.Post("/auth/owncore/exchange", srv.handleOwnCoreAuthUnready)

		// Authenticated endpoints.
		v1.Group(func(authed chi.Router) {
			authed.Use(srv.requireAuth)

			authed.Post("/auth/logout", srv.handleLogout)
			authed.Get("/auth/me", srv.handleMe)

			// Persons list & creation.
			authed.Get("/persons", srv.handleListPersons)
			authed.Post("/persons", srv.withIdempotency(false, srv.handleCreatePerson))

			// Import job lookup & confirmation (server-side person_id lookup + Grant enforcement!).
			authed.Get("/imports/{importId}", srv.handleGetImportJob)
			authed.Post("/imports/{importId}/confirm", srv.withIdempotency(false, srv.handleConfirmImportJob))

			// Person-scoped endpoints: every single handler enforces Grant for personId.
			authed.Route("/persons/{personId}", func(pr chi.Router) {
				pr.Get("/", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleGetPerson))
				pr.Get("/overview", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleGetOverview))
				pr.Get("/timeline", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleGetTimeline))
				pr.Post("/export", srv.requirePersonScope(auth.ScopeExportRead, srv.handleExportPerson))

				// Grants management (strictly owner / guardian).
				pr.Get("/grants", srv.requirePersonScope(auth.ScopeGrantsManage, srv.handleListGrants))
				pr.Post("/grants", srv.requirePersonScope(auth.ScopeGrantsManage, srv.withIdempotency(true, srv.handleCreateGrant)))
				pr.Delete("/grants/{grantId}", srv.requirePersonScope(auth.ScopeGrantsManage, srv.handleRevokeGrant))

				// Encounters.
				pr.Get("/encounters", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleListEncounters))
				pr.Post("/encounters", srv.requirePersonScope(auth.ScopeRecordsWrite, srv.withIdempotency(true, srv.handleCreateEncounter)))
				pr.Patch("/encounters/{encounterId}", srv.requirePersonScope(auth.ScopeRecordsWrite, srv.handleUpdateEncounter))

				// Imports & Private Attachments.
				pr.Get("/imports", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleListImports))
				pr.Post("/imports", srv.requireImportCreateScope(srv.withIdempotency(true, srv.handleCreateImport)))
				pr.Get("/attachments/{attachmentId}", srv.requirePersonScope(auth.ScopeRawAttachmentRead, srv.handleDownloadAttachment))

				// Follow-ups.
				pr.Get("/follow-ups", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleListFollowUps))
				pr.Post("/follow-ups", srv.requirePersonScope(auth.ScopeRecordsWrite, srv.withIdempotency(true, srv.handleCreateFollowUp)))
				pr.Patch("/follow-ups/{followUpId}", srv.requirePersonScope(auth.ScopeRecordsWrite, srv.handleUpdateFollowUp))

				// Observations (pulled forward to M1; caregiver may also record vitals via care:write).
				pr.Get("/observations", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleListObservations))
				pr.Post("/observations", srv.requirePersonScope(auth.ScopeCareWrite, srv.withIdempotency(true, srv.handleCreateObservation)))

				// Medication plans & dose events (pulled forward to M1).
				pr.Get("/medication-plans", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleListMedicationPlans))
				pr.Post("/medication-plans", srv.requirePersonScope(auth.ScopeRecordsWrite, srv.withIdempotency(true, srv.handleCreateMedicationPlan)))
				pr.Patch("/medication-plans/{planId}", srv.requirePersonScope(auth.ScopeRecordsWrite, srv.handleUpdateMedicationPlan))

				pr.Get("/dose-events", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handleListDoseEvents))
				pr.Post("/dose-events", srv.requirePersonScope(auth.ScopeDoseWrite, srv.withIdempotency(true, srv.handleCreateDoseEvent)))

				// M2 planned & external-unready endpoints.
				pr.Get("/care-goals", srv.requirePersonScope(auth.ScopeRecordsRead, srv.handlePlannedM2))
				pr.Post("/care-goals", srv.requirePersonScope(auth.ScopeCareWrite, srv.handlePlannedM2))
				pr.Patch("/care-goals/{goalId}", srv.requirePersonScope(auth.ScopeCareWrite, srv.handlePlannedM2))
				pr.Get("/summary", srv.requirePersonScope(auth.ScopeSummaryRead, srv.handlePlannedM2))
				pr.Post("/compute/assist", srv.requirePersonScope(auth.ScopeSummaryRead, srv.handleOwnCoreComputeUnready))
			})
		})

		// Unmatched /v1/* routes return structured 501 JSON.
		v1.HandleFunc("/*", func(w http.ResponseWriter, req *http.Request) {
			writeJSON(w, http.StatusNotImplemented, ErrorResponse{
				Code:      "not_implemented",
				Message:   "This endpoint is not implemented in the current release.",
				RequestID: middleware.GetReqID(req.Context()),
			})
		})
	})

	return r
}

// sanitizedRequestLogger logs ONLY non-sensitive HTTP metadata (request_id, method, path, status, duration_ms).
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

func writeError(w http.ResponseWriter, r *http.Request, status int, code string, message string) {
	writeJSON(w, status, ErrorResponse{
		Code:      code,
		Message:   message,
		RequestID: middleware.GetReqID(r.Context()),
	})
}
