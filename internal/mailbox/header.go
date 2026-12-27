package mailbox

import (
	"bufio"
	"bytes"
	"net/mail"
	"net/textproto"
	"regexp"
	"strings"
	"time"
)

type Address struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

type header struct{ textproto.MIMEHeader }

func parseHeader(b []byte) header {
	// A trailing blank line makes the reader accept headers cut short by the server.
	r := textproto.NewReader(bufio.NewReader(bytes.NewReader(append(bytes.TrimRight(b, "\r\n"), "\r\n\r\n"...))))
	h, _ := r.ReadMIMEHeader()
	if h == nil {
		h = textproto.MIMEHeader{}
	}
	return header{h}
}

func (h header) text(name string) string { return strings.TrimSpace(decodeHeader(h.Get(name))) }

func (h header) addresses(name string) []Address {
	return ParseAddresses(strings.Join(h.Values(name), ", "))
}

var addrParser = mail.AddressParser{WordDecoder: wordDecoder}

// ParseAddresses parses an address list and tolerates the malformed ones found in real mail.
func ParseAddresses(raw string) []Address {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []Address{}
	}
	out := []Address{}
	if list, err := addrParser.ParseList(raw); err == nil {
		for _, a := range list {
			out = append(out, Address{Name: decodeHeader(a.Name), Email: a.Address})
		}
		return out
	}
	for _, part := range splitAddresses(raw) {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if i, j := strings.LastIndexByte(part, '<'), strings.LastIndexByte(part, '>'); i >= 0 && j > i {
			name := strings.Trim(strings.TrimSpace(decodeHeader(part[:i])), `"`)
			out = append(out, Address{Name: name, Email: strings.TrimSpace(part[i+1 : j])})
		} else {
			out = append(out, Address{Email: decodeHeader(part)})
		}
	}
	return out
}

func splitAddresses(s string) []string {
	var parts []string
	quoted, start := false, 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			quoted = !quoted
		case ',':
			if !quoted {
				parts = append(parts, s[start:i])
				start = i + 1
			}
		}
	}
	return append(parts, s[start:])
}

var msgIDPattern = regexp.MustCompile(`<[^<>\s]+>`)

func messageIDs(values ...string) []string {
	var ids []string
	for _, v := range values {
		ids = append(ids, msgIDPattern.FindAllString(v, -1)...)
	}
	return ids
}

func (h header) date(fallback time.Time) time.Time {
	t, err := mail.ParseDate(strings.TrimSpace(h.Get("Date")))
	if err != nil || t.Year() < 1980 || t.After(time.Now().Add(48*time.Hour)) {
		return fallback
	}
	return t
}
