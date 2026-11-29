package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"owncore.health/server/internal/api"
	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/compute"
	"owncore.health/server/internal/config"
	"owncore.health/server/internal/imports"
	"owncore.health/server/internal/records"
	"owncore.health/server/internal/seed"
	"owncore.health/server/internal/storage"
)

func main() {
	configPath := flag.String("config", "", "Path to JSON application config file (overrides HEALTHD_CONFIG)")
	seedSynthetic := flag.Bool("seed-synthetic", false, "Opt-in: idempotently seed synthetic M1 demo accounts and health records (NEVER use with real medical data)")
	backupOut := flag.String("backup-out", "", "One-shot consistent online backup output directory (SQLite VACUUM INTO + attachments + SHA-256 manifest)")
	restoreFrom := flag.String("restore-from", "", "One-shot restore verification: source backup directory")
	restoreTo := flag.String("restore-to", "", "One-shot restore verification: target clean empty directory")
	flag.Parse()

	cfg, err := config.Load(*configPath)
	if err != nil {
		slog.Error("failed to load configuration", slog.String("error", err.Error()))
		os.Exit(1)
	}

	level, err := config.ParseLogLevel(cfg.LogLevel)
	if err != nil {
		slog.Error("invalid log level", slog.String("error", err.Error()))
		os.Exit(1)
	}

	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: level,
	}))
	slog.SetDefault(logger)

	// One-shot restore verification CLI mode (does not touch live data_dir).
	if *restoreFrom != "" || *restoreTo != "" {
		if *restoreFrom == "" || *restoreTo == "" {
			logger.Error("both -restore-from and -restore-to must be specified")
			os.Exit(1)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		report, err := storage.RestoreToEmptyDir(ctx, *restoreFrom, *restoreTo, cfg.AttachmentKey)
		cancel()
		if err != nil {
			logger.Error("restore verification failed", slog.String("error", err.Error()))
			os.Exit(1)
		}
		raw, _ := json.MarshalIndent(report, "", "  ")
		fmt.Println(string(raw))
		return
	}

	logger.Info("starting healthd", slog.String("version", api.Version), slog.Any("config", cfg))

	if err := storage.EnsurePrivateDir(cfg.DataDir); err != nil {
		logger.Error("failed to prepare data_dir", slog.String("error", err.Error()))
		os.Exit(1)
	}
	if err := storage.EnsurePrivateDir(cfg.AttachmentsDir); err != nil {
		logger.Error("failed to prepare attachments_dir", slog.String("error", err.Error()))
		os.Exit(1)
	}

	startupCtx, startupCancel := context.WithTimeout(context.Background(), 30*time.Second)
	db, err := storage.OpenSQLite(startupCtx, cfg.SQLitePath)
	if err != nil {
		startupCancel()
		logger.Error("failed to open sqlite database", slog.String("error", err.Error()))
		os.Exit(1)
	}
	defer func() {
		if closeErr := db.Close(); closeErr != nil {
			logger.Error("failed to close sqlite database", slog.String("error", closeErr.Error()))
		}
	}()

	if err := storage.MigrateUp(startupCtx, db); err != nil {
		startupCancel()
		logger.Error("failed to apply sqlite migrations", slog.String("error", err.Error()))
		os.Exit(1)
	}

	// One-shot consistent backup CLI mode.
	if *backupOut != "" {
		manifest, err := storage.BackupConsistent(startupCtx, db, cfg.AttachmentsDir, *backupOut)
		startupCancel()
		if err != nil {
			logger.Error("consistent backup failed", slog.String("error", err.Error()))
			os.Exit(1)
		}
		raw, _ := json.MarshalIndent(manifest, "", "  ")
		fmt.Println(string(raw))
		return
	}

	attStore, err := imports.NewFSAttachmentStore(cfg.AttachmentsDir, cfg.AttachmentKey)
	if err != nil {
		startupCancel()
		logger.Error("failed to initialize private attachment store", slog.String("error", err.Error()))
		os.Exit(1)
	}

	if *seedSynthetic {
		logger.Info("seeding synthetic M1 personas and records (opt-in flag enabled)")
		if err := seed.SeedSynthetic(startupCtx, db, attStore); err != nil {
			startupCancel()
			logger.Error("failed to seed synthetic data", slog.String("error", err.Error()))
			os.Exit(1)
		}
	}
	startupCancel()

	authProvider := auth.NewLocalAuthProviderWithSecret(db, cfg.JWTSecret, logger)
	recStore := records.NewStore(db, authProvider)
	importSvc := imports.NewImportService(db, authProvider, attStore)
	computeAdapter := compute.NewDisabledAdapter()
	if cfg.ComputeEnabled {
		logger.Warn("compute_enabled requested, but OwnCore compute provider is not ready; keeping DisabledAdapter")
	}

	router := api.NewRouter(api.Dependencies{
		DB:                   db,
		SQLDB:                db,
		Auth:                 authProvider,
		LocalAuth:            authProvider,
		Records:              recStore,
		Imports:              importSvc,
		Compute:              computeAdapter,
		Logger:               logger,
		SyntheticSeedEnabled: *seedSynthetic,
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		logger.Info("healthd listening", slog.String("listen_addr", cfg.ListenAddr))
		if serveErr := srv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
			return
		}
		errCh <- nil
	}()

	select {
	case <-sigCtx.Done():
		logger.Info("shutdown signal received; stopping healthd gracefully")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			logger.Error("graceful shutdown failed", slog.String("error", err.Error()))
			os.Exit(1)
		}
		if serveErr := <-errCh; serveErr != nil {
			logger.Error("server exited with error", slog.String("error", serveErr.Error()))
			os.Exit(1)
		}
		logger.Info("healthd stopped cleanly")
	case serveErr := <-errCh:
		if serveErr != nil {
			logger.Error("server failed", slog.String("error", serveErr.Error()))
			os.Exit(1)
		}
	}
}
