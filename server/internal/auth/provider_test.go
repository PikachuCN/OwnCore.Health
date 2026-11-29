package auth

import (
	"errors"
	"testing"
	"time"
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
