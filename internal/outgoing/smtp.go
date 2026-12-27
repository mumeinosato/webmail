package outgoing

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"

	"github.com/mumeinosato/webmail/internal/mailserver"
)

var ErrAuth = errors.New("the SMTP server rejected the login")

func NewMessageID(address string) string {
	b := make([]byte, 16)
	rand.Read(b)
	_, domain, _ := strings.Cut(address, "@")
	return fmt.Sprintf("<%d.%s@%s>", time.Now().Unix(), hex.EncodeToString(b), domain)
}

func login(ctx context.Context, srv mailserver.Server, user, password string) (*smtp.Client, error) {
	ep := srv.SMTP
	conn, err := ep.Dial(ctx, srv.Custom)
	if err != nil {
		return nil, err
	}
	var c *smtp.Client
	if ep.TLS == mailserver.TLSStart {
		if c, err = smtp.NewClientStartTLS(conn, ep.TLSConfig()); err != nil {
			conn.Close()
			return nil, err
		}
	} else {
		c = smtp.NewClient(conn)
	}
	c.CommandTimeout, c.SubmissionTimeout = time.Minute, 5*time.Minute
	if ok, mechanisms := c.Extension("AUTH"); ok {
		var auth sasl.Client = sasl.NewPlainClient("", user, password)
		if m := strings.Fields(strings.ToUpper(mechanisms)); !contains(m, "PLAIN") && contains(m, "LOGIN") {
			auth = sasl.NewLoginClient(user, password)
		}
		if err := c.Auth(auth); err != nil {
			c.Close()
			return nil, errors.Join(ErrAuth, err)
		}
	} else if err := c.Noop(); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// Check logs in once to verify the settings.
func Check(ctx context.Context, srv mailserver.Server, user, password string) error {
	c, err := login(ctx, srv, user, password)
	if err != nil {
		return err
	}
	return c.Quit()
}

func Send(ctx context.Context, srv mailserver.Server, user, password, from string, to []string, msg []byte) error {
	c, err := login(ctx, srv, user, password)
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.SendMail(from, to, bytes.NewReader(msg)); err != nil {
		return err
	}
	_ = c.Quit() // the message is already accepted
	return nil
}
