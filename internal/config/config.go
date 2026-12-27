// Package config reads the server settings from environment variables.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/mumeinosato/webmail/internal/mailserver"
)

type Config struct {
	Listen    string
	AppName   string
	PublicURL string // without a trailing slash
	Database  string
	SecretKey string

	OIDCIssuer       string
	OIDCClientID     string
	OIDCClientSecret string
	OIDCName         string
	// DevUser skips the login entirely. Local development only.
	DevUser string

	// AllowedUsers holds full addresses ("me@example.com"), domains ("example.com")
	// or user names. Empty means everyone the identity provider lets in.
	AllowedUsers []string
	SessionTTL   time.Duration

	// Servers are the mail servers a user can choose from.
	Servers []mailserver.Preset
	// AllowCustomServers lets users type any mail server host.
	AllowCustomServers bool

	MaxMessageBytes int64
	MaxAccounts     int

	// Folders overrides the automatic detection (role -> IMAP folder name).
	Folders map[string]string
}

func Load() (*Config, error) {
	c := &Config{
		Listen:           env("LISTEN", ":8080"),
		AppName:          env("APP_NAME", "Webmail"),
		PublicURL:        strings.TrimRight(env("PUBLIC_URL", "http://localhost:8080"), "/"),
		Database:         env("DATABASE_PATH", "data/webmail.db"),
		SecretKey:        os.Getenv("SECRET_KEY"),
		OIDCIssuer:       os.Getenv("OIDC_ISSUER"),
		OIDCClientID:     os.Getenv("OIDC_CLIENT_ID"),
		OIDCClientSecret: os.Getenv("OIDC_CLIENT_SECRET"),
		OIDCName:         env("OIDC_NAME", "SSO"),
		DevUser:          os.Getenv("DEV_USER"),
		Folders:          map[string]string{},
	}
	if len(c.SecretKey) < 32 {
		return nil, errors.New("SECRET_KEY must be at least 32 characters (openssl rand -hex 32)")
	}
	if c.DevUser == "" && (c.OIDCIssuer == "" || c.OIDCClientID == "") {
		return nil, errors.New("OIDC_ISSUER and OIDC_CLIENT_ID are required")
	}
	if c.DevUser != "" && c.Secure() {
		return nil, errors.New("DEV_USER disables the login and cannot be used with an https PUBLIC_URL")
	}

	var err error
	if c.AllowCustomServers, err = strconv.ParseBool(env("ALLOW_CUSTOM_SERVERS", "false")); err != nil {
		return nil, fmt.Errorf("ALLOW_CUSTOM_SERVERS: %w", err)
	}
	if v := os.Getenv("MAIL_SERVERS"); v != "" {
		if err := json.Unmarshal([]byte(v), &c.Servers); err != nil {
			return nil, fmt.Errorf("MAIL_SERVERS: %w", err)
		}
	}
	for i := range c.Servers {
		if err := c.Servers[i].Normalize(); err != nil {
			return nil, fmt.Errorf("MAIL_SERVERS[%d]: %w", i, err)
		}
	}
	if len(c.Servers) == 0 && !c.AllowCustomServers {
		return nil, errors.New("set MAIL_SERVERS, or ALLOW_CUSTOM_SERVERS=true")
	}
	if c.SessionTTL, err = time.ParseDuration(env("SESSION_TTL", "168h")); err != nil {
		return nil, fmt.Errorf("SESSION_TTL: %w", err)
	}
	mb, err := strconv.ParseInt(env("MAX_MESSAGE_MB", "25"), 10, 64)
	if err != nil || mb <= 0 {
		return nil, errors.New("MAX_MESSAGE_MB must be a positive integer")
	}
	c.MaxMessageBytes = mb << 20
	if c.MaxAccounts, err = strconv.Atoi(env("MAX_ACCOUNTS", "20")); err != nil {
		return nil, fmt.Errorf("MAX_ACCOUNTS: %w", err)
	}

	for _, u := range strings.Split(os.Getenv("ALLOWED_USERS"), ",") {
		if u = strings.ToLower(strings.TrimSpace(u)); u != "" {
			c.AllowedUsers = append(c.AllowedUsers, strings.TrimPrefix(u, "@"))
		}
	}
	for _, role := range []string{"sent", "drafts", "trash", "spam", "archive"} {
		if v := os.Getenv("FOLDER_" + strings.ToUpper(role)); v != "" {
			c.Folders[role] = v
		}
	}
	return c, nil
}

// Secure reports whether the site is served over HTTPS.
func (c *Config) Secure() bool { return strings.HasPrefix(c.PublicURL, "https://") }

// UserAllowed checks a login against ALLOWED_USERS. email must be empty unless verified.
func (c *Config) UserAllowed(username, email string) bool {
	if len(c.AllowedUsers) == 0 {
		return true
	}
	username, email = strings.ToLower(username), strings.ToLower(email)
	_, domain, _ := strings.Cut(email, "@")
	for _, a := range c.AllowedUsers {
		if a == email || a == domain || (!strings.ContainsAny(a, "@.") && a == username) {
			return true
		}
	}
	return false
}

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}
