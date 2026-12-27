// Package outgoing builds messages and hands them to the SMTP server.
package outgoing

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/mail"
	"regexp"
	"strings"
	"time"

	"github.com/emersion/go-message"
	gomail "github.com/emersion/go-message/mail"

	"github.com/mumeinosato/webmail/internal/mailbox"
)

type File struct {
	Name string
	Type string
	Data []byte
}

type Message struct {
	From       mailbox.Address   `json:"-"`
	To         []mailbox.Address `json:"to"`
	Cc         []mailbox.Address `json:"cc"`
	Bcc        []mailbox.Address `json:"bcc"`
	Subject    string            `json:"subject"`
	HTML       string            `json:"html"`
	Text       string            `json:"text"`
	InReplyTo  string            `json:"inReplyTo"`
	References []string          `json:"references"`
	Files      []File            `json:"-"`
}

var ErrAddress = errors.New("invalid address")

// Recipients returns the envelope addresses without duplicates.
func (m *Message) Recipients() ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, list := range [][]mailbox.Address{m.To, m.Cc, m.Bcc} {
		for _, a := range list {
			p, err := mail.ParseAddress("<" + a.Email + ">")
			if err != nil {
				return nil, fmt.Errorf("%w: %s", ErrAddress, a.Email)
			}
			if k := strings.ToLower(p.Address); !seen[k] {
				seen[k] = true
				out = append(out, p.Address)
			}
		}
	}
	return out, nil
}

func clean(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s))
}

func addressList(list []mailbox.Address) []*gomail.Address {
	out := make([]*gomail.Address, 0, len(list))
	for _, a := range list {
		if email := clean(a.Email); email != "" {
			out = append(out, &gomail.Address{Name: clean(a.Name), Address: email})
		}
	}
	return out
}

var (
	reDataImage = regexp.MustCompile(`(?i)(<img\b[^>]*?\ssrc=")data:(image/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)"`)
	reMessageID = regexp.MustCompile(`^<[^<>\s]+>$`)
)

type inline struct {
	cid, typ string
	data     []byte
}

// extractInline turns pasted data: images into inline parts, which other clients can show.
func extractInline(html, domain string) (string, []inline) {
	var parts []inline
	html = reDataImage.ReplaceAllStringFunc(html, func(s string) string {
		m := reDataImage.FindStringSubmatch(s)
		data, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(m[3]), ""))
		if err != nil {
			return s
		}
		cid := fmt.Sprintf("img%d.%d@%s", len(parts)+1, time.Now().UnixNano(), domain)
		parts = append(parts, inline{cid, strings.ToLower(m[2]), data})
		return m[1] + "cid:" + cid + `"`
	})
	return html, parts
}

// Build returns the message source. Bcc is only written when withBcc is set, for the
// copies kept in the sender's own folders.
func (m *Message) Build(id string, date time.Time, withBcc bool) ([]byte, error) {
	_, domain, _ := strings.Cut(m.From.Email, "@")

	var h gomail.Header
	h.SetDate(date)
	h.SetAddressList("From", addressList([]mailbox.Address{m.From}))
	if len(m.To) > 0 {
		h.SetAddressList("To", addressList(m.To))
	}
	if len(m.Cc) > 0 {
		h.SetAddressList("Cc", addressList(m.Cc))
	}
	if withBcc && len(m.Bcc) > 0 {
		h.SetAddressList("Bcc", addressList(m.Bcc))
	}
	h.SetSubject(clean(m.Subject))
	h.Set("Message-Id", id)
	if reMessageID.MatchString(m.InReplyTo) {
		h.Set("In-Reply-To", m.InReplyTo)
	}
	var refs []string
	for _, r := range m.References {
		if reMessageID.MatchString(r) {
			refs = append(refs, r)
		}
	}
	if len(refs) > 30 {
		refs = append(refs[:1:1], refs[len(refs)-29:]...)
	}
	if len(refs) > 0 {
		h.Set("References", strings.Join(refs, " "))
	}

	html, images := extractInline(m.HTML, domain)
	body := func(create func(message.Header) (*message.Writer, error)) error {
		return writeBody(create, m.Text, html, images)
	}

	var buf bytes.Buffer
	if len(m.Files) == 0 {
		err := body(func(part message.Header) (*message.Writer, error) {
			for f := part.Fields(); f.Next(); {
				h.Set(f.Key(), f.Value())
			}
			return message.CreateWriter(&buf, h.Header)
		})
		return buf.Bytes(), err
	}
	h.SetContentType("multipart/mixed", nil)
	w, err := message.CreateWriter(&buf, h.Header)
	if err != nil {
		return nil, err
	}
	if err := body(w.CreatePart); err != nil {
		return nil, err
	}
	for _, f := range m.Files {
		var ph message.Header
		typ, _, err := mime.ParseMediaType(f.Type)
		if err != nil || strings.HasPrefix(typ, "multipart/") || strings.HasPrefix(typ, "message/") {
			typ = "application/octet-stream"
		}
		name := clean(f.Name)
		// The encoded name parameter helps clients that do not read RFC 2231.
		ph.SetContentType(typ, map[string]string{"name": mime.BEncoding.Encode("utf-8", name)})
		ph.SetContentDisposition("attachment", map[string]string{"filename": name})
		if err := writePart(w.CreatePart, ph, f.Data, "base64"); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

type creator = func(message.Header) (*message.Writer, error)

func writePart(create creator, h message.Header, data []byte, encoding string) error {
	h.Set("Content-Transfer-Encoding", encoding)
	w, err := create(h)
	if err != nil {
		return err
	}
	if _, err := io.Copy(w, bytes.NewReader(data)); err != nil {
		return err
	}
	return w.Close()
}

func writeText(create creator, typ, s string) error {
	var h message.Header
	h.SetContentType(typ, map[string]string{"charset": "utf-8"})
	encoding := "base64"
	if ascii := strings.IndexFunc(s, func(r rune) bool { return r > 0x7e }) < 0; ascii {
		encoding = "quoted-printable"
	}
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\n", "\r\n")
	return writePart(create, h, []byte(s), encoding)
}

func writeBody(create creator, text, html string, images []inline) error {
	if html == "" {
		return writeText(create, "text/plain", text)
	}
	alternative := func(create creator) error {
		var h message.Header
		h.SetContentType("multipart/alternative", nil)
		w, err := create(h)
		if err != nil {
			return err
		}
		if err := writeText(w.CreatePart, "text/plain", text); err != nil {
			return err
		}
		if err := writeText(w.CreatePart, "text/html", html); err != nil {
			return err
		}
		return w.Close()
	}
	if len(images) == 0 {
		return alternative(create)
	}
	var h message.Header
	h.SetContentType("multipart/related", nil)
	w, err := create(h)
	if err != nil {
		return err
	}
	if err := alternative(w.CreatePart); err != nil {
		return err
	}
	for i, img := range images {
		var ph message.Header
		_, ext, _ := strings.Cut(img.typ, "/")
		name := fmt.Sprintf("image%d.%s", i+1, ext)
		ph.SetContentType(img.typ, map[string]string{"name": name})
		ph.SetContentDisposition("inline", map[string]string{"filename": name})
		ph.Set("Content-Id", "<"+img.cid+">")
		if err := writePart(w.CreatePart, ph, img.data, "base64"); err != nil {
			return err
		}
	}
	return w.Close()
}
