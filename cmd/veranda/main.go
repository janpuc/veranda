package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/janpuc/veranda/internal/api"
	"github.com/janpuc/veranda/internal/auth"
	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/discovery"
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/plugins"
	"github.com/janpuc/veranda/internal/store"
	"github.com/janpuc/veranda/internal/webassets"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	cfg, err := config.Load()
	if err != nil {
		logger.Error("invalid configuration", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	st, err := store.Open(cfg.Server.DataDir)
	if err != nil {
		logger.Error("failed opening sqlite store", "error", err)
		os.Exit(1)
	}
	defer st.Close()

	authMgr, err := auth.New(ctx, cfg, st)
	if err != nil {
		logger.Error("failed initializing auth", "error", err)
		os.Exit(1)
	}

	iconCache, err := icons.NewCache(cfg.Server.DataDir)
	if err != nil {
		logger.Error("failed initializing icon cache", "error", err)
		os.Exit(1)
	}

	staticFS, err := webassets.FS()
	if err != nil {
		logger.Error("failed loading embedded assets", "error", err)
		os.Exit(1)
	}

	var srv *api.Server
	var disc *discovery.Registry
	onChange := func() {
		if disc != nil {
			for _, a := range disc.Apps() {
				iconCache.Prefetch(a.Name, a.IconSpec, a.URL)
			}
		}
		if srv != nil {
			srv.BumpRevision()
		}
	}

	disc = discovery.NewRegistry(cfg, logger, onChange)
	for _, a := range disc.Apps() {
		iconCache.Prefetch(a.Name, a.IconSpec, a.URL)
	}

	plugMgr, err := plugins.NewManager(cfg, logger, onChange)
	if err != nil {
		logger.Error("failed initializing plugins", "error", err)
		os.Exit(1)
	}

	srv = api.NewServer(cfg, logger, st, authMgr, disc, iconCache, plugMgr, staticFS)

	if err := disc.Start(ctx); err != nil {
		logger.Error("failed starting discovery", "error", err)
		os.Exit(1)
	}
	plugMgr.Start(ctx)

	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = st.PruneExpiredSessions(ctx)
			}
		}
	}()

	httpServer := &http.Server{
		Addr:              cfg.Server.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("veranda listening",
			"addr", cfg.Server.ListenAddr,
			"authMode", cfg.Auth.Mode,
			"annotationPrefix", cfg.Server.AnnotationPrefix,
		)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server failed", "error", err)
			stop()
		}
	}()

	<-ctx.Done()
	logger.Info("shutting down veranda")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
}
