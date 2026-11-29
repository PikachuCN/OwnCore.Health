package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

var (
	// ErrRestoreDirNotEmpty prevents overwriting an existing non-empty data directory during restore verification.
	ErrRestoreDirNotEmpty = errors.New("restore target directory must be empty")
	// ErrIntegrityMismatch indicates SHA-256, FK, or referential integrity verification failed on restore.
	ErrIntegrityMismatch = errors.New("backup/restore integrity verification failed")
)

// BackupFileDigest describes one backed-up file and its SHA-256 digest on disk.
type BackupFileDigest struct {
	RelPath   string `json:"rel_path"`
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"size_bytes"`
}

// BackupManifest records the consistent SQLite snapshot and private attachment file checksums.
type BackupManifest struct {
	SchemaVersion string             `json:"schema_version"`
	CreatedAt     time.Time          `json:"created_at"`
	Database      BackupFileDigest   `json:"database"`
	Attachments   []BackupFileDigest `json:"attachments"`
}

// RestoreReport summarizes post-restore integrity verification results.
type RestoreReport struct {
	RestoredDBPath           string `json:"restored_db_path"`
	RestoredAttachmentsDir   string `json:"restored_attachments_dir"`
	VerifiedDiskFiles        int    `json:"verified_disk_files"`
	VerifiedAttachmentRows   int    `json:"verified_attachment_rows"`
	VerifiedFollowUpLinks    int    `json:"verified_follow_up_links"`
	ForeignKeyViolations     int    `json:"foreign_key_violations"`
	DatabaseSHA256           string `json:"database_sha256"`
	ManifestAttachmentCounts int    `json:"manifest_attachment_count"`
}

// BackupConsistent creates a transactionally consistent SQLite snapshot via VACUUM INTO,
// copies all private attachment files preserving relative paths, computes SHA-256 digests,
// and writes backup_manifest.json into outDir.
func BackupConsistent(ctx context.Context, db *sql.DB, attachmentsDir string, outDir string) (*BackupManifest, error) {
	if db == nil {
		return nil, errors.New("database handle is nil")
	}
	if strings.TrimSpace(outDir) == "" {
		return nil, errors.New("backup output directory must not be empty")
	}
	absOut, err := filepath.Abs(outDir)
	if err != nil {
		return nil, fmt.Errorf("resolve backup output directory: %w", err)
	}
	if err := os.MkdirAll(absOut, 0o700); err != nil {
		return nil, fmt.Errorf("create backup output directory: %w", err)
	}

	dbOutPath := filepath.Join(absOut, "health.db")
	// Remove pre-existing snapshot file in target dir if any so VACUUM INTO succeeds cleanly.
	if _, err := os.Stat(dbOutPath); err == nil {
		if err := os.Remove(dbOutPath); err != nil {
			return nil, fmt.Errorf("remove existing backup db: %w", err)
		}
	}

	// VACUUM INTO requires a literal/parameterized path; modernc.org/sqlite supports parameter binding or escaped literal.
	// Use single-quote escaped path to ensure full compatibility across SQLite builds.
	escapedPath := strings.ReplaceAll(filepath.ToSlash(dbOutPath), "'", "''")
	if _, err := db.ExecContext(ctx, fmt.Sprintf("VACUUM INTO '%s'", escapedPath)); err != nil {
		return nil, fmt.Errorf("sqlite VACUUM INTO backup: %w", err)
	}

	dbSHA, dbSize, err := sha256File(dbOutPath)
	if err != nil {
		return nil, fmt.Errorf("hash backup database: %w", err)
	}

	attOutDir := filepath.Join(absOut, "attachments")
	if err := os.MkdirAll(attOutDir, 0o700); err != nil {
		return nil, fmt.Errorf("create backup attachments directory: %w", err)
	}

	attDigests := make([]BackupFileDigest, 0)
	if strings.TrimSpace(attachmentsDir) != "" {
		if info, statErr := os.Stat(attachmentsDir); statErr == nil && info.IsDir() {
			err = filepath.WalkDir(attachmentsDir, func(path string, d fs.DirEntry, walkErr error) error {
				if walkErr != nil {
					return walkErr
				}
				if d.IsDir() {
					return nil
				}
				rel, err := filepath.Rel(attachmentsDir, path)
				if err != nil {
					return err
				}
				relSlash := filepath.ToSlash(rel)
				dst := filepath.Join(attOutDir, filepath.FromSlash(relSlash))
				if err := copyFilePrivate(path, dst); err != nil {
					return err
				}
				sum, size, err := sha256File(dst)
				if err != nil {
					return err
				}
				attDigests = append(attDigests, BackupFileDigest{
					RelPath:   relSlash,
					SHA256:    sum,
					SizeBytes: size,
				})
				return nil
			})
			if err != nil {
				return nil, fmt.Errorf("copy attachments to backup: %w", err)
			}
		}
	}

	sort.Slice(attDigests, func(i, j int) bool {
		return attDigests[i].RelPath < attDigests[j].RelPath
	})

	manifest := &BackupManifest{
		SchemaVersion: "1.0.0",
		CreatedAt:     time.Now().UTC(),
		Database: BackupFileDigest{
			RelPath:   "health.db",
			SHA256:    dbSHA,
			SizeBytes: dbSize,
		},
		Attachments: attDigests,
	}

	rawManifest, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("marshal backup manifest: %w", err)
	}
	if err := os.WriteFile(filepath.Join(absOut, "backup_manifest.json"), rawManifest, 0o600); err != nil {
		return nil, fmt.Errorf("write backup manifest: %w", err)
	}

	return manifest, nil
}

// RestoreToEmptyDir restores a consistent backup into a strictly empty directory,
// verifies SHA-256 digests of health.db and every attachment file against backup_manifest.json,
// opens SQLite, runs PRAGMA foreign_key_check, verifies every non-deleted attachments row exists on disk
// with matching plaintext SHA-256, and verifies FollowUp -> SourceRef / Encounter / Attachment links.
func RestoreToEmptyDir(ctx context.Context, backupDir string, restoreDir string, attachmentKey string) (*RestoreReport, error) {
	if strings.TrimSpace(backupDir) == "" || strings.TrimSpace(restoreDir) == "" {
		return nil, errors.New("backupDir and restoreDir must not be empty")
	}
	absBackup, err := filepath.Abs(backupDir)
	if err != nil {
		return nil, fmt.Errorf("resolve backupDir: %w", err)
	}
	absRestore, err := filepath.Abs(restoreDir)
	if err != nil {
		return nil, fmt.Errorf("resolve restoreDir: %w", err)
	}

	// Enforce restore target is non-existent or strictly empty.
	if info, statErr := os.Stat(absRestore); statErr == nil {
		if !info.IsDir() {
			return nil, fmt.Errorf("%w: target path exists and is not a directory", ErrRestoreDirNotEmpty)
		}
		entries, readErr := os.ReadDir(absRestore)
		if readErr != nil {
			return nil, fmt.Errorf("read restoreDir: %w", readErr)
		}
		if len(entries) > 0 {
			return nil, fmt.Errorf("%w: %d existing entries found", ErrRestoreDirNotEmpty, len(entries))
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return nil, fmt.Errorf("stat restoreDir: %w", statErr)
	}

	manifestRaw, err := os.ReadFile(filepath.Join(absBackup, "backup_manifest.json"))
	if err != nil {
		return nil, fmt.Errorf("read backup_manifest.json: %w", err)
	}
	var manifest BackupManifest
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		return nil, fmt.Errorf("parse backup_manifest.json: %w", err)
	}

	if err := os.MkdirAll(absRestore, 0o700); err != nil {
		return nil, fmt.Errorf("create restoreDir: %w", err)
	}
	restoredDBPath := filepath.Join(absRestore, "health.db")
	restoredAttDir := filepath.Join(absRestore, "attachments")
	if err := os.MkdirAll(restoredAttDir, 0o700); err != nil {
		return nil, fmt.Errorf("create restored attachments dir: %w", err)
	}

	// 1. Copy & verify SQLite database file against manifest.
	if err := copyFilePrivate(filepath.Join(absBackup, "health.db"), restoredDBPath); err != nil {
		return nil, fmt.Errorf("copy backup health.db: %w", err)
	}
	gotDBSHA, gotDBSize, err := sha256File(restoredDBPath)
	if err != nil {
		return nil, fmt.Errorf("hash restored health.db: %w", err)
	}
	if gotDBSHA != manifest.Database.SHA256 || gotDBSize != manifest.Database.SizeBytes {
		return nil, fmt.Errorf("%w: database digest mismatch", ErrIntegrityMismatch)
	}

	// 2. Copy & verify all manifest attachment files on disk.
	verifiedDisk := 0
	for _, entry := range manifest.Attachments {
		cleanRel, err := sanitizeRelPath(entry.RelPath)
		if err != nil {
			return nil, fmt.Errorf("%w: unsafe attachment path %q", ErrIntegrityMismatch, entry.RelPath)
		}
		src := filepath.Join(absBackup, "attachments", filepath.FromSlash(cleanRel))
		dst := filepath.Join(restoredAttDir, filepath.FromSlash(cleanRel))
		if err := copyFilePrivate(src, dst); err != nil {
			return nil, fmt.Errorf("copy backup attachment %q: %w", cleanRel, err)
		}
		gotSHA, gotSize, err := sha256File(dst)
		if err != nil {
			return nil, fmt.Errorf("hash restored attachment %q: %w", cleanRel, err)
		}
		if gotSHA != entry.SHA256 || gotSize != entry.SizeBytes {
			return nil, fmt.Errorf("%w: attachment %q disk sha256 mismatch", ErrIntegrityMismatch, cleanRel)
		}
		verifiedDisk++
	}

	// 3. Open restored SQLite DB and verify FK integrity, attachment plaintext SHA-256s, and FollowUp links.
	db, err := OpenSQLite(ctx, restoredDBPath)
	if err != nil {
		return nil, fmt.Errorf("open restored sqlite: %w", err)
	}
	defer func() { _ = db.Close() }()

	// PRAGMA foreign_key_check must return 0 rows.
	fkRows, err := db.QueryContext(ctx, "PRAGMA foreign_key_check;")
	if err != nil {
		return nil, fmt.Errorf("run PRAGMA foreign_key_check: %w", err)
	}
	fkViolations := 0
	for fkRows.Next() {
		var tbl, parent string
		var rowid, fkid sql.NullInt64
		_ = fkRows.Scan(&tbl, &rowid, &parent, &fkid)
		fkViolations++
	}
	_ = fkRows.Close()
	if fkViolations > 0 {
		return nil, fmt.Errorf("%w: %d foreign key violations in restored database", ErrIntegrityMismatch, fkViolations)
	}

	// Verify every non-deleted attachments row matches on-disk plaintext SHA-256.
	attRows, err := db.QueryContext(ctx, `
		SELECT id, person_id, storage_rel_path, sha256, encryption_scheme
		FROM attachments
		WHERE deleted_at IS NULL
	`)
	if err != nil {
		return nil, fmt.Errorf("query restored attachments: %w", err)
	}
	type attRow struct {
		id               string
		personID         string
		storageRelPath   string
		sha256           string
		encryptionScheme string
	}
	var dbAtts []attRow
	for attRows.Next() {
		var r attRow
		if err := attRows.Scan(&r.id, &r.personID, &r.storageRelPath, &r.sha256, &r.encryptionScheme); err != nil {
			_ = attRows.Close()
			return nil, fmt.Errorf("scan restored attachment row: %w", err)
		}
		dbAtts = append(dbAtts, r)
	}
	if err := attRows.Err(); err != nil {
		_ = attRows.Close()
		return nil, err
	}
	_ = attRows.Close()

	for _, r := range dbAtts {
		cleanRel, err := sanitizeRelPath(r.storageRelPath)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid storage_rel_path for attachment %s", ErrIntegrityMismatch, r.id)
		}
		diskPath := filepath.Join(restoredAttDir, filepath.FromSlash(cleanRel))
		rawBytes, err := os.ReadFile(diskPath)
		if err != nil {
			return nil, fmt.Errorf("%w: missing restored attachment file for %s: %v", ErrIntegrityMismatch, r.id, err)
		}
		plaintext := rawBytes
		if r.encryptionScheme == EncryptionSchemeAES256GCM {
			plaintext, err = DecryptAESGCM(attachmentKey, rawBytes)
			if err != nil {
				return nil, fmt.Errorf("%w: decrypt attachment %s failed: %v", ErrIntegrityMismatch, r.id, err)
			}
		}
		sum := sha256.Sum256(plaintext)
		gotPlainSHA := hex.EncodeToString(sum[:])
		if gotPlainSHA != r.sha256 {
			return nil, fmt.Errorf("%w: plaintext sha256 mismatch for attachment %s", ErrIntegrityMismatch, r.id)
		}
	}

	// Verify FollowUp -> SourceRef / Encounter / CompletedEncounter / CompletedAttachment links belong to same person_id.
	fuRows, err := db.QueryContext(ctx, `
		SELECT id, person_id, encounter_id, source_ref_id, completed_encounter_id, completed_attachment_id
		FROM follow_ups
	`)
	if err != nil {
		return nil, fmt.Errorf("query restored follow_ups: %w", err)
	}
	type fuLink struct {
		id                    string
		personID              string
		encounterID           sql.NullString
		sourceRefID           sql.NullString
		completedEncounterID  sql.NullString
		completedAttachmentID sql.NullString
	}
	var fuLinks []fuLink
	for fuRows.Next() {
		var f fuLink
		if err := fuRows.Scan(&f.id, &f.personID, &f.encounterID, &f.sourceRefID, &f.completedEncounterID, &f.completedAttachmentID); err != nil {
			_ = fuRows.Close()
			return nil, err
		}
		fuLinks = append(fuLinks, f)
	}
	_ = fuRows.Close()

	verifiedFollowUps := 0
	for _, f := range fuLinks {
		if f.encounterID.Valid && f.encounterID.String != "" {
			if err := verifySamePersonExists(ctx, db, "encounters", f.encounterID.String, f.personID); err != nil {
				return nil, fmt.Errorf("%w: follow_up %s encounter link broken: %v", ErrIntegrityMismatch, f.id, err)
			}
		}
		if f.sourceRefID.Valid && f.sourceRefID.String != "" {
			if err := verifySamePersonExists(ctx, db, "source_refs", f.sourceRefID.String, f.personID); err != nil {
				return nil, fmt.Errorf("%w: follow_up %s source_ref link broken: %v", ErrIntegrityMismatch, f.id, err)
			}
		}
		if f.completedEncounterID.Valid && f.completedEncounterID.String != "" {
			if err := verifySamePersonExists(ctx, db, "encounters", f.completedEncounterID.String, f.personID); err != nil {
				return nil, fmt.Errorf("%w: follow_up %s completed_encounter link broken: %v", ErrIntegrityMismatch, f.id, err)
			}
		}
		if f.completedAttachmentID.Valid && f.completedAttachmentID.String != "" {
			if err := verifySamePersonExists(ctx, db, "attachments", f.completedAttachmentID.String, f.personID); err != nil {
				return nil, fmt.Errorf("%w: follow_up %s completed_attachment link broken: %v", ErrIntegrityMismatch, f.id, err)
			}
		}
		verifiedFollowUps++
	}

	return &RestoreReport{
		RestoredDBPath:           restoredDBPath,
		RestoredAttachmentsDir:   restoredAttDir,
		VerifiedDiskFiles:        verifiedDisk,
		VerifiedAttachmentRows:   len(dbAtts),
		VerifiedFollowUpLinks:    verifiedFollowUps,
		ForeignKeyViolations:     fkViolations,
		DatabaseSHA256:           gotDBSHA,
		ManifestAttachmentCounts: len(manifest.Attachments),
	}, nil
}

func verifySamePersonExists(ctx context.Context, db *sql.DB, table string, id string, personID string) error {
	var found string
	query := fmt.Sprintf("SELECT id FROM %s WHERE id = ? AND person_id = ?", table)
	if err := db.QueryRowContext(ctx, query, id, personID).Scan(&found); err != nil {
		return err
	}
	return nil
}

func sanitizeRelPath(rel string) (string, error) {
	cleaned := filepath.ToSlash(filepath.Clean(rel))
	if cleaned == "" || cleaned == "." || strings.HasPrefix(cleaned, "/") || strings.HasPrefix(cleaned, "../") || strings.Contains(cleaned, "/../") {
		return "", fmt.Errorf("invalid relative path")
	}
	return cleaned, nil
}

func copyFilePrivate(src string, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func sha256File(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}
