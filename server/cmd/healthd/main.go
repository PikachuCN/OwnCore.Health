package main

import (
	"context"
	"errors"
	"flag"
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
	"owncore.health/server/internal/storage"
)

func main() {
	configPath := flag.String("config", "", "Path to JSON application config file (overrides HEALTHD_CONFIG)")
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

	logger.Info("starting healthd", slog.String("version", api.Version), slog.Any("config", cfg))

	if err := storage.EnsurePrivateDir(cfg.DataDir); err != nil {
		logger.Error("failed to prepare data_dir", slog.String("error", err.Error()))
		os.Exit(1)
	}
	if err := storage.EnsurePrivateDir(cfg.AttachmentsDir); err != nil {
		logger.Error("failed to prepare attachments_dir", slog.String("error", err.Error()))
		os.Exit(1)
	}

	startupCtx, startupCancel := context.WithTimeout(context.Background(), 15*time.Second)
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
	startupCancel()

	authProvider := auth.NewLocalAuthProvider(db)
	computeAdapter := compute.NewDisabledAdapter()
	if cfg.ComputeEnabled {
		logger.Warn("compute_enabled requested in M0, but OwnCore compute provider is not ready; keeping DisabledAdapter")
	}

	router := api.NewRouter(api.Dependencies{
		DB:      db,
		Auth:    authProvider,
		Compute: computeAdapter,
		Logger:  logger,
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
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
