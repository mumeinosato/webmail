package mailbox

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"html"
	"io"
	"mime/quotedprintable"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/emersion/go-imap/v2"
)

type Attachment struct {
	Folder string   `json:"folder"`
	UID    imap.UID `json:"uid"`
	Part   string   `json:"part"`
	Name   string   `json:"name"`
	Type   string   `json:"type"`
	Size   int64    `json:"size"`
	CID    string   `json:"cid,omitempty"`
	Inline bool     `json:"inline"`
}

type BodyPart struct {
	Type string `json:"type"` // "html" or "text"
	Body string `json:"body"`
}

type Message struct {
	Folder      string       `json:"folder"`
	UID         imap.UID     `json:"uid"`
	Role        string       `json:"role"`
	MessageID   string       `json:"messageId"`
	References  []string     `json:"references"`
	Subject     string       `json:"subject"`
	From        []Address    `json:"from"`
	To          []Address    `json:"to"`
	Cc          []Address    `json:"cc"`
	Bcc         []Address    `json:"bcc"`
	ReplyTo     []Address    `json:"replyTo"`
	Date        time.Time    `json:"date"`
	Unread      bool         `json:"unread"`
	Starred     bool         `json:"starred"`
	Snippet     string       `json:"snippet"`
	Unsubscribe string       `json:"unsubscribe"`
	Body        []BodyPart   `json:"body"`
	Attachments []Attachment `json:"attachments"`
}

const (
	maxTextPart  = 4 << 20
	previewBytes = 3 << 10
	snippetRunes = 180
)

type textPart struct {
	path     []int
	kind     string
	charset  string
	encoding string
	size     int64
}

func partID(path []int) string {
	s := make([]string, len(path))
	for i, n := range path {
		s[i] = strconv.Itoa(n)
	}
	return strings.Join(s, ".")
}

func parsePartID(s string) ([]int, error) {
	var path []int
	for _, p := range strings.Split(s, ".") {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || len(path) > 20 {
			return nil, ErrNotFound
		}
		path = append(path, n)
	}
	return path, nil
}

// analyze picks the text to show and the attachments of a message.
func analyze(bs imap.BodyStructure, folder string, uid imap.UID) (texts []textPart, atts []Attachment) {
	var walk func(bs imap.BodyStructure, path []int) ([]textPart, []Attachment)
	walk = func(bs imap.BodyStructure, path []int) (texts []textPart, atts []Attachment) {
		switch bs := bs.(type) {
		case *imap.BodyStructureMultiPart:
			alternative := strings.EqualFold(bs.Subtype, "alternative")
			for i, child := range bs.Children {
				t, a := walk(child, append(append([]int{}, path...), i+1))
				atts = append(atts, a...)
				if !alternative {
					texts = append(texts, t...)
				} else if len(t) > 0 && (len(texts) == 0 || hasHTML(t) || !hasHTML(texts)) {
					texts = t // later alternatives are richer
				}
			}
		case *imap.BodyStructureSinglePart:
			if len(path) == 0 {
				path = []int{1}
			}
			mediaType := strings.ToLower(bs.MediaType())
			name := partFilename(bs)
			disp := ""
			if d := bs.Disposition(); d != nil {
				disp = strings.ToLower(d.Value)
			}
			if disp != "attachment" && name == "" && (mediaType == "text/plain" || mediaType == "text/html") {
				kind := strings.TrimPrefix(mediaType, "text/")
				if kind == "plain" {
					kind = "text"
				}
				return []textPart{{path, kind, param(bs.Params, "charset"), bs.Encoding, int64(bs.Size)}}, nil
			}
			cid := strings.Trim(strings.TrimSpace(bs.ID), "<>")
			if name == "" {
				switch {
				case mediaType == "message/rfc822":
					name = "message.eml"
					if m := bs.MessageRFC822; m != nil && m.Envelope != nil && m.Envelope.Subject != "" {
						name = decodeHeader(m.Envelope.Subject) + ".eml"
					}
				case mediaType == "text/calendar":
					name = "invite.ics"
				default:
					name = "attachment-" + partID(path)
				}
			}
			size := int64(bs.Size)
			if strings.EqualFold(bs.Encoding, "base64") {
				size = size * 3 / 4 * 76 / 78
			}
			atts = append(atts, Attachment{
				Folder: folder, UID: uid, Part: partID(path), Name: name, Type: mediaType,
				Size: size, CID: cid, Inline: cid != "" && disp != "attachment" && strings.HasPrefix(mediaType, "image/"),
			})
		}
		return texts, atts
	}
	return walk(bs, nil)
}

func hasHTML(ts []textPart) bool {
	for _, t := range ts {
		if t.kind == "html" {
			return true
		}
	}
	return false
}

func param(params map[string]string, name string) string {
	for k, v := range params {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

// paramExt reads a parameter in plain, RFC 2047 or RFC 2231 form.
func paramExt(params map[string]string, name string) string {
	if v := param(params, name+"*"); v != "" {
		return decode2231(v)
	}
	var joined strings.Builder
	extended := false
	for i := 0; ; i++ {
		k := fmt.Sprintf("%s*%d", name, i)
		if v := param(params, k+"*"); v != "" {
			extended = true
			joined.WriteString(v)
		} else if v := param(params, k); v != "" {
			joined.WriteString(v)
		} else {
			break
		}
	}
	if joined.Len() > 0 {
		if extended {
			return decode2231(joined.String())
		}
		return decodeHeader(joined.String())
	}
	return decodeHeader(param(params, name))
}

func decode2231(v string) string {
	parts := strings.SplitN(v, "'", 3)
	charset := ""
	if len(parts) == 3 {
		charset, v = parts[0], parts[2]
	}
	if raw, err := url.PathUnescape(v); err == nil {
		v = raw
	}
	return decodeCharset([]byte(v), charset)
}

func partFilename(bs *imap.BodyStructureSinglePart) string {
	name := ""
	if d := bs.Disposition(); d != nil {
		name = paramExt(d.Params, "filename")
	}
	if name == "" {
		name = paramExt(bs.Params, "name")
	}
	return strings.TrimSpace(strings.NewReplacer("/", "_", "\\", "_").Replace(name))
}

func decodeTransfer(b []byte, encoding string) []byte {
	switch strings.ToLower(encoding) {
	case "base64":
		clean := bytes.Map(func(r rune) rune {
			if r > 0x7f || !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '+' || r == '/') {
				return -1
			}
			return r
		}, b)
		if len(clean)%4 == 1 {
			clean = clean[:len(clean)-1]
		}
		out := make([]byte, base64.RawStdEncoding.DecodedLen(len(clean)))
		n, _ := base64.RawStdEncoding.Decode(out, clean)
		return out[:n]
	case "quoted-printable":
		out, _ := io.ReadAll(quotedprintable.NewReader(bytes.NewReader(b))) // keep what was readable
		return out
	}
	return b
}

func section(path []int, partial *imap.SectionPartial) *imap.FetchItemBodySection {
	return &imap.FetchItemBodySection{Part: path, Peek: true, Partial: partial}
}

// loadPreviews fetches the snippet and attachment names shown in the list.
func (a *Account) loadPreviews(es []*entry) error {
	byFolder := map[string][]*entry{}
	for _, e := range es {
		byFolder[e.Folder] = append(byFolder[e.Folder], e)
	}
	for folder, es := range byFolder {
		if err := a.open(folder); err != nil {
			return err
		}
		byUID := map[imap.UID]*entry{}
		var uids imap.UIDSet
		for _, e := range es {
			byUID[e.UID] = e
			uids.AddNum(e.UID)
		}
		msgs, err := a.c.Fetch(uids, &imap.FetchOptions{UID: true, BodyStructure: &imap.FetchItemBodyStructure{Extended: true}}).Collect()
		if err != nil {
			return err
		}
		// Messages with the same layout share one FETCH.
		type job struct {
			part textPart
			uids imap.UIDSet
		}
		jobs := map[string]*job{}
		parts := map[imap.UID]textPart{}
		for _, m := range msgs {
			e := byUID[m.UID]
			if e == nil || m.BodyStructure == nil {
				continue
			}
			texts, atts := analyze(m.BodyStructure, folder, m.UID)
			e.preview, e.Attachments = true, []Attachment{}
			for _, at := range atts {
				if !at.Inline {
					e.Attachments = append(e.Attachments, at)
				}
			}
			if len(texts) == 0 {
				continue
			}
			parts[m.UID] = texts[0]
			id := partID(texts[0].path)
			if jobs[id] == nil {
				jobs[id] = &job{part: texts[0]}
			}
			jobs[id].uids.AddNum(m.UID)
		}
		for _, j := range jobs {
			size := int64(previewBytes)
			if j.part.kind == "html" {
				size *= 8 // style sheets usually come first
			}
			sec := section(j.part.path, &imap.SectionPartial{Size: size})
			msgs, err := a.c.Fetch(j.uids, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{sec}}).Collect()
			if err != nil {
				return err
			}
			for _, m := range msgs {
				if e := byUID[m.UID]; e != nil && len(m.BodySection) > 0 {
					p := parts[m.UID]
					e.Snippet = snippet(decodeCharset(decodeTransfer(m.BodySection[0].Bytes, p.encoding), p.charset), p.kind)
				}
			}
		}
	}
	return nil
}

var (
	reHidden = regexp.MustCompile(`(?is)<(style|script|head|title)\b.*?(</(style|script|head|title)\s*>|$)|<!--.*?(-->|$)`)
	reTag    = regexp.MustCompile(`(?s)<[^>]*(>|$)`)
	reQuote  = regexp.MustCompile(`(?m)^>.*$`)
)

func snippet(s, kind string) string {
	if kind == "html" {
		s = html.UnescapeString(reTag.ReplaceAllString(reHidden.ReplaceAllString(s, " "), " "))
	} else {
		s = reQuote.ReplaceAllString(s, " ")
	}
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\u034f' || r == '\ufeff' || r == '\u00ad' || r == unicode.ReplacementChar || unicode.Is(unicode.Cf, r):
			return -1 // padding used by newsletters
		case unicode.IsSpace(r):
			return ' '
		case unicode.IsControl(r):
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > snippetRunes {
		s = string(r[:snippetRunes])
	}
	return s
}

var fullHeader = &imap.FetchItemBodySection{Specifier: imap.PartSpecifierHeader, Peek: true}

// Conversation returns every message of the thread that contains ref, oldest first.
func (a *Account) Conversation(ref Ref) ([]*Message, error) {
	var out []*Message
	err := a.do(func() error {
		out = nil
		es, err := a.find(ref)
		if err != nil {
			return err
		}
		byFolder := map[string][]*entry{}
		for _, e := range es {
			byFolder[e.Folder] = append(byFolder[e.Folder], e)
		}
		done := map[*entry]*Message{}
		for folder, es := range byFolder {
			if err := a.open(folder); err != nil {
				return err
			}
			if err := a.fetchMessages(folder, es, done); err != nil {
				return err
			}
		}
		for _, e := range es {
			if m := done[e]; m != nil {
				out = append(out, m)
			}
		}
		if len(out) == 0 {
			return ErrNotFound
		}
		return nil
	})
	return out, err
}

func (a *Account) fetchMessages(folder string, es []*entry, done map[*entry]*Message) error {
	byUID := map[imap.UID]*entry{}
	var uids imap.UIDSet
	for _, e := range es {
		byUID[e.UID] = e
		uids.AddNum(e.UID)
	}
	msgs, err := a.c.Fetch(uids, &imap.FetchOptions{
		UID: true, BodyStructure: &imap.FetchItemBodyStructure{Extended: true},
		BodySection: []*imap.FetchItemBodySection{fullHeader},
	}).Collect()
	if err != nil {
		return err
	}
	for _, m := range msgs {
		e := byUID[m.UID]
		if e == nil || len(m.BodySection) == 0 {
			continue
		}
		h := parseHeader(m.BodySection[0].Bytes)
		msg := &Message{
			Folder: folder, UID: e.UID, Role: a.role(folder), MessageID: e.MessageID, References: e.Refs,
			Subject: e.Subject, From: e.From, To: e.To, Cc: e.Cc, Bcc: h.addresses("Bcc"), ReplyTo: h.addresses("Reply-To"),
			Date: e.Date, Unread: !e.has(imap.FlagSeen), Starred: e.has(imap.FlagFlagged),
			Unsubscribe: unsubscribeLink(h.Get("List-Unsubscribe")), Body: []BodyPart{}, Attachments: []Attachment{},
		}
		if msg.References == nil {
			msg.References = []string{}
		}
		if m.BodyStructure != nil {
			texts, atts := analyze(m.BodyStructure, folder, e.UID)
			msg.Attachments = append(msg.Attachments, atts...)
			var sections []*imap.FetchItemBodySection
			for _, t := range texts {
				sections = append(sections, section(t.path, &imap.SectionPartial{Size: maxTextPart}))
			}
			if len(sections) > 0 {
				bufs, err := a.c.Fetch(imap.UIDSetNum(e.UID), &imap.FetchOptions{UID: true, BodySection: sections}).Collect()
				if err != nil {
					return err
				}
				got := map[string][]byte{}
				for _, buf := range bufs {
					for _, s := range buf.BodySection {
						got[partID(s.Section.Part)] = s.Bytes
					}
				}
				for _, t := range texts {
					body := decodeCharset(decodeTransfer(got[partID(t.path)], t.encoding), t.charset)
					msg.Body = append(msg.Body, BodyPart{Type: t.kind, Body: body})
				}
				msg.Snippet = snippet(msg.Body[0].Body, msg.Body[0].Type)
			}
		}
		done[e] = msg
	}
	return nil
}

var reAngle = regexp.MustCompile(`<([^>]+)>`)

func unsubscribeLink(v string) string {
	mailto := ""
	for _, m := range reAngle.FindAllStringSubmatch(v, -1) {
		link := strings.Join(strings.Fields(m[1]), "")
		if strings.HasPrefix(link, "https://") {
			return link
		}
		if strings.HasPrefix(link, "mailto:") {
			mailto = link
		}
	}
	return mailto
}

// Part returns a decoded attachment.
func (a *Account) Part(ref Ref, id string) (*Attachment, []byte, error) {
	path, err := parsePartID(id)
	if err != nil {
		return nil, nil, err
	}
	var att *Attachment
	var data []byte
	err = a.do(func() error {
		if err := a.open(ref.Folder); err != nil {
			return err
		}
		msgs, err := a.c.Fetch(imap.UIDSetNum(ref.UID), &imap.FetchOptions{UID: true, BodyStructure: &imap.FetchItemBodyStructure{Extended: true}}).Collect()
		if err != nil {
			return err
		}
		if len(msgs) == 0 || msgs[0].BodyStructure == nil {
			return ErrNotFound
		}
		_, atts := analyze(msgs[0].BodyStructure, ref.Folder, ref.UID)
		for _, at := range atts {
			if at.Part == id {
				att = &at
			}
		}
		if att == nil {
			return ErrNotFound
		}
		encoding := ""
		msgs[0].BodyStructure.Walk(func(p []int, bs imap.BodyStructure) bool {
			if s, ok := bs.(*imap.BodyStructureSinglePart); ok && partID(p) == id {
				encoding = s.Encoding
			}
			return true
		})
		bufs, err := a.c.Fetch(imap.UIDSetNum(ref.UID), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{section(path, nil)}}).Collect()
		if err != nil {
			return err
		}
		if len(bufs) == 0 || len(bufs[0].BodySection) == 0 {
			return ErrNotFound
		}
		data = decodeTransfer(bufs[0].BodySection[0].Bytes, encoding)
		return nil
	})
	return att, data, err
}

// Raw returns the message source.
func (a *Account) Raw(ref Ref) ([]byte, error) {
	var data []byte
	err := a.do(func() error {
		if err := a.open(ref.Folder); err != nil {
			return err
		}
		bufs, err := a.c.Fetch(imap.UIDSetNum(ref.UID), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{{Peek: true}}}).Collect()
		if err != nil {
			return err
		}
		if len(bufs) == 0 || len(bufs[0].BodySection) == 0 {
			return ErrNotFound
		}
		data = bufs[0].BodySection[0].Bytes
		return nil
	})
	return data, err
}
