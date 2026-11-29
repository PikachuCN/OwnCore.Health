package auth

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"owncore.health/server/internal/storage"
)

func TestEvaluateGrantEnforcesLeastPrivilegeAndNoSystemAdminBypass(t *testing.T) {
	now := time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC)
	past := now.Add(-1 * time.Hour)
	future := now.Add(24 * time.Hour)

	adminWithoutGrant := &Principal{
		AccountID:     "acc_ops_admin",
		Username:      "ops",
		IsSystemAdmin: true,
	}
	if err := EvaluateGrant(nil, adminWithoutGrant, "person_lin_mingyuan", ScopeRecordsRead, now); !errors.Is(err, ErrForbidden) {
		t.Fatalf("system_admin without Grant got err=%v, want ErrForbidden", err)
	}

	caregiverPrincipal := &Principal{AccountID: "acc_care"}
	caregiverGrant := &Grant{
		ID:               "g_care",
		PersonID:         "person_lin_xiaohe",
		GranteeAccountID: "acc_care",
		Role:             RoleCaregiver,
		ExpiresAt:        &future,
	}
	if err := EvaluateGrant(caregiverGrant, caregiverPrincipal, "person_lin_xiaohe", ScopeDoseWrite, now); err != nil {
		t.Fatalf("caregiver dose:write unexpected err: %v", err)
	}
	if err := EvaluateGrant(caregiverGrant, caregiverPrincipal, "person_lin_xiaohe", ScopeGrantsManage, now); !errors.Is(err, ErrForbidden) {
		t.Fatalf("caregiver grants:manage got err=%v, want ErrForbidden", err)
	}
	if err := EvaluateGrant(caregiverGrant, caregiverPrincipal, "person_lin_xiaohe", ScopePersonDelete, now); !errors.Is(err, ErrForbidden) {
		t.Fatalf("caregiver person:delete got err=%v, want ErrForbidden", err)
	}

	agentPrincipal := &Principal{AccountID: "acc_agent"}
	defaultAgentGrant := &Grant{
		ID:               "g_agent",
		PersonID:         "person_lin_mingyuan",
		GranteeAccountID: "acc_agent",
		Role:             RoleAgent,
		ExpiresAt:        &future,
	}
	if err := EvaluateGrant(defaultAgentGrant, agentPrincipal, "person_lin_mingyuan", ScopeSummaryRead, now); err != nil {
		t.Fatalf("agent default summary:read unexpected err: %v", err)
	}
	if err := EvaluateGrant(defaultAgentGrant, agentPrincipal, "person_lin_mingyuan", ScopeRawAttachmentRead, now); !errors.Is(err, ErrForbidden) {
		t.Fatalf("agent raw attachment without explicit scope got err=%v, want ErrForbidden", err)
	}

	revokedGrant := &Grant{
		ID:               "g_revoked",
		PersonID:         "person_lin_mingyuan",
		GranteeAccountID: "acc_agent",
		Role:             RoleAgent,
		RevokedAt:        &past,
	}
	if err := EvaluateGrant(revokedGrant, agentPrincipal, "person_lin_mingyuan", ScopeSummaryRead, now); !errors.Is(err, ErrGrantRevoked) {
		t.Fatalf("revoked grant got err=%v, want ErrGrantRevoked", err)
	}

	expiredGrant := &Grant{
		ID:               "g_expired",
		PersonID:         "person_lin_mingyuan",
		GranteeAccountID: "acc_agent",
		Role:             RoleViewer,
		ExpiresAt:        &past,
	}
	if err := EvaluateGrant(expiredGrant, agentPrincipal, "person_lin_mingyuan", ScopeRecordsRead, now); !errors.Is(err, ErrGrantExpired) {
		t.Fatalf("expired grant got err=%v, want ErrGrantExpired", err)
	}
}

func TestLocalAuthProviderLoginLogoutAndSystemAdminZeroImplicitAccess(t *testing.T) {
	ctx := context.Background()
	db, err := storage.OpenSQLite(ctx, filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	defer func() { _ = db.Close() }()
	if err := storage.MigrateUp(ctx, db); err != nil {
		t.Fatalf("MigrateUp: %v", err)
	}

	provider := NewLocalAuthProviderWithSecret(db, "unit-test-hmac-secret", nil)
	_, err = provider.CreateAccount(ctx, AccountInput{
		ID:            "acc_ops",
		Username:      "ops_admin",
		DisplayName:   "Ops Admin",
		Password:      "AdminPass#2026",
		IsSystemAdmin: true,
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}

	// Wrong password must fail.
	if _, err := provider.Login(ctx, "ops_admin", "WrongPassword", "req-1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("Login(wrong pw) err = %v, want ErrInvalidCredentials", err)
	}

	// Correct login succeeds and authenticates.
	res, err := provider.Login(ctx, "ops_admin", "AdminPass#2026", "req-2")
	if err != nil {
		t.Fatalf("Login(valid) error: %v", err)
	}
	principal, err := provider.AuthenticateToken(ctx, res.AccessToken)
	if err != nil {
		t.Fatalf("AuthenticateToken error: %v", err)
	}
	if !principal.IsSystemAdmin || principal.AccountID != "acc_ops" {
		t.Fatalf("unexpected principal: %+v", principal)
	}

	// system_admin has ZERO accessible persons and is denied by AuthorizePerson.
	ids, err := provider.ListAccessiblePersonIDs(ctx, principal.AccountID)
	if err != nil {
		t.Fatalf("ListAccessiblePersonIDs: %v", err)
	}
	if len(ids) != 0 {
		t.Fatalf("system_admin accessible persons = %v, want empty", ids)
	}
	if _, err := provider.AuthorizePerson(ctx, principal, "person_lin_mingyuan", ScopeRecordsRead); !errors.Is(err, ErrForbidden) {
		t.Fatalf("system_admin AuthorizePerson err = %v, want ErrForbidden", err)
	}

	// Logout immediately invalidates the Bearer token.
	if err := provider.Logout(ctx, res.AccessToken, "req-3"); err != nil {
		t.Fatalf("Logout error: %v", err)
	}
	if _, err := provider.AuthenticateToken(ctx, res.AccessToken); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("AuthenticateToken after Logout err = %v, want ErrUnauthenticated", err)
	}
}
