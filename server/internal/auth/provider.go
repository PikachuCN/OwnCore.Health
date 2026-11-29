package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"
)

// Role defines the least-privilege authorization roles bound via the grants table.
type Role string

const (
	RoleOwner     Role = "owner"
	RoleGuardian  Role = "guardian"
	RoleCaregiver Role = "caregiver"
	RoleViewer    Role = "viewer"
	RoleAgent     Role = "agent"
)

// Valid reports whether r is one of the 5 approved Grant roles.
func (r Role) Valid() bool {
	switch r {
	case RoleOwner, RoleGuardian, RoleCaregiver, RoleViewer, RoleAgent:
		return true
	default:
		return false
	}
}

// Well-known authorization scopes for fine-grained grant evaluation.
const (
	ScopeRecordsRead       = "records:read"
	ScopeRecordsWrite      = "records:write"
	ScopeDoseWrite         = "dose:write"
	ScopeCareWrite         = "care:write"
	ScopeSummaryRead       = "summary:read"
	ScopeRawAttachmentRead = "attachment:raw_read"
	ScopeCandidateWrite    = "candidate:write"
	ScopeGrantsManage      = "grants:manage"
	ScopePersonDelete      = "person:delete"
	ScopeExportRead        = "export:read"
)

// DefaultScopesForRole returns the baseline least-privilege scopes assigned when scopes are omitted.
func DefaultScopesForRole(r Role) []string {
	switch r {
	case RoleOwner:
		return []string{
			ScopeRecordsRead, ScopeRecordsWrite, ScopeDoseWrite, ScopeCareWrite,
			ScopeSummaryRead, ScopeRawAttachmentRead, ScopeCandidateWrite,
			ScopeGrantsManage, ScopeExportRead, ScopePersonDelete,
		}
	case RoleGuardian:
		return []string{
			ScopeRecordsRead, ScopeRecordsWrite, ScopeDoseWrite, ScopeCareWrite,
			ScopeSummaryRead, ScopeRawAttachmentRead, ScopeCandidateWrite,
			ScopeGrantsManage, ScopeExportRead,
		}
	case RoleCaregiver:
		return []string{ScopeRecordsRead, ScopeDoseWrite, ScopeCareWrite, ScopeSummaryRead, ScopeRawAttachmentRead}
	case RoleViewer:
		return []string{ScopeRecordsRead, ScopeSummaryRead, ScopeRawAttachmentRead}
	case RoleAgent:
		return []string{ScopeSummaryRead}
	default:
		return []string{}
	}
}

var (
	ErrUnauthenticated    = errors.New("unauthenticated request")
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrForbidden          = errors.New("access denied: missing valid grant")
	ErrGrantExpired       = errors.New("access denied: grant expired or not yet active")
	ErrGrantRevoked       = errors.New("access denied: grant revoked")
	ErrNotImplementedM0   = errors.New("local auth endpoints are not implemented in M0 scaffold")
	ErrOwnCoreUnready     = errors.New("OwnCore external auth provider is not connected yet")
)

// Principal represents the authenticated operator (Account != Person).
type Principal struct {
	AccountID   string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	AuthMode    string `json:"auth_mode"`
	// IsSystemAdmin is strictly for ops/account lifecycle management.
	// It NEVER grants implicit access to adult medical records, attachments, or imports.
	IsSystemAdmin bool `json:"is_system_admin"`
}

// Grant binds an operator account to a specific Person archive with role, scope, and expiry bounds.
type Grant struct {
	ID                 string     `json:"id"`
	PersonID           string     `json:"person_id"`
	GranteeAccountID   string     `json:"grantee_account_id"`
	GrantedByAccountID string     `json:"granted_by_account_id"`
	Role               Role       `json:"role"`
	Scopes             []string   `json:"scopes"`
	ValidFrom          *time.Time `json:"valid_from,omitempty"`
	ExpiresAt          *time.Time `json:"expires_at,omitempty"`
	RevokedAt          *time.Time `json:"revoked_at,omitempty"`
}

// IsActive reports whether the grant is unrevoked and within its validity window at time now.
func (g Grant) IsActive(now time.Time) bool {
	if g.RevokedAt != nil {
		return false
	}
	if g.ValidFrom != nil && now.Before(*g.ValidFrom) {
		return false
	}
	if g.ExpiresAt != nil && !now.Before(*g.ExpiresAt) {
		return false
	}
	return true
}

// HasExplicitScope reports whether scope is explicitly listed in g.Scopes.
func (g Grant) HasExplicitScope(scope string) bool {
	return slices.Contains(g.Scopes, scope)
}

// EvaluateGrant verifies that a grant permits principal to perform requiredScope on personID.
// Notably, principal.IsSystemAdmin NEVER bypasses grant verification.
func EvaluateGrant(g *Grant, principal *Principal, personID string, requiredScope string, now time.Time) error {
	if principal == nil || strings.TrimSpace(principal.AccountID) == "" {
		return ErrUnauthenticated
	}
	if g == nil || !g.Role.Valid() {
		return ErrForbidden
	}
	if g.PersonID != personID || g.GranteeAccountID != principal.AccountID {
		return ErrForbidden
	}
	if g.RevokedAt != nil {
		return ErrGrantRevoked
	}
	if !g.IsActive(now) {
		return ErrGrantExpired
	}

	switch g.Role {
	case RoleOwner, RoleGuardian:
		return nil
	case RoleCaregiver:
		if requiredScope == ScopeGrantsManage || requiredScope == ScopePersonDelete || requiredScope == ScopeExportRead || requiredScope == ScopeRecordsWrite {
			return ErrForbidden
		}
		if requiredScope == ScopeRecordsRead || requiredScope == ScopeDoseWrite || requiredScope == ScopeCareWrite || requiredScope == ScopeSummaryRead || requiredScope == ScopeRawAttachmentRead {
			return nil
		}
		if g.HasExplicitScope(requiredScope) {
			return nil
		}
		return ErrForbidden
	case RoleViewer:
		if requiredScope == ScopeRecordsRead || requiredScope == ScopeSummaryRead {
			if len(g.Scopes) == 0 || g.HasExplicitScope(requiredScope) {
				return nil
			}
		}
		if requiredScope == ScopeRawAttachmentRead {
			if len(g.Scopes) == 0 || g.HasExplicitScope(ScopeRecordsRead) || g.HasExplicitScope(ScopeRawAttachmentRead) {
				return nil
			}
		}
		return ErrForbidden
	case RoleAgent:
		// Agent defaults strictly to confirmed summaries only; raw attachment read & candidate write require separate explicit scopes.
		if requiredScope == ScopeSummaryRead && (len(g.Scopes) == 0 || g.HasExplicitScope(ScopeSummaryRead)) {
			return nil
		}
		if (requiredScope == ScopeRawAttachmentRead || requiredScope == ScopeCandidateWrite) && g.HasExplicitScope(requiredScope) {
			return nil
		}
		return ErrForbidden
	default:
		return ErrForbidden
	}
}

// AuthProvider abstracts local authentication (M0/M1) and future OwnCore identity integration (M5).
type AuthProvider interface {
	Mode() string
	AuthenticateToken(ctx context.Context, bearerToken string) (*Principal, error)
	AuthorizePerson(ctx context.Context, principal *Principal, personID string, requiredScope string) (*Grant, error)
}

// LocalAuthProvider implements standalone local authentication, sessions, and Grant enforcement backed by SQLite.
type LocalAuthProvider struct {
	db         *sql.DB
	secret     []byte
	sessionTTL time.Duration
	nowFn      func() time.Time
	logger     *slog.Logger
}

// NewLocalAuthProvider constructs a LocalAuthProvider using an ephemeral secret if none is supplied.
func NewLocalAuthProvider(db *sql.DB) *LocalAuthProvider {
	return NewLocalAuthProviderWithSecret(db, "", nil)
}

// NewLocalAuthProviderWithSecret constructs a LocalAuthProvider with an explicit HMAC signing secret.
// When secret is empty (dev/test), it generates a cryptographically random ephemeral secret and logs
// jwt_secret_configured=false without ever logging secret bytes.
func NewLocalAuthProviderWithSecret(db *sql.DB, secret string, logger *slog.Logger) *LocalAuthProvider {
	var secretBytes []byte
	if strings.TrimSpace(secret) != "" {
		secretBytes = []byte(secret)
	} else {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		secretBytes = []byte(hex.EncodeToString(buf))
		if logger != nil {
			logger.Warn("using ephemeral session signing secret; set HEALTHD_JWT_SECRET in production", slog.Bool("jwt_secret_configured", false))
		}
	}
	return &LocalAuthProvider{
		db:         db,
		secret:     secretBytes,
		sessionTTL: 24 * time.Hour,
		nowFn:      func() time.Time { return time.Now().UTC() },
		logger:     logger,
	}
}

// Mode returns "local".
func (p *LocalAuthProvider) Mode() string {
	return "local"
}
