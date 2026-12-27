// A tiny SMTP server for development. It checks the password and puts the mail into the
// recipient's inbox over IMAP. Unknown recipients are accepted and only logged.
package main

import (
	"bytes"
	"errors"
	"flag"
	"io"
	"log"
	"strings"

	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

var imapAddr = flag.String("imap", "localhost:1143", "IMAP server that receives the mail")

const password = "password"

type session struct {
	authed bool
	to     []string
}

func (s *session) AuthMechanisms() []string { return []string{sasl.Plain} }

func (s *session) Auth(string) (sasl.Server, error) {
	return sasl.NewPlainServer(func(_, _, pass string) error {
		if pass != password {
			return errors.New("wrong password")
		}
		s.authed = true
		return nil
	}), nil
}

func (s *session) Mail(string, *smtp.MailOptions) error {
	if !s.authed {
		return smtp.ErrAuthRequired
	}
	return nil
}

func (s *session) Rcpt(to string, _ *smtp.RcptOptions) error {
	if strings.HasPrefix(to, "bounce@") {
		return &smtp.SMTPError{Code: 550, EnhancedCode: smtp.EnhancedCode{5, 1, 1}, Message: "User unknown"}
	}
	s.to = append(s.to, to)
	return nil
}

func (s *session) Data(r io.Reader) error {
	msg, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	for _, to := range s.to {
		log.Printf("mail for %s: %v", to, deliver(to, msg))
	}
	return nil
}

func deliver(to string, msg []byte) error {
	c, err := imapclient.DialInsecure(*imapAddr, nil)
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.Login(to, password).Wait(); err != nil {
		return err
	}
	cmd := c.Append("INBOX", int64(len(msg)), nil)
	if _, err := bytes.NewReader(msg).WriteTo(cmd); err != nil {
		return err
	}
	if err := cmd.Close(); err != nil {
		return err
	}
	_, err = cmd.Wait()
	return err
}

func (s *session) Reset()        { s.to = nil }
func (s *session) Logout() error { return nil }

func main() {
	listen := flag.String("listen", ":1025", "address to listen on")
	flag.Parse()
	srv := smtp.NewServer(smtp.BackendFunc(func(*smtp.Conn) (smtp.Session, error) { return &session{}, nil }))
	srv.Addr, srv.Domain, srv.AllowInsecureAuth = *listen, "localhost", true
	log.Printf("SMTP on %s", *listen)
	log.Fatal(srv.ListenAndServe())
}
