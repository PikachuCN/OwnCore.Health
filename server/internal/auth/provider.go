package auth

import (
	"context"
	"database/sql"
	"errors"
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

var (
	ErrUnauthenticated  = errors.New("unauthenticated request")
	ErrForbidden        = errors.New("access denied: missing valid grant")
	ErrGrantExpired     = errors.New("access denied: grant expired or not yet active")
	ErrGrantRevoked     = errors.New("access denied: grant revoked")
	ErrNotImplementedM0 = errors.New("local auth endpoints are not implemented in M0 scaffold")
	ErrOwnCoreUnready   = errors.New("OwnCore external auth provider is not connected yet")
)

// Principal represents the authenticated operator (Account != Person).
type Principal struct {
	AccountID   string
	Username    string
	DisplayName string
	AuthMode    string
	// IsSystemAdmin is strictly for ops/account lifecycle management.
	// It NEVER grants implicit access to adult medical records, attachments, or imports.
	IsSystemAdmin bool
}

// Grant binds an operator account to a specific Person archive with role, scope, and expiry bounds.
type Grant struct {
	ID                 string
	PersonID           string
	GranteeAccountID   string
	GrantedByAccountID string
	Role               Role
	Scopes             []string
	ValidFrom          *time.Time
	ExpiresAt          *time.Time
	RevokedAt          *time.Time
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
		if requiredScope == ScopeGrantsManage || requiredScope == ScopePersonDelete {
			return ErrForbidden
		}
		if requiredScope == ScopeRecordsRead || requiredScope == ScopeDoseWrite || requiredScope == ScopeCareWrite || requiredScope == ScopeSummaryRead {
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

// LocalAuthProvider is the M0 stub for standalone local authentication and Grant enforcement.
type LocalAuthProvider struct {
	db *sql.DB
}

// NewLocalAuthProvider constructs the standalone local AuthProvider stub.
func NewLocalAuthProvider(db *sql.DB) *LocalAuthProvider {
	return &LocalAuthProvider{db: db}
}

// Mode returns "local".
func (p *LocalAuthProvider) Mode() string {
	return "local"
}

// AuthenticateToken returns ErrUnauthenticated on empty tokens and ErrNotImplementedM0 in the M0 scaffold.
func (p *LocalAuthProvider) AuthenticateToken(_ context.Context, bearerToken string) (*Principal, error) {
	if strings.TrimSpace(bearerToken) == "" {
		return nil, ErrUnauthenticated
	}
	return nil, ErrNotImplementedM0
}

// AuthorizePerson denies by default in M0 until M1 login and Grant queries are implemented.
// Even when principal.IsSystemAdmin is true, implicit access to medical records is strictly forbidden.
func (p *LocalAuthProvider) AuthorizePerson(_ context.Context, principal *Principal, personID string, _ string) (*Grant, error) {
	if principal == nil || strings.TrimSpace(principal.AccountID) == "" {
		return nil, ErrUnauthenticated
	}
	if strings.TrimSpace(personID) == "" {
		return nil, ErrForbidden
	}
	return nil, ErrNotImplementedM0
}
