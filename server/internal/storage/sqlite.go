package storage

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"

	"owncore.health/server/migrations"
)

const (
	sqliteDriverName = "sqlite"
	busyTimeoutMS    = 5000
)

// OpenSQLite ensures parent directories exist, opens a pure-Go SQLite database
// (modernc.org/sqlite, CGO_ENABLED=0), and enforces required PRAGMAs:
// foreign_keys = ON, journal_mode = WAL, and busy_timeout = 5000.
func OpenSQLite(ctx context.Context, dbPath string) (*sql.DB, error) {
	cleaned := strings.TrimSpace(dbPath)
	if cleaned == "" {
		return nil, fmt.Errorf("sqlite path must not be empty")
	}

	absPath, err := filepath.Abs(cleaned)
	if err != nil {
		return nil, fmt.Errorf("resolve sqlite path: %w", err)
	}

	parentDir := filepath.Dir(absPath)
	if err := os.MkdirAll(parentDir, 0o700); err != nil {
		return nil, fmt.Errorf("create sqlite parent directory: %w", err)
	}

	dsn := buildSQLiteDSN(absPath)
	db, err := sql.Open(sqliteDriverName, dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite database: %w", err)
	}

	// Single writer connection serializes writes cleanly on SQLite and keeps connection PRAGMAs deterministic.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping sqlite database: %w", err)
	}

	pragmas := []string{
		"PRAGMA foreign_keys = ON;",
		"PRAGMA journal_mode = WAL;",
		fmt.Sprintf("PRAGMA busy_timeout = %d;", busyTimeoutMS),
	}
	for _, stmt := range pragmas {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("apply %q: %w", stmt, err)
		}
	}

	var fkEnabled int
	if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys;").Scan(&fkEnabled); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("verify PRAGMA foreign_keys: %w", err)
	}
	if fkEnabled != 1 {
		_ = db.Close()
		return nil, fmt.Errorf("expected PRAGMA foreign_keys = 1, got %d", fkEnabled)
	}

	return db, nil
}

// EnsurePrivateDir creates a private storage directory (e.g. attachments_dir) with restricted permissions.
func EnsurePrivateDir(dir string) error {
	cleaned := strings.TrimSpace(dir)
	if cleaned == "" {
		return fmt.Errorf("directory path must not be empty")
	}
	if err := os.MkdirAll(cleaned, 0o700); err != nil {
		return fmt.Errorf("create private directory: %w", err)
	}
	return nil
}

// MigrateUp applies all embedded goose migrations forward to the latest schema version.
func MigrateUp(ctx context.Context, db *sql.DB) error {
	provider, err := newGooseProvider(db)
	if err != nil {
		return err
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("apply goose migrations up: %w", err)
	}
	return nil
}

// MigrateDown rolls back all embedded goose migrations cleanly to schema version 0.
func MigrateDown(ctx context.Context, db *sql.DB) error {
	provider, err := newGooseProvider(db)
	if err != nil {
		return err
	}
	if _, err := provider.DownTo(ctx, 0); err != nil {
		return fmt.Errorf("rollback goose migrations to 0: %w", err)
	}
	return nil
}

func newGooseProvider(db *sql.DB) (*goose.Provider, error) {
	if db == nil {
		return nil, fmt.Errorf("database handle is nil")
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db, migrations.FS)
	if err != nil {
		return nil, fmt.Errorf("initialize goose migration provider: %w", err)
	}
	return provider, nil
}

func buildSQLiteDSN(absPath string) string {
	slashed := filepath.ToSlash(absPath)
	// Ensure Windows drive paths (e.g. C:/...) form a valid file: URI with percent-encoded path segments.
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	u := &url.URL{
		Scheme: "file",
		Path:   slashed,
	}
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", fmt.Sprintf("busy_timeout(%d)", busyTimeoutMS))
	q.Add("_pragma", "journal_mode(WAL)")
	u.RawQuery = q.Encode()
	return u.String()
}
