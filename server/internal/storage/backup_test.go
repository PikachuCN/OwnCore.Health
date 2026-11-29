package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestBackupConsistentAndRestoreToEmptyDir(t *testing.T) {
	ctx := context.Background()
	srcDir := t.TempDir()
	dbPath := filepath.Join(srcDir, "health.db")
	attDir := filepath.Join(srcDir, "attachments")
	if err := EnsurePrivateDir(attDir); err != nil {
		t.Fatalf("EnsurePrivateDir: %v", err)
	}

	db, err := OpenSQLite(ctx, dbPath)
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	defer func() { _ = db.Close() }()

	if err := MigrateUp(ctx, db); err != nil {
		t.Fatalf("MigrateUp: %v", err)
	}

	const now = "2026-10-20T09:00:00Z"
	const attKey = "synthetic-test-attachment-key-2026"

	mustExec(t, ctx, db, `
		INSERT INTO accounts (id, username, display_name, password_hash, is_system_admin, status, created_at, updated_at)
		VALUES ('acc_a', 'lin_family', '林家庭', 'hash', 0, 'active', ?, ?)
	`, now, now)
	mustExec(t, ctx, db, `
		INSERT INTO persons (id, display_name, relation_label, biological_sex, is_minor, created_by_account_id, created_at, updated_at)
		VALUES ('person_lin_mingyuan', '林明远', '本人', 'male', 0, 'acc_a', ?, ?)
	`, now, now)
	mustExec(t, ctx, db, `
		INSERT INTO encounters (id, person_id, encounter_type, title, body_region, occurred_at, recorded_at, source_origin, confirmation_status, version, created_by_account_id, created_at, updated_at)
		VALUES ('enc_1', 'person_lin_mingyuan', 'outpatient', '内分泌复诊', 'metabolic', ?, ?, 'clinician_document', 'confirmed', 1, 'acc_a', ?, ?)
	`, now, now, now, now)

	// Store an encrypted attachment file on disk and insert matching DB row.
	plaintext := []byte("SYNTHETIC LAB REPORT PAYLOAD 2026-10-20")
	plainSum := sha256.Sum256(plaintext)
	plainSHA := hex.EncodeToString(plainSum[:])

	cipherBytes, err := EncryptAESGCM(attKey, plaintext)
	if err != nil {
		t.Fatalf("EncryptAESGCM: %v", err)
	}
	relPath := "person_lin_mingyuan/att_1.bin"
	fullAttPath := filepath.Join(attDir, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(fullAttPath), 0o700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if err := os.WriteFile(fullAttPath, cipherBytes, 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	mustExec(t, ctx, db, `
		INSERT INTO attachments (
			id, person_id, encounter_id, original_filename, mime_type, media_kind, size_bytes,
			sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
			uploaded_by_account_id, recorded_at, created_at, updated_at
		) VALUES (
			'att_1', 'person_lin_mingyuan', 'enc_1', 'lab_report.txt', 'text/plain', 'document', ?,
			?, ?, 'aes-256-gcm', 0, 1,
			'acc_a', ?, ?, ?
		)
	`, len(plaintext), plainSHA, relPath, now, now, now)

	mustExec(t, ctx, db, `
		INSERT INTO source_refs (id, person_id, attachment_id, target_entity_type, target_entity_id, attribution_role, page_number, created_at)
		VALUES ('sr_1', 'person_lin_mingyuan', 'att_1', 'encounter', 'enc_1', 'lab_report', 1, ?)
	`, now)
	mustExec(t, ctx, db, `
		INSERT INTO follow_ups (id, person_id, encounter_id, source_ref_id, completed_encounter_id, completed_attachment_id, title, body_region, due_date, date_source, status, occurred_at, recorded_at, confirmation_status, version, created_by_account_id, created_at, updated_at)
		VALUES ('fu_1', 'person_lin_mingyuan', 'enc_1', 'sr_1', 'enc_1', 'att_1', '复查空腹血糖', 'metabolic', '2026-11-20', 'doctor_explicit', 'completed', ?, ?, 'confirmed', 1, 'acc_a', ?, ?)
	`, now, now, now, now)

	backupDir := filepath.Join(t.TempDir(), "backup-out")
	manifest, err := BackupConsistent(ctx, db, attDir, backupDir)
	if err != nil {
		t.Fatalf("BackupConsistent: %v", err)
	}
	if manifest.Database.SHA256 == "" || len(manifest.Attachments) != 1 {
		t.Fatalf("unexpected manifest: %+v", manifest)
	}

	// Verify RestoreToEmptyDir rejects a non-empty target directory.
	nonEmptyDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(nonEmptyDir, "existing.txt"), []byte("nope"), 0o600); err != nil {
		t.Fatalf("write marker: %v", err)
	}
	if _, err := RestoreToEmptyDir(ctx, backupDir, nonEmptyDir, attKey); !errors.Is(err, ErrRestoreDirNotEmpty) {
		t.Fatalf("RestoreToEmptyDir(nonEmpty) err = %v, want ErrRestoreDirNotEmpty", err)
	}

	// Verify RestoreToEmptyDir rejects wrong decryption key.
	wrongKeyDir := filepath.Join(t.TempDir(), "restore-wrong-key")
	if _, err := RestoreToEmptyDir(ctx, backupDir, wrongKeyDir, "wrong-key"); !errors.Is(err, ErrIntegrityMismatch) {
		t.Fatalf("RestoreToEmptyDir(wrongKey) err = %v, want ErrIntegrityMismatch", err)
	}

	// Verify RestoreToEmptyDir succeeds on clean empty dir with right key.
	restoreDir := filepath.Join(t.TempDir(), "restore-clean")
	report, err := RestoreToEmptyDir(ctx, backupDir, restoreDir, attKey)
	if err != nil {
		t.Fatalf("RestoreToEmptyDir(clean) error: %v", err)
	}
	if report.VerifiedDiskFiles != 1 || report.VerifiedAttachmentRows != 1 || report.VerifiedFollowUpLinks != 1 || report.ForeignKeyViolations != 0 {
		t.Fatalf("unexpected restore report: %+v", report)
	}
}
