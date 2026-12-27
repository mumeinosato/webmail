// Package mailserver describes and dials IMAP and SMTP servers.
package mailserver

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"syscall"
	"time"
)

// TLS modes.
const (
	TLSImplicit = "tls"
	TLSStart    = "starttls"
	TLSNone     = "none"
)

type Endpoint struct {
	Host string `json:"host"`
	Port int    `json:"port"`
	TLS  string `json:"tls"`
}

type Server struct {
	IMAP Endpoint `json:"imap"`
	SMTP Endpoint `json:"smtp"`
	// Custom marks a host typed by a user. It may not reach private networks.
	Custom bool `json:"custom,omitempty"`
}

// Preset is a server the administrator offers.
type Preset struct {
	ID   string   `json:"id"`
	Name string   `json:"name"`
	IMAP Endpoint `json:"imap"`
	SMTP Endpoint `json:"smtp"`
}

func (p *Preset) Normalize() error {
	if p.IMAP.Host == "" {
		return errors.New("imap.host is required")
	}
	if p.SMTP.Host == "" {
		p.SMTP.Host = p.IMAP.Host
	}
	if p.ID == "" {
		p.ID = p.IMAP.Host
	}
	if p.Name == "" {
		p.Name = p.IMAP.Host
	}
	if err := p.IMAP.normalize(993); err != nil {
		return fmt.Errorf("imap: %w", err)
	}
	if err := p.SMTP.normalize(465); err != nil {
		return fmt.Errorf("smtp: %w", err)
	}
	return nil
}

func (e *Endpoint) normalize(port int) error {
	if e.Port == 0 {
		e.Port = port
	}
	if e.TLS == "" {
		e.TLS = TLSImplicit
		if e.Port == 143 || e.Port == 587 {
			e.TLS = TLSStart
		}
	}
	if e.TLS != TLSImplicit && e.TLS != TLSStart && e.TLS != TLSNone {
		return errors.New("tls must be tls, starttls or none")
	}
	if e.Port < 1 || e.Port > 65535 {
		return errors.New("invalid port")
	}
	return nil
}

// ValidateCustom checks a server typed by a user.
func (s *Server) ValidateCustom() error {
	p := Preset{IMAP: s.IMAP, SMTP: s.SMTP}
	if err := p.Normalize(); err != nil {
		return err
	}
	s.IMAP, s.SMTP, s.Custom = p.IMAP, p.SMTP, true
	if s.IMAP.TLS == TLSNone || s.SMTP.TLS == TLSNone {
		return errors.New("an encrypted connection is required")
	}
	if s.IMAP.Port != 993 && s.IMAP.Port != 143 {
		return errors.New("the IMAP port must be 993 or 143")
	}
	if s.SMTP.Port != 465 && s.SMTP.Port != 587 {
		return errors.New("the SMTP port must be 465 or 587")
	}
	return nil
}

func (e Endpoint) Address() string { return net.JoinHostPort(e.Host, strconv.Itoa(e.Port)) }

func (e Endpoint) TLSConfig() *tls.Config {
	return &tls.Config{ServerName: e.Host, MinVersion: tls.VersionTLS12}
}

// Dial opens the connection, including the handshake for implicit TLS.
func (e Endpoint) Dial(ctx context.Context, custom bool) (net.Conn, error) {
	d := &net.Dialer{Timeout: 10 * time.Second}
	if custom {
		d.Control = publicOnly
	}
	if e.TLS == TLSImplicit {
		return (&tls.Dialer{NetDialer: d, Config: e.TLSConfig()}).DialContext(ctx, "tcp", e.Address())
	}
	return d.DialContext(ctx, "tcp", e.Address())
}

var errPrivate = errors.New("the server address is not public")

var blocked = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("2002::/16"),
}

// publicOnly runs after name resolution, so a DNS name cannot point inside the network.
func publicOnly(_, address string, _ syscall.RawConn) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	ip := ap.Addr().Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return errPrivate
	}
	for _, p := range blocked {
		if p.Contains(ip) {
			return errPrivate
		}
	}
	return nil
}
