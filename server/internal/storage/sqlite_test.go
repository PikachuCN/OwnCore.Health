package storage

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

var expectedBaselineTables = []string{
	"accounts",
	"auth_sessions",
	"persons",
	"grants",
	"encounters",
	"attachments",
	"import_jobs",
	"source_refs",
	"observations",
	"conditions",
	"medication_plans",
	"dose_events",
	"follow_ups",
	"care_goals",
	"revisions",
	"audits",
	"idempotency_keys",
}

func TestOpenSQLiteMigrationsAndPerPersonAttachmentIsolation(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "nested", "health.db")

	db, err := OpenSQLite(ctx, dbPath)
	if err != nil {
		t.Fatalf("OpenSQLite() error: %v", err)
	}
	defer func() {
		if closeErr := db.Close(); closeErr != nil {
			t.Errorf("db.Close() error: %v", closeErr)
		}
	}()

	// 1. Verify PRAGMA foreign_keys == 1 and journal_mode == wal.
	var fk int
	if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys;").Scan(&fk); err != nil {
		t.Fatalf("query PRAGMA foreign_keys: %v", err)
	}
	if fk != 1 {
		t.Fatalf("PRAGMA foreign_keys = %d, want 1", fk)
	}

	var journalMode string
	if err := db.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&journalMode); err != nil {
		t.Fatalf("query PRAGMA journal_mode: %v", err)
	}
	if !strings.EqualFold(journalMode, "wal") {
		t.Fatalf("PRAGMA journal_mode = %q, want wal", journalMode)
	}

	// 2. MigrateUp and verify all 16 core tables exist.
	if err := MigrateUp(ctx, db); err != nil {
		t.Fatalf("MigrateUp() initial error: %v", err)
	}
	assertTablesExist(t, ctx, db, expectedBaselineTables, true)

	// 3. Rollback drill: MigrateDown to version 0 and verify core tables are removed.
	if err := MigrateDown(ctx, db); err != nil {
		t.Fatalf("MigrateDown() error: %v", err)
	}
	assertTablesExist(t, ctx, db, expectedBaselineTables, false)

	// 4. Re-MigrateUp cleanly after rollback.
	if err := MigrateUp(ctx, db); err != nil {
		t.Fatalf("MigrateUp() after rollback error: %v", err)
	}
	assertTablesExist(t, ctx, db, expectedBaselineTables, true)

	// 5. Verify per-person attachment uniqueness allows two different person_ids
	// to store the exact same sha256 (proving no cross-person dedup collision),
	// while still rejecting a duplicate sha256 for the SAME person_id.
	const now = "2026-10-18T08:00:00Z"
	const sharedSHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

	mustExec(t, ctx, db, `
		INSERT INTO accounts (id, username, display_name, password_hash, is_system_admin, status, created_at, updated_at)
		VALUES ('acc_a', 'account_a', 'Synthetic Account A', '', 0, 'active', ?, ?),
		       ('acc_b', 'account_b', 'Synthetic Account B', '', 0, 'active', ?, ?)
	`, now, now, now, now)

	mustExec(t, ctx, db, `
		INSERT INTO persons (id, display_name, relation_label, biological_sex, is_minor, created_by_account_id, created_at, updated_at)
		VALUES ('person_lin_mingyuan', '林明远', '本人', 'male', 0, 'acc_a', ?, ?),
		       ('person_zhou_qihang', '周启航', '本人', 'male', 0, 'acc_b', ?, ?)
	`, now, now, now, now)

	mustExec(t, ctx, db, `
		INSERT INTO attachments (
			id, person_id, original_filename, mime_type, media_kind, size_bytes,
			sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
			uploaded_by_account_id, recorded_at, created_at, updated_at
		) VALUES (
			'att_1', 'person_lin_mingyuan', 'lab_report.pdf', 'application/pdf', 'pdf', 1024,
			?, 'person_lin_mingyuan/att_1.pdf', 'none', 0, 1,
			'acc_a', ?, ?, ?
		)
	`, sharedSHA256, now, now, now)

	// Different person_id with identical sha256 MUST succeed.
	mustExec(t, ctx, db, `
		INSERT INTO attachments (
			id, person_id, original_filename, mime_type, media_kind, size_bytes,
			sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
			uploaded_by_account_id, recorded_at, created_at, updated_at
		) VALUES (
			'att_2', 'person_zhou_qihang', 'same_template.pdf', 'application/pdf', 'pdf', 1024,
			?, 'person_zhou_qihang/att_2.pdf', 'none', 0, 1,
			'acc_b', ?, ?, ?
		)
	`, sharedSHA256, now, now, now)

	// Same person_id with identical sha256 MUST fail due to UNIQUE(person_id, sha256).
	_, dupErr := db.ExecContext(ctx, `
		INSERT INTO attachments (
			id, person_id, original_filename, mime_type, media_kind, size_bytes,
			sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
			uploaded_by_account_id, recorded_at, created_at, updated_at
		) VALUES (
			'att_3', 'person_lin_mingyuan', 'lab_report_copy.pdf', 'application/pdf', 'pdf', 1024,
			?, 'person_lin_mingyuan/att_3.pdf', 'none', 0, 1,
			'acc_a', ?, ?, ?
		)
	`, sharedSHA256, now, now, now)
	if dupErr == nil {
		t.Fatalf("expected UNIQUE(person_id, sha256) violation for duplicate attachment under same person_id")
	}

	// 6. Verify observations partial unique index allows multiple NULL dedup_key rows
	// (e.g. manual readings in same minute) while deduplicating matching (person_id, source_device, dedup_key).
	mustExec(t, ctx, db, `
		INSERT INTO observations (
			id, person_id, category, metric_code, metric_name, body_region,
			value_raw, unit_raw, sampled_at, sampled_tz, source_device, context_tag,
			dedup_key, occurred_at, recorded_at, confirmation_status,
			created_by_account_id, created_at, updated_at
		) VALUES
		('obs_1', 'person_lin_mingyuan', 'metabolic', 'glucose', '空腹血糖', 'metabolic',
		 '6.1', 'mmol/L', ?, '+08:00', 'manual', 'fasting', NULL, ?, ?, 'confirmed', 'acc_a', ?, ?),
		('obs_2', 'person_lin_mingyuan', 'metabolic', 'glucose', '空腹血糖', 'metabolic',
		 '6.2', 'mmol/L', ?, '+08:00', 'manual', 'fasting', NULL, ?, ?, 'confirmed', 'acc_a', ?, ?),
		('obs_3', 'person_lin_mingyuan', 'metabolic', 'glucose', '动态血糖', 'metabolic',
		 '112', 'mg/dL', ?, '+08:00', 'cgm_a', 'unknown', 'rec-001', ?, ?, 'confirmed', 'acc_a', ?, ?)
	`, now, now, now, now, now, now, now, now, now, now, now, now, now, now, now)

	_, obsDupErr := db.ExecContext(ctx, `
		INSERT INTO observations (
			id, person_id, category, metric_code, metric_name, body_region,
			value_raw, unit_raw, sampled_at, sampled_tz, source_device, context_tag,
			dedup_key, occurred_at, recorded_at, confirmation_status,
			created_by_account_id, created_at, updated_at
		) VALUES
		('obs_4', 'person_lin_mingyuan', 'metabolic', 'glucose', '动态血糖', 'metabolic',
		 '112', 'mg/dL', ?, '+08:00', 'cgm_a', 'unknown', 'rec-001', ?, ?, 'confirmed', 'acc_a', ?, ?)
	`, now, now, now, now, now)
	if obsDupErr == nil {
		t.Fatalf("expected partial UNIQUE(person_id, source_device, dedup_key) violation for duplicate device reading")
	}
}

func assertTablesExist(t *testing.T, ctx context.Context, db *sql.DB, tables []string, wantExist bool) {
	t.Helper()
	for _, table := range tables {
		var name string
		err := db.QueryRowContext(
			ctx,
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
			table,
		).Scan(&name)
		if wantExist && err != nil {
			t.Fatalf("expected table %q to exist, query error: %v", table, err)
		}
		if !wantExist && err != sql.ErrNoRows {
			t.Fatalf("expected table %q to be dropped, got err=%v name=%q", table, err, name)
		}
	}
}

func mustExec(t *testing.T, ctx context.Context, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(ctx, query, args...); err != nil {
		t.Fatalf("exec failed: %v\nquery: %s", err, query)
	}
}
