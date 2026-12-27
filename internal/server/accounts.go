package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/mail"
	"strconv"
	"strings"
	"time"

	"github.com/mumeinosato/webmail/internal/auth"
	"github.com/mumeinosato/webmail/internal/mailbox"
	"github.com/mumeinosato/webmail/internal/mailserver"
	"github.com/mumeinosato/webmail/internal/outgoing"
	"github.com/mumeinosato/webmail/internal/store"
)

// info is public: the login page needs it.
func (s *Server) info(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"app": s.cfg.AppName, "provider": s.cfg.OIDCName})
}

func (s *Server) me(w http.ResponseWriter, r *http.Request, u *auth.User) {
	accounts, err := s.store.Accounts(r.Context(), u.ID)
	if err != nil {
		s.error(w, err)
		return
	}
	settings, err := s.store.Settings(r.Context(), u.ID)
	if err != nil {
		s.error(w, err)
		return
	}
	type server struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	servers := []server{}
	for _, p := range s.cfg.Servers {
		servers = append(servers, server{p.ID, p.Name})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"app": s.cfg.AppName, "user": map[string]string{"name": u.Name, "email": u.Email},
		"accounts": accounts, "settings": settings, "servers": servers,
		"allowCustomServers": s.cfg.AllowCustomServers, "maxMessageBytes": s.cfg.MaxMessageBytes,
	})
}

func (s *Server) saveSettings(w http.ResponseWriter, r *http.Request, u *auth.User) {
	var v map[string]any
	if err := readJSON(w, r, &v); err != nil {
		s.error(w, err)
		return
	}
	raw, err := json.Marshal(v)
	if err != nil || len(raw) > 16<<10 {
		s.error(w, errBadRequest)
		return
	}
	s.reply(w, s.store.SaveSettings(r.Context(), u.ID, raw))
}

func (s *Server) reply(w http.ResponseWriter, err error) {
	if err != nil {
		s.error(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// verify tries both servers so that a typing mistake shows up right away.
func (s *Server) verify(ctx context.Context, a *store.Account) error {
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	if err := mailbox.Check(ctx, s.boxConfig(a)); err != nil {
		return err
	}
	return outgoing.Check(ctx, a.Server, a.Login, a.Password)
}

func (s *Server) addAccount(w http.ResponseWriter, r *http.Request, u *auth.User) {
	var req struct {
		Address  string             `json:"address"`
		Login    string             `json:"login"`
		Password string             `json:"password"`
		Name     string             `json:"name"`
		ServerID string             `json:"serverId"`
		Server   *mailserver.Server `json:"server"`
	}
	if err := readJSON(w, r, &req); err != nil {
		s.error(w, err)
		return
	}
	addr, err := mail.ParseAddress("<" + strings.TrimSpace(req.Address) + ">")
	if err != nil || req.Password == "" || len(req.Name) > 200 {
		s.error(w, errBadRequest)
		return
	}
	a := &store.Account{Address: addr.Address, Login: strings.TrimSpace(req.Login), Password: req.Password, Name: strings.TrimSpace(req.Name)}
	if a.Login == "" {
		a.Login = a.Address
	}
	found := false
	for _, p := range s.cfg.Servers {
		if p.ID == req.ServerID {
			a.Server, found = mailserver.Server{IMAP: p.IMAP, SMTP: p.SMTP}, true
		}
	}
	if !found {
		if !s.cfg.AllowCustomServers || req.Server == nil {
			s.error(w, errBadRequest)
			return
		}
		a.Server = *req.Server
		if err := a.Server.ValidateCustom(); err != nil {
			failDetail(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
	}
	if s.limited(u.ID) {
		fail(w, http.StatusTooManyRequests, "too_many_attempts")
		return
	}
	if err := s.verify(r.Context(), a); err != nil {
		s.error(w, err)
		return
	}
	if err := s.store.Add(r.Context(), u.ID, a, s.cfg.MaxAccounts); err != nil {
		s.error(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, a)
}

func (s *Server) updateAccount(w http.ResponseWriter, r *http.Request, u *auth.User) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	var req struct {
		Name      *string `json:"name"`
		Signature *string `json:"signature"`
		Password  string  `json:"password"`
	}
	if err := readJSON(w, r, &req); err != nil {
		s.error(w, err)
		return
	}
	a, err := s.store.Account(r.Context(), u.ID, id)
	if err != nil {
		s.error(w, err)
		return
	}
	if req.Password != "" {
		if s.limited(u.ID) {
			fail(w, http.StatusTooManyRequests, "too_many_attempts")
			return
		}
		a.Password = req.Password
		if err := s.verify(r.Context(), a); err != nil {
			s.error(w, err)
			return
		}
		if err := s.store.UpdatePassword(r.Context(), u.ID, id, req.Password); err != nil {
			s.error(w, err)
			return
		}
	}
	if req.Name != nil {
		a.Name = strings.TrimSpace(*req.Name)
	}
	if req.Signature != nil {
		a.Signature = *req.Signature
	}
	if len(a.Name) > 200 || len(a.Signature) > 64<<10 {
		s.error(w, errBadRequest)
		return
	}
	s.reply(w, s.store.UpdateProfile(r.Context(), u.ID, id, a.Name, a.Signature))
}

func (s *Server) deleteAccount(w http.ResponseWriter, r *http.Request, u *auth.User) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	err := s.store.Delete(r.Context(), u.ID, id)
	if err == nil {
		s.pool.Remove(id)
	}
	s.reply(w, err)
}
