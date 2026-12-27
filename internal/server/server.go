// Package server exposes the JSON API and the web interface.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-smtp"

	"github.com/mumeinosato/webmail/internal/auth"
	"github.com/mumeinosato/webmail/internal/config"
	"github.com/mumeinosato/webmail/internal/mailbox"
	"github.com/mumeinosato/webmail/internal/outgoing"
	"github.com/mumeinosato/webmail/internal/store"
)

type Server struct {
	cfg   *config.Config
	auth  *auth.Auth
	store *store.Store
	pool  *mailbox.Pool
	web   fs.FS

	mu    sync.Mutex
	tries map[string][]time.Time
}

func New(cfg *config.Config, a *auth.Auth, st *store.Store, pool *mailbox.Pool, web fs.FS) *Server {
	return &Server{cfg: cfg, auth: a, store: st, pool: pool, web: web, tries: map[string][]time.Time{}}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "ok") })
	mux.HandleFunc("GET /auth/login", s.auth.Login)
	mux.HandleFunc("GET /auth/callback", s.auth.Callback)
	mux.HandleFunc("POST /auth/logout", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"redirect": s.auth.Logout(w, r)})
	})

	mux.HandleFunc("GET /api/info", s.info)
	mux.HandleFunc("GET /api/me", s.user(s.me))
	mux.HandleFunc("PUT /api/settings", s.user(s.saveSettings))
	mux.HandleFunc("POST /api/accounts", s.user(s.addAccount))
	mux.HandleFunc("PATCH /api/accounts/{id}", s.user(s.updateAccount))
	mux.HandleFunc("DELETE /api/accounts/{id}", s.user(s.deleteAccount))

	// These work on several accounts at once.
	mux.HandleFunc("GET /api/folders", s.user(s.folders))
	mux.HandleFunc("GET /api/threads", s.user(s.threads))
	mux.HandleFunc("GET /api/contacts", s.user(s.contacts))
	mux.HandleFunc("POST /api/flag", s.user(s.flag))
	mux.HandleFunc("POST /api/move", s.user(s.move))
	mux.HandleFunc("POST /api/delete", s.user(s.delete))
	mux.HandleFunc("POST /api/empty", s.user(s.empty))

	mux.HandleFunc("POST /api/a/{id}/folders", s.account(s.createFolder))
	mux.HandleFunc("PATCH /api/a/{id}/folders", s.account(s.renameFolder))
	mux.HandleFunc("DELETE /api/a/{id}/folders", s.account(s.deleteFolder))
	mux.HandleFunc("GET /api/a/{id}/conversation", s.account(s.conversation))
	mux.HandleFunc("GET /api/a/{id}/part", s.account(s.part))
	mux.HandleFunc("GET /api/a/{id}/raw", s.account(s.raw))
	mux.HandleFunc("POST /api/a/{id}/draft", s.account(s.draft))
	mux.HandleFunc("POST /api/a/{id}/send", s.account(s.send))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) { fail(w, http.StatusNotFound, "not_found") })
	mux.Handle("/", s.static())

	return s.headers(http.NewCrossOriginProtection().Handler(mux))
}

// Message bodies are shown in a sandboxed frame without scripts. Remote images are
// allowed here because the frame itself blocks them until the user agrees.
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
	"img-src 'self' data: blob: https: http:; connect-src 'self'; frame-src 'self' blob:; manifest-src 'self'; " +
	"base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

func (s *Server) headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if s.cfg.Secure() {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) static() http.Handler {
	files := http.FileServerFS(s.web)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" && p != "index.html" {
			if st, err := fs.Stat(s.web, p); err == nil && !st.IsDir() {
				if strings.HasPrefix(p, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				files.ServeHTTP(w, r)
				return
			}
			if strings.HasPrefix(p, "assets/") {
				http.NotFound(w, r)
				return
			}
		}
		page, err := fs.ReadFile(s.web, "index.html")
		if err != nil {
			http.Error(w, "the web interface is not built", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(page)
	})
}

type userHandler func(w http.ResponseWriter, r *http.Request, u *auth.User)

func (s *Server) user(h userHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		u := s.auth.User(r)
		if u == nil {
			fail(w, http.StatusUnauthorized, "login_required")
			return
		}
		h(w, r, u)
	}
}

type mailContext struct {
	user *auth.User
	acc  *store.Account
	box  *mailbox.Account
}

type accountHandler func(w http.ResponseWriter, r *http.Request, c *mailContext) error

func (s *Server) account(h accountHandler) http.HandlerFunc {
	return s.user(func(w http.ResponseWriter, r *http.Request, u *auth.User) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil {
			fail(w, http.StatusNotFound, "not_found")
			return
		}
		acc, err := s.store.Account(r.Context(), u.ID, id)
		if err == nil {
			err = h(w, r, &mailContext{u, acc, s.pool.Get(acc.ID, s.boxConfig(acc))})
		}
		if err != nil {
			s.error(w, err)
		}
	})
}

func (s *Server) boxConfig(a *store.Account) mailbox.Config {
	return mailbox.Config{ID: a.ID, Server: a.Server, Login: a.Login, Password: a.Password, Folders: s.cfg.Folders}
}

func (s *Server) error(w http.ResponseWriter, err error) {
	status, code, detail := describe(err)
	failDetail(w, status, code, detail)
}

// describe maps an error to the code the interface translates.
func describe(err error) (status int, code, detail string) {
	var tooLarge *http.MaxBytesError
	var smtpErr *smtp.SMTPError
	var imapErr *imap.Error
	switch {
	case errors.Is(err, errBadRequest), errors.Is(err, outgoing.ErrAddress), errors.Is(err, mailbox.ErrBadName):
		return http.StatusBadRequest, "bad_request", err.Error()
	case errors.As(err, &tooLarge):
		return http.StatusRequestEntityTooLarge, "too_large", ""
	case errors.Is(err, mailbox.ErrNotFound), errors.Is(err, store.ErrNotFound):
		return http.StatusNotFound, "not_found", ""
	case errors.Is(err, store.ErrExists):
		return http.StatusConflict, "account_exists", ""
	case errors.Is(err, store.ErrLimit):
		return http.StatusConflict, "account_limit", ""
	case errors.Is(err, mailbox.ErrAuth), errors.Is(err, outgoing.ErrAuth):
		return http.StatusUnprocessableEntity, "mail_auth", ""
	case errors.As(err, &smtpErr):
		return http.StatusBadGateway, "smtp_error", smtpErr.Message
	case errors.As(err, &imapErr):
		return http.StatusBadGateway, "imap_error", imapErr.Text
	case errors.Is(err, mailbox.ErrUnavailable):
		slog.Warn("mail server unavailable", "err", err)
		return http.StatusBadGateway, "mail_unavailable", ""
	}
	if !errors.Is(err, context.Canceled) {
		slog.Error("request failed", "err", err)
	}
	return http.StatusBadGateway, "mail_unavailable", ""
}

// limited reports whether a key was used too often in the last minutes.
func (s *Server) limited(key string) bool {
	const window, maximum = 5 * time.Minute, 15
	s.mu.Lock()
	defer s.mu.Unlock()
	cut := time.Now().Add(-window)
	for k, ts := range s.tries {
		for len(ts) > 0 && ts[0].Before(cut) {
			ts = ts[1:]
		}
		if len(ts) == 0 {
			delete(s.tries, k)
		} else {
			s.tries[k] = ts
		}
	}
	if len(s.tries[key]) >= maximum {
		return true
	}
	s.tries[key] = append(s.tries[key], time.Now())
	return false
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, code string) { failDetail(w, status, code, "") }

func failDetail(w http.ResponseWriter, status int, code, detail string) {
	writeJSON(w, status, map[string]string{"error": code, "detail": detail})
}

var errBadRequest = errors.New("bad request")

func readJSON(w http.ResponseWriter, r *http.Request, v any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(v); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return err
		}
		return errBadRequest
	}
	return nil
}
