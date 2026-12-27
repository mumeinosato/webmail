// Webmail is a self-hosted mail client for IMAP servers.
package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/mumeinosato/webmail/internal/auth"
	"github.com/mumeinosato/webmail/internal/config"
	"github.com/mumeinosato/webmail/internal/mailbox"
	"github.com/mumeinosato/webmail/internal/secret"
	"github.com/mumeinosato/webmail/internal/server"
	"github.com/mumeinosato/webmail/internal/store"
)

//go:embed all:web/dist
var dist embed.FS

func main() {
	if err := run(); err != nil {
		slog.Error("stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	passwords, err := secret.NewBox(cfg.SecretKey, "mail-passwords")
	if err != nil {
		return err
	}
	cookies, err := secret.NewBox(cfg.SecretKey, "cookies")
	if err != nil {
		return err
	}
	st, err := store.Open(cfg.Database, passwords)
	if err != nil {
		return err
	}
	defer st.Close()
	web, err := fs.Sub(dist, "web/dist")
	if err != nil {
		return err
	}
	pool := mailbox.NewPool()
	defer pool.Close()

	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           server.New(cfg, auth.New(cfg, cookies), st, pool, web).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	slog.Info("listening", "addr", cfg.Listen, "url", cfg.PublicURL)
	select {
	case err := <-failed:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		return srv.Shutdown(shutdown)
	}
	return nil
}
