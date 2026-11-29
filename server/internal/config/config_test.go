package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadDefaultsAndEnvOverrides(t *testing.T) {
	t.Setenv("HEALTHD_CONFIG", "")
	t.Setenv("HEALTHD_LISTEN_ADDR", "127.0.0.1:9090")
	t.Setenv("HEALTHD_DATA_DIR", filepath.Join(t.TempDir(), "custom-data"))
	t.Setenv("HEALTHD_SQLITE_PATH", "")
	t.Setenv("HEALTHD_ATTACHMENTS_DIR", "")
	t.Setenv("HEALTHD_JWT_SECRET", "super-secret-jwt-value")
	t.Setenv("HEALTHD_ATTACHMENT_KEY", "super-secret-attachment-key")
	t.Setenv("HEALTHD_LOG_LEVEL", "debug")

	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load() unexpected error: %v", err)
	}

	if cfg.ListenAddr != "127.0.0.1:9090" {
		t.Fatalf("ListenAddr = %q, want 127.0.0.1:9090", cfg.ListenAddr)
	}
	if cfg.LogLevel != "debug" {
		t.Fatalf("LogLevel = %q, want debug", cfg.LogLevel)
	}
	if !strings.HasSuffix(cfg.SQLitePath, filepath.Join("custom-data", "health.db")) {
		t.Fatalf("SQLitePath = %q, want derived from HEALTHD_DATA_DIR", cfg.SQLitePath)
	}
	if !strings.HasSuffix(cfg.AttachmentsDir, filepath.Join("custom-data", "attachments")) {
		t.Fatalf("AttachmentsDir = %q, want derived from HEALTHD_DATA_DIR", cfg.AttachmentsDir)
	}
	if cfg.JWTSecret != "super-secret-jwt-value" {
		t.Fatalf("JWTSecret not loaded from env")
	}
	if cfg.AttachmentKey != "super-secret-attachment-key" {
		t.Fatalf("AttachmentKey not loaded from env")
	}

	// Ensure String() and LogValue() NEVER leak secrets.
	formatted := cfg.String()
	if strings.Contains(formatted, "super-secret-jwt-value") || strings.Contains(formatted, "super-secret-attachment-key") {
		t.Fatalf("Config.String() leaked secret material: %s", formatted)
	}
	logStr := cfg.LogValue().String()
	if strings.Contains(logStr, "super-secret-jwt-value") || strings.Contains(logStr, "super-secret-attachment-key") {
		t.Fatalf("Config.LogValue() leaked secret material: %s", logStr)
	}
}

func TestLoadRejectsSecretsInJSON(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "bad-config.json")
	content := `{"listen_addr":"127.0.0.1:8080","jwt_secret":"must-not-be-here"}`
	if err := os.WriteFile(cfgPath, []byte(content), 0o600); err != nil {
		t.Fatalf("write temp config: %v", err)
	}

	if _, err := Load(cfgPath); err == nil {
		t.Fatalf("expected Load() to reject unknown secret field in JSON")
	}
}
