package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	DefaultListenAddr     = "127.0.0.1:8080"
	DefaultDataDir        = "./data"
	DefaultSQLitePath     = "./data/health.db"
	DefaultAttachmentsDir = "./data/attachments"
	DefaultAuthMode       = "local"
	DefaultLogLevel       = "info"
)

// Config holds healthd runtime configuration.
// Non-secret settings may be loaded from JSON; secret credentials are strictly
// excluded from JSON serialization and injected exclusively via environment variables.
type Config struct {
	ListenAddr     string `json:"listen_addr"`
	DataDir        string `json:"data_dir"`
	SQLitePath     string `json:"sqlite_path"`
	AttachmentsDir string `json:"attachments_dir"`
	AuthMode       string `json:"auth_mode"`
	ComputeEnabled bool   `json:"compute_enabled"`
	LogLevel       string `json:"log_level"`

	// Secrets injected strictly via environment variables (NEVER persisted in JSON or logged).
	JWTSecret     string `json:"-"`
	AttachmentKey string `json:"-"`
}

// Default returns a Config populated with safe M0 defaults.
func Default() Config {
	return Config{
		ListenAddr:     DefaultListenAddr,
		DataDir:        DefaultDataDir,
		SQLitePath:     DefaultSQLitePath,
		AttachmentsDir: DefaultAttachmentsDir,
		AuthMode:       DefaultAuthMode,
		ComputeEnabled: false,
		LogLevel:       DefaultLogLevel,
	}
}

// Load reads configuration starting from defaults, applying an optional JSON
// file (from path or HEALTHD_CONFIG), and finally applying environment variable overrides.
func Load(path string) (Config, error) {
	cfg := Default()

	configPath := strings.TrimSpace(path)
	if configPath == "" {
		configPath = strings.TrimSpace(os.Getenv("HEALTHD_CONFIG"))
	}

	var sqliteExplicitInFile bool
	var attachmentsExplicitInFile bool

	if configPath != "" {
		raw, err := os.ReadFile(configPath)
		if err != nil {
			return Config{}, fmt.Errorf("read config file %q: %w", configPath, err)
		}

		// Track whether JSON explicitly set sub-paths so HEALTHD_DATA_DIR can derive defaults cleanly.
		var rawKeys map[string]json.RawMessage
		if err := json.Unmarshal(raw, &rawKeys); err != nil {
			return Config{}, fmt.Errorf("parse config file %q: %w", configPath, err)
		}
		_, sqliteExplicitInFile = rawKeys["sqlite_path"]
		_, attachmentsExplicitInFile = rawKeys["attachments_dir"]

		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&cfg); err != nil {
			return Config{}, fmt.Errorf("decode config file %q (secrets are forbidden in JSON): %w", configPath, err)
		}
		if err := dec.Decode(&struct{}{}); err != io.EOF {
			return Config{}, fmt.Errorf("decode config file %q: trailing JSON data", configPath)
		}
	}

	if v := strings.TrimSpace(os.Getenv("HEALTHD_LISTEN_ADDR")); v != "" {
		cfg.ListenAddr = v
	}

	dataDirOverridden := false
	if v := strings.TrimSpace(os.Getenv("HEALTHD_DATA_DIR")); v != "" {
		cfg.DataDir = v
		dataDirOverridden = true
	}

	if v := strings.TrimSpace(os.Getenv("HEALTHD_SQLITE_PATH")); v != "" {
		cfg.SQLitePath = v
	} else if (dataDirOverridden && !sqliteExplicitInFile) || strings.TrimSpace(cfg.SQLitePath) == "" {
		cfg.SQLitePath = filepath.Join(cfg.DataDir, "health.db")
	}

	if v := strings.TrimSpace(os.Getenv("HEALTHD_ATTACHMENTS_DIR")); v != "" {
		cfg.AttachmentsDir = v
	} else if (dataDirOverridden && !attachmentsExplicitInFile) || strings.TrimSpace(cfg.AttachmentsDir) == "" {
		cfg.AttachmentsDir = filepath.Join(cfg.DataDir, "attachments")
	}

	if v := strings.TrimSpace(os.Getenv("HEALTHD_AUTH_MODE")); v != "" {
		cfg.AuthMode = v
	}
	if v := strings.TrimSpace(os.Getenv("HEALTHD_COMPUTE_ENABLED")); v != "" {
		parsed, err := strconv.ParseBool(v)
		if err != nil {
			return Config{}, fmt.Errorf("parse HEALTHD_COMPUTE_ENABLED: %w", err)
		}
		cfg.ComputeEnabled = parsed
	}
	if v := strings.TrimSpace(os.Getenv("HEALTHD_LOG_LEVEL")); v != "" {
		cfg.LogLevel = v
	}

	// Secret injection via env vars only.
	cfg.JWTSecret = os.Getenv("HEALTHD_JWT_SECRET")
	cfg.AttachmentKey = os.Getenv("HEALTHD_ATTACHMENT_KEY")

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate checks non-secret invariants before server startup.
func (c Config) Validate() error {
	if strings.TrimSpace(c.ListenAddr) == "" {
		return errors.New("listen_addr must not be empty")
	}
	if strings.TrimSpace(c.DataDir) == "" {
		return errors.New("data_dir must not be empty")
	}
	if strings.TrimSpace(c.SQLitePath) == "" {
		return errors.New("sqlite_path must not be empty")
	}
	if strings.TrimSpace(c.AttachmentsDir) == "" {
		return errors.New("attachments_dir must not be empty")
	}
	switch strings.ToLower(strings.TrimSpace(c.AuthMode)) {
	case "local", "owncore":
	default:
		return fmt.Errorf("unsupported auth_mode %q (allowed: local, owncore)", c.AuthMode)
	}
	if _, err := ParseLogLevel(c.LogLevel); err != nil {
		return err
	}
	return nil
}

// ParseLogLevel converts a configured level name to slog.Level.
func ParseLogLevel(level string) (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		return slog.LevelDebug, nil
	case "info", "":
		return slog.LevelInfo, nil
	case "warn", "warning":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return slog.LevelInfo, fmt.Errorf("unsupported log_level %q", level)
	}
}

// LogValue ensures structured logs never expose secret fields.
func (c Config) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("listen_addr", c.ListenAddr),
		slog.String("data_dir", c.DataDir),
		slog.String("sqlite_path", c.SQLitePath),
		slog.String("attachments_dir", c.AttachmentsDir),
		slog.String("auth_mode", c.AuthMode),
		slog.Bool("compute_enabled", c.ComputeEnabled),
		slog.String("log_level", c.LogLevel),
		slog.Bool("jwt_secret_configured", c.JWTSecret != ""),
		slog.Bool("attachment_key_configured", c.AttachmentKey != ""),
	)
}

// String formats non-secret configuration fields safely without leaking secrets.
func (c Config) String() string {
	return fmt.Sprintf(
		"Config{listen_addr=%q data_dir=%q sqlite_path=%q attachments_dir=%q auth_mode=%q compute_enabled=%t log_level=%q jwt_secret_configured=%t attachment_key_configured=%t}",
		c.ListenAddr,
		c.DataDir,
		c.SQLitePath,
		c.AttachmentsDir,
		c.AuthMode,
		c.ComputeEnabled,
		c.LogLevel,
		c.JWTSecret != "",
		c.AttachmentKey != "",
	)
}
