// Package auth signs users in with OpenID Connect and keeps the session in an encrypted cookie.
package auth

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/mumeinosato/webmail/internal/config"
	"github.com/mumeinosato/webmail/internal/secret"
)

type User struct {
	ID      string    `json:"id"` // the "sub" claim
	Name    string    `json:"name"`
	Email   string    `json:"email"`
	Expires time.Time `json:"exp"`
}

type flow struct {
	State    string    `json:"s"`
	Nonce    string    `json:"n"`
	Verifier string    `json:"v"`
	Return   string    `json:"r"`
	Expires  time.Time `json:"e"`
}

const (
	flowTTL   = 10 * time.Minute
	maxCookie = 3800
)

type Auth struct {
	cfg *config.Config
	box *secret.Box

	mu       sync.Mutex
	provider *oidc.Provider
	endURL   string
}

func New(cfg *config.Config, box *secret.Box) *Auth { return &Auth{cfg: cfg, box: box} }

// discover is retried on demand, so the server starts even while the provider is down.
func (a *Auth) discover(ctx context.Context) (*oidc.Provider, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.provider != nil {
		return a.provider, nil
	}
	// The provider keeps this context to refresh its keys, so it must outlive the request.
	ctx = oidc.ClientContext(context.WithoutCancel(ctx), &http.Client{Timeout: 10 * time.Second})
	p, err := oidc.NewProvider(ctx, a.cfg.OIDCIssuer)
	if err != nil {
		return nil, err
	}
	var meta struct {
		End string `json:"end_session_endpoint"`
	}
	_ = p.Claims(&meta)
	a.provider, a.endURL = p, meta.End
	return p, nil
}

func (a *Auth) oauth(p *oidc.Provider) *oauth2.Config {
	endpoint := p.Endpoint()
	if a.cfg.OIDCClientSecret == "" { // a public client, protected by PKCE
		endpoint.AuthStyle = oauth2.AuthStyleInParams
	}
	return &oauth2.Config{
		ClientID: a.cfg.OIDCClientID, ClientSecret: a.cfg.OIDCClientSecret, Endpoint: endpoint,
		RedirectURL: a.cfg.PublicURL + "/auth/callback", Scopes: []string{oidc.ScopeOpenID, "profile", "email"},
	}
}

// The __Host- prefix pins the cookie to this host, but browsers require HTTPS for it.
func (a *Auth) cookieName(name string) string {
	if a.cfg.Secure() {
		return "__Host-webmail_" + name
	}
	return "webmail_" + name
}

func (a *Auth) setCookie(w http.ResponseWriter, name string, v any, ttl time.Duration) {
	c := &http.Cookie{Name: a.cookieName(name), Path: "/", HttpOnly: true, Secure: a.cfg.Secure(), SameSite: http.SameSiteLaxMode, MaxAge: -1}
	if v != nil {
		plain, _ := json.Marshal(v)
		c.Value, c.MaxAge = a.box.Seal(plain, name), int(ttl.Seconds())
		if len(c.Value) > maxCookie { // browsers would drop it
			c.Value, c.MaxAge = "", -1
		}
	}
	http.SetCookie(w, c)
}

func (a *Auth) readCookie(r *http.Request, name string, v any) bool {
	c, err := r.Cookie(a.cookieName(name))
	if err != nil {
		return false
	}
	plain, err := a.box.Open(c.Value, name)
	return err == nil && json.Unmarshal(plain, v) == nil
}

// User returns the signed-in user, or nil.
func (a *Auth) User(r *http.Request) *User {
	if a.cfg.DevUser != "" {
		return &User{ID: a.cfg.DevUser, Name: a.cfg.DevUser}
	}
	var u User
	if !a.readCookie(r, "session", &u) || time.Now().After(u.Expires) || u.ID == "" {
		return nil
	}
	return &u
}

// safeReturn only accepts paths on this site.
func safeReturn(p string) string {
	u, err := url.Parse(p)
	if err != nil || u.IsAbs() || u.Host != "" || !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.Contains(p, "\\") {
		return "/"
	}
	return p
}

func (a *Auth) Login(w http.ResponseWriter, r *http.Request) {
	p, err := a.discover(r.Context())
	if err != nil {
		slog.Error("OIDC discovery failed", "err", err)
		a.fail(w, r, "provider")
		return
	}
	f := flow{
		State: oauth2.GenerateVerifier(), Nonce: oauth2.GenerateVerifier(), Verifier: oauth2.GenerateVerifier(),
		Return: safeReturn(r.URL.Query().Get("return")), Expires: time.Now().Add(flowTTL),
	}
	a.setCookie(w, "login", f, flowTTL)
	http.Redirect(w, r, a.oauth(p).AuthCodeURL(f.State, oidc.Nonce(f.Nonce), oauth2.S256ChallengeOption(f.Verifier)), http.StatusFound)
}

func (a *Auth) Callback(w http.ResponseWriter, r *http.Request) {
	var f flow
	ok := a.readCookie(r, "login", &f)
	a.setCookie(w, "login", nil, 0)
	q := r.URL.Query()
	if !ok || time.Now().After(f.Expires) || q.Get("state") == "" || q.Get("state") != f.State {
		a.fail(w, r, "expired")
		return
	}
	if e := q.Get("error"); e != "" {
		slog.Warn("login refused by the provider", "error", e)
		a.fail(w, r, "denied")
		return
	}
	u, idToken, err := a.exchange(r.Context(), q.Get("code"), f)
	if err != nil {
		reason := "provider"
		if errors.Is(err, errNotAllowed) {
			reason = "notallowed"
		}
		slog.Warn("login failed", "err", err)
		a.fail(w, r, reason)
		return
	}
	u.Expires = time.Now().Add(a.cfg.SessionTTL)
	a.setCookie(w, "session", u, a.cfg.SessionTTL)
	// With the ID token the provider signs out without asking for a confirmation.
	a.setCookie(w, "idtoken", idToken, a.cfg.SessionTTL)
	http.Redirect(w, r, f.Return, http.StatusFound)
}

var errNotAllowed = errors.New("the user is not in ALLOWED_USERS")

func (a *Auth) exchange(ctx context.Context, code string, f flow) (*User, string, error) {
	p, err := a.discover(ctx)
	if err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	token, err := a.oauth(p).Exchange(ctx, code, oauth2.VerifierOption(f.Verifier))
	if err != nil {
		return nil, "", err
	}
	raw, ok := token.Extra("id_token").(string)
	if !ok {
		return nil, "", errors.New("no id_token in the response")
	}
	id, err := p.Verifier(&oidc.Config{ClientID: a.cfg.OIDCClientID}).Verify(ctx, raw)
	if err != nil {
		return nil, "", err
	}
	if id.Nonce != f.Nonce {
		return nil, "", errors.New("nonce mismatch")
	}
	var claims struct {
		Name     string `json:"name"`
		Username string `json:"preferred_username"`
		Email    string `json:"email"`
		Verified bool   `json:"email_verified"`
	}
	if err := id.Claims(&claims); err != nil {
		return nil, "", err
	}
	verified := ""
	if claims.Verified {
		verified = claims.Email
	}
	if !a.cfg.UserAllowed(claims.Username, verified) {
		return nil, "", errNotAllowed
	}
	u := &User{ID: id.Subject, Name: claims.Name, Email: claims.Email}
	if u.Name == "" {
		u.Name = claims.Username
	}
	return u, raw, nil
}

// Logout clears the session and returns where the browser should go next.
func (a *Auth) Logout(w http.ResponseWriter, r *http.Request) string {
	var idToken string
	a.readCookie(r, "idtoken", &idToken)
	a.setCookie(w, "session", nil, 0)
	a.setCookie(w, "idtoken", nil, 0)
	if a.cfg.DevUser != "" {
		return "/"
	}
	// After a restart the provider is not known yet.
	if _, err := a.discover(r.Context()); err != nil {
		slog.Warn("OIDC discovery failed, only the local session ends", "err", err)
		return "/"
	}
	a.mu.Lock()
	end := a.endURL
	a.mu.Unlock()
	if end == "" {
		return "/"
	}
	q := url.Values{"client_id": {a.cfg.OIDCClientID}, "post_logout_redirect_uri": {a.cfg.PublicURL + "/"}}
	if idToken != "" {
		q.Set("id_token_hint", idToken)
	}
	sep := "?"
	if strings.Contains(end, "?") {
		sep = "&"
	}
	return end + sep + q.Encode()
}

func (a *Auth) fail(w http.ResponseWriter, r *http.Request, reason string) {
	http.Redirect(w, r, "/?login_error="+reason, http.StatusFound)
}
