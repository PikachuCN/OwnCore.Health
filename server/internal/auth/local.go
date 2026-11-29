package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// AccountInput defines fields for creating a local operator account.
type AccountInput struct {
	ID            string
	Username      string
	DisplayName   string
	Password      string
	IsSystemAdmin bool
}

// AccountRecord represents a persisted local account (never includes password hash in JSON).
type AccountRecord struct {
	ID            string    `json:"id"`
	Username      string    `json:"username"`
	DisplayName   string    `json:"display_name"`
	IsSystemAdmin bool      `json:"is_system_admin"`
	Status        string    `json:"status"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// LoginResult is returned on successful local authentication.
type LoginResult struct {
	AccessToken string    `json:"access_token"`
	TokenType   string    `json:"token_type"`
	ExpiresAt   time.Time `json:"expires_at"`
	Account     Principal `json:"account"`
}

// AuditEntry carries strictly non-PHI audit trail metadata.
type AuditEntry struct {
	ActorAccountID string
	ActorRole      string
	PersonID       string
	Action         string
	ResourceType   string
	ResourceID     string
	Outcome        string // allowed | denied | error
	RequestID      string
	Metadata       map[string]any
}

// HashPassword computes a pure-Go bcrypt hash for a plaintext password.
func HashPassword(password string) (string, error) {
	if len(password) == 0 {
		return "", errors.New("password must not be empty")
	}
	hashed, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", fmt.Errorf("hash password: %w", err)
	}
	return string(hashed), nil
}

// VerifyPassword compares a bcrypt hash against a plaintext password.
func VerifyPassword(passwordHash string, password string) error {
	if passwordHash == "" || password == "" {
		return ErrInvalidCredentials
	}
	if err := bcrypt.CompareHashAndPassword([]byte(passwordHash), []byte(password)); err != nil {
		return ErrInvalidCredentials
	}
	return nil
}

// CreateAccount creates a local operator account with a bcrypt-hashed password.
func (p *LocalAuthProvider) CreateAccount(ctx context.Context, in AccountInput) (*AccountRecord, error) {
	if p.db == nil {
		return nil, errors.New("database not configured")
	}
	username := strings.TrimSpace(in.Username)
	if username == "" {
		return nil, errors.New("username must not be empty")
	}
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = username
	}
	pwHash, err := HashPassword(in.Password)
	if err != nil {
		return nil, err
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = newID("acc")
	}
	now := p.nowFn().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	adminInt := 0
	if in.IsSystemAdmin {
		adminInt = 1
	}

	_, err = p.db.ExecContext(ctx, `
		INSERT INTO accounts (id, username, display_name, password_hash, is_system_admin, status, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
	`, id, username, displayName, pwHash, adminInt, nowStr, nowStr)
	if err != nil {
		return nil, fmt.Errorf("insert account: %w", err)
	}

	return &AccountRecord{
		ID:            id,
		Username:      username,
		DisplayName:   displayName,
		IsSystemAdmin: in.IsSystemAdmin,
		Status:        "active",
		CreatedAt:     now,
		UpdatedAt:     now,
	}, nil
}

// Login verifies local credentials, issues a random 32-byte Bearer token, stores its HMAC-SHA256 hash
// in auth_sessions with 24h expiry, and writes a zero-PHI audit record.
func (p *LocalAuthProvider) Login(ctx context.Context, username string, password string, requestID string) (*LoginResult, error) {
	if p.db == nil {
		return nil, errors.New("database not configured")
	}
	trimmedUser := strings.TrimSpace(username)
	if trimmedUser == "" || password == "" {
		_ = p.WriteAudit(ctx, AuditEntry{
			Action:       "login",
			ResourceType: "auth_session",
			Outcome:      "denied",
			RequestID:    requestID,
			Metadata:     map[string]any{"reason": "missing_credentials"},
		})
		return nil, ErrInvalidCredentials
	}

	var (
		accountID     string
		dbUsername    string
		displayName   string
		passwordHash  string
		isSystemAdmin int
		status        string
	)
	err := p.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, password_hash, is_system_admin, status
		FROM accounts
		WHERE username = ?
	`, trimmedUser).Scan(&accountID, &dbUsername, &displayName, &passwordHash, &isSystemAdmin, &status)
	if err != nil {
		_ = p.WriteAudit(ctx, AuditEntry{
			Action:       "login",
			ResourceType: "auth_session",
			Outcome:      "denied",
			RequestID:    requestID,
			Metadata:     map[string]any{"reason": "invalid_credentials"},
		})
		return nil, ErrInvalidCredentials
	}

	if status != "active" || VerifyPassword(passwordHash, password) != nil {
		_ = p.WriteAudit(ctx, AuditEntry{
			ActorAccountID: accountID,
			Action:         "login",
			ResourceType:   "auth_session",
			Outcome:        "denied",
			RequestID:      requestID,
			Metadata:       map[string]any{"reason": "invalid_credentials_or_inactive"},
		})
		return nil, ErrInvalidCredentials
	}

	tokenBytes := make([]byte, 32)
	if _, err := rand.Read(tokenBytes); err != nil {
		return nil, fmt.Errorf("generate session token: %w", err)
	}
	rawToken := base64.RawURLEncoding.EncodeToString(tokenBytes)
	tokenHash := p.hashToken(rawToken)

	now := p.nowFn().UTC()
	expiresAt := now.Add(p.sessionTTL)
	sessionID := newID("sess")

	_, err = p.db.ExecContext(ctx, `
		INSERT INTO auth_sessions (id, account_id, token_hash, expires_at, revoked_at, created_at)
		VALUES (?, ?, ?, ?, NULL, ?)
	`, sessionID, accountID, tokenHash, expiresAt.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return nil, fmt.Errorf("create auth_session: %w", err)
	}

	_ = p.WriteAudit(ctx, AuditEntry{
		ActorAccountID: accountID,
		Action:         "login",
		ResourceType:   "auth_session",
		ResourceID:     sessionID,
		Outcome:        "allowed",
		RequestID:      requestID,
	})

	return &LoginResult{
		AccessToken: rawToken,
		TokenType:   "Bearer",
		ExpiresAt:   expiresAt,
		Account: Principal{
			AccountID:     accountID,
			Username:      dbUsername,
			DisplayName:   displayName,
			AuthMode:      p.Mode(),
			IsSystemAdmin: isSystemAdmin == 1,
		},
	}, nil
}

// Logout immediately revokes the session associated with bearerToken and records a zero-PHI audit event.
func (p *LocalAuthProvider) Logout(ctx context.Context, bearerToken string, requestID string) error {
	if p.db == nil || strings.TrimSpace(bearerToken) == "" {
		return ErrUnauthenticated
	}
	tokenHash := p.hashToken(strings.TrimSpace(bearerToken))

	var sessionID, accountID string
	var revokedAt sql.NullString
	err := p.db.QueryRowContext(ctx, `
		SELECT id, account_id, revoked_at
		FROM auth_sessions
		WHERE token_hash = ?
	`, tokenHash).Scan(&sessionID, &accountID, &revokedAt)
	if err != nil {
		return ErrUnauthenticated
	}
	if revokedAt.Valid {
		return ErrUnauthenticated
	}

	nowStr := p.nowFn().UTC().Format(time.RFC3339Nano)
	if _, err := p.db.ExecContext(ctx, `
		UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL
	`, nowStr, sessionID); err != nil {
		return fmt.Errorf("revoke auth_session: %w", err)
	}

	_ = p.WriteAudit(ctx, AuditEntry{
		ActorAccountID: accountID,
		Action:         "logout",
		ResourceType:   "auth_session",
		ResourceID:     sessionID,
		Outcome:        "allowed",
		RequestID:      requestID,
	})
	return nil
}

// AuthenticateToken validates an opaque Bearer token against auth_sessions joined with active accounts.
func (p *LocalAuthProvider) AuthenticateToken(ctx context.Context, bearerToken string) (*Principal, error) {
	trimmed := strings.TrimSpace(bearerToken)
	if trimmed == "" || p.db == nil {
		return nil, ErrUnauthenticated
	}
	tokenHash := p.hashToken(trimmed)

	var (
		expiresAtStr  string
		revokedAt     sql.NullString
		accountID     string
		username      string
		displayName   string
		isSystemAdmin int
		status        string
	)
	err := p.db.QueryRowContext(ctx, `
		SELECT s.expires_at, s.revoked_at, a.id, a.username, a.display_name, a.is_system_admin, a.status
		FROM auth_sessions s
		JOIN accounts a ON a.id = s.account_id
		WHERE s.token_hash = ?
	`, tokenHash).Scan(&expiresAtStr, &revokedAt, &accountID, &username, &displayName, &isSystemAdmin, &status)
	if err != nil {
		return nil, ErrUnauthenticated
	}
	if revokedAt.Valid || status != "active" {
		return nil, ErrUnauthenticated
	}
	expiresAt, err := parseTimestamp(expiresAtStr)
	if err != nil || !p.nowFn().UTC().Before(expiresAt) {
		return nil, ErrUnauthenticated
	}

	return &Principal{
		AccountID:     accountID,
		Username:      username,
		DisplayName:   displayName,
		AuthMode:      p.Mode(),
		IsSystemAdmin: isSystemAdmin == 1,
	}, nil
}

// AuthorizePerson verifies an active least-privilege Grant for (personID, principal.AccountID)
// satisfying requiredScope. system_admin has ZERO implicit access. Denied attempts are audited with ZERO PHI.
func (p *LocalAuthProvider) AuthorizePerson(ctx context.Context, principal *Principal, personID string, requiredScope string) (*Grant, error) {
	if principal == nil || strings.TrimSpace(principal.AccountID) == "" {
		return nil, ErrUnauthenticated
	}
	if p.db == nil || strings.TrimSpace(personID) == "" {
		return nil, ErrForbidden
	}

	grants, err := p.listGrantsForAccountAndPerson(ctx, principal.AccountID, personID)
	if err != nil {
		return nil, fmt.Errorf("query grants: %w", err)
	}

	now := p.nowFn().UTC()
	var denialErr error = ErrForbidden
	for i := range grants {
		g := grants[i]
		evalErr := EvaluateGrant(&g, principal, personID, requiredScope, now)
		if evalErr == nil {
			return &g, nil
		}
		if errors.Is(evalErr, ErrGrantRevoked) && errors.Is(denialErr, ErrForbidden) {
			denialErr = ErrGrantRevoked
		} else if errors.Is(evalErr, ErrGrantExpired) && errors.Is(denialErr, ErrForbidden) {
			denialErr = ErrGrantExpired
		}
	}

	// Write zero-PHI denial audit record.
	_ = p.WriteAudit(ctx, AuditEntry{
		ActorAccountID: principal.AccountID,
		PersonID:       personID,
		Action:         "authorize_person",
		ResourceType:   "person",
		ResourceID:     personID,
		Outcome:        "denied",
		Metadata: map[string]any{
			"required_scope":  requiredScope,
			"is_system_admin": principal.IsSystemAdmin,
			"reason":          denialErr.Error(),
		},
	})
	return nil, denialErr
}

// GetActiveGrant returns the highest-privilege active Grant for (accountID, personID), or nil if none exists.
func (p *LocalAuthProvider) GetActiveGrant(ctx context.Context, accountID string, personID string) (*Grant, error) {
	if p.db == nil || strings.TrimSpace(accountID) == "" || strings.TrimSpace(personID) == "" {
		return nil, nil
	}
	grants, err := p.listGrantsForAccountAndPerson(ctx, accountID, personID)
	if err != nil {
		return nil, err
	}
	now := p.nowFn().UTC()
	var best *Grant
	for i := range grants {
		g := grants[i]
		if !g.IsActive(now) {
			continue
		}
		if best == nil || roleRank(g.Role) > roleRank(best.Role) {
			cp := g
			best = &cp
		}
	}
	return best, nil
}

// ListAccessiblePersonIDs returns all distinct person_ids for which accountID holds at least one active Grant.
// Accounts with is_system_admin=1 and zero Grants receive an empty slice.
func (p *LocalAuthProvider) ListAccessiblePersonIDs(ctx context.Context, accountID string) ([]string, error) {
	if p.db == nil || strings.TrimSpace(accountID) == "" {
		return []string{}, nil
	}
	rows, err := p.db.QueryContext(ctx, `
		SELECT id, person_id, grantee_account_id, granted_by_account_id, role, scopes_json, valid_from, expires_at, revoked_at
		FROM grants
		WHERE grantee_account_id = ? AND revoked_at IS NULL
		ORDER BY created_at DESC
	`, accountID)
	if err != nil {
		return nil, fmt.Errorf("list accessible grants: %w", err)
	}
	defer func() { _ = rows.Close() }()

	now := p.nowFn().UTC()
	seen := make(map[string]struct{})
	ids := make([]string, 0)
	for rows.Next() {
		g, scanErr := scanGrantRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		if !g.IsActive(now) {
			continue
		}
		if _, ok := seen[g.PersonID]; !ok {
			seen[g.PersonID] = struct{}{}
			ids = append(ids, g.PersonID)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.Strings(ids)
	return ids, nil
}

// WriteAudit persists a strictly non-PHI audit trail record into the audits table.
func (p *LocalAuthProvider) WriteAudit(ctx context.Context, entry AuditEntry) error {
	if p.db == nil {
		return nil
	}
	var actorArg any
	if strings.TrimSpace(entry.ActorAccountID) != "" {
		actorArg = entry.ActorAccountID
	}
	var personArg any
	if strings.TrimSpace(entry.PersonID) != "" {
		// Only bind person_id FK when the person actually exists so probes with fake IDs still audit cleanly.
		var exists int
		if err := p.db.QueryRowContext(ctx, "SELECT 1 FROM persons WHERE id = ?", entry.PersonID).Scan(&exists); err == nil && exists == 1 {
			personArg = entry.PersonID
		}
	}
	outcome := entry.Outcome
	if outcome != "allowed" && outcome != "denied" && outcome != "error" {
		outcome = "error"
	}
	metaJSON := "{}"
	if len(entry.Metadata) > 0 {
		if b, err := json.Marshal(entry.Metadata); err == nil {
			metaJSON = string(b)
		}
	}
	_, err := p.db.ExecContext(ctx, `
		INSERT INTO audits (id, actor_account_id, actor_role, person_id, action, resource_type, resource_id, outcome, request_id, metadata_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, newID("aud"), actorArg, entry.ActorRole, personArg, entry.Action, entry.ResourceType, entry.ResourceID, outcome, entry.RequestID, metaJSON, p.nowFn().UTC().Format(time.RFC3339Nano))
	return err
}

func (p *LocalAuthProvider) listGrantsForAccountAndPerson(ctx context.Context, accountID string, personID string) ([]Grant, error) {
	rows, err := p.db.QueryContext(ctx, `
		SELECT id, person_id, grantee_account_id, granted_by_account_id, role, scopes_json, valid_from, expires_at, revoked_at
		FROM grants
		WHERE person_id = ? AND grantee_account_id = ?
		ORDER BY created_at DESC
	`, personID, accountID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var out []Grant
	for rows.Next() {
		g, scanErr := scanGrantRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanGrantRow(s rowScanner) (Grant, error) {
	var (
		g          Grant
		roleStr    string
		scopesJSON string
		validFrom  sql.NullString
		expiresAt  sql.NullString
		revokedAt  sql.NullString
	)
	if err := s.Scan(&g.ID, &g.PersonID, &g.GranteeAccountID, &g.GrantedByAccountID, &roleStr, &scopesJSON, &validFrom, &expiresAt, &revokedAt); err != nil {
		return Grant{}, err
	}
	g.Role = Role(roleStr)
	g.Scopes = []string{}
	if strings.TrimSpace(scopesJSON) != "" {
		_ = json.Unmarshal([]byte(scopesJSON), &g.Scopes)
	}
	if validFrom.Valid && strings.TrimSpace(validFrom.String) != "" {
		if t, err := parseTimestamp(validFrom.String); err == nil {
			g.ValidFrom = &t
		}
	}
	if expiresAt.Valid && strings.TrimSpace(expiresAt.String) != "" {
		if t, err := parseTimestamp(expiresAt.String); err == nil {
			g.ExpiresAt = &t
		}
	}
	if revokedAt.Valid && strings.TrimSpace(revokedAt.String) != "" {
		if t, err := parseTimestamp(revokedAt.String); err == nil {
			g.RevokedAt = &t
		}
	}
	return g, nil
}

func (p *LocalAuthProvider) hashToken(rawToken string) string {
	mac := hmac.New(sha256.New, p.secret)
	_, _ = mac.Write([]byte(rawToken))
	return hex.EncodeToString(mac.Sum(nil))
}

func roleRank(r Role) int {
	switch r {
	case RoleOwner:
		return 5
	case RoleGuardian:
		return 4
	case RoleCaregiver:
		return 3
	case RoleViewer:
		return 2
	case RoleAgent:
		return 1
	default:
		return 0
	}
}

func parseTimestamp(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid timestamp format")
}

func newID(prefix string) string {
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	return prefix + "_" + hex.EncodeToString(buf)
}
