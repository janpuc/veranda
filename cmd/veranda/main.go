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
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/integrations"
	"github.com/janpuc/veranda/internal/k8s"
	"github.com/janpuc/veranda/internal/llm"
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

	st, err := store.Open(cfg.DataDir)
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

	iconCache, err := icons.NewCache(cfg.DataDir)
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
	var disc *k8s.Discoverer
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

	disc = k8s.NewDiscoverer(cfg, logger, onChange)
	for _, a := range disc.Apps() {
		iconCache.Prefetch(a.Name, a.IconSpec, a.URL)
	}
	intMgr, err := integrations.NewManager(cfg, logger, onChange)
	if err != nil {
		logger.Error("failed initializing integrations", "error", err)
		os.Exit(1)
	}
	llmClient := llm.NewClient(cfg, logger, onChange)

	srv = api.NewServer(cfg, logger, st, authMgr, disc, iconCache, intMgr, llmClient, staticFS)

	if err := disc.Start(ctx); err != nil {
		logger.Error("failed starting kubernetes discovery", "error", err)
		os.Exit(1)
	}
	intMgr.Start(ctx)
	llmClient.StartAmbientBrief(ctx, intMgr.Weather)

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
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("veranda listening", "addr", cfg.ListenAddr, "authDisabled", cfg.AuthDisabled)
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
