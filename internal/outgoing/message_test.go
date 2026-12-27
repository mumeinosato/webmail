package outgoing

import (
	"strings"
	"testing"
	"time"

	"github.com/mumeinosato/webmail/internal/mailbox"
)

func TestBuild(t *testing.T) {
	m := Message{
		From:    mailbox.Address{Name: "差出人", Email: "me@example.jp"},
		To:      []mailbox.Address{{Name: "A\r\nBcc: evil@example.com", Email: "a@example.jp"}},
		Bcc:     []mailbox.Address{{Email: "secret@example.jp"}, {Email: "A@example.jp"}},
		Subject: "件名\r\nX-Injected: 1", Text: "本文", HTML: `<p>本文<img src="data:image/png;base64,AAAA"></p>`,
		InReplyTo: "<x@y>\r\nX-Injected: 1",
		Files:     []File{{Name: "資料.txt", Type: "text/plain", Data: []byte("x")}},
	}
	to, err := m.Recipients()
	if err != nil || strings.Join(to, ",") != "a@example.jp,secret@example.jp" {
		t.Errorf("recipients %v, %v", to, err)
	}
	raw, err := m.Build("<id@example.jp>", time.Unix(0, 0), false)
	if err != nil {
		t.Fatal(err)
	}
	s := string(raw)
	for _, bad := range []string{"\nX-Injected", "\nBcc:", "secret@", "data:image"} {
		if strings.Contains(s, bad) {
			t.Errorf("the message contains %q:\n%s", bad, s)
		}
	}
	for _, want := range []string{"multipart/mixed", "multipart/related", "multipart/alternative", "Message-Id: <id@example.jp>"} {
		if !strings.Contains(s, want) {
			t.Errorf("the message lacks %q:\n%s", want, s)
		}
	}
	if raw, _ = m.Build("<id@example.jp>", time.Unix(0, 0), true); !strings.Contains(string(raw), "secret@example.jp") {
		t.Error("the stored copy lacks Bcc")
	}
}

func TestRecipientsInvalid(t *testing.T) {
	m := Message{To: []mailbox.Address{{Email: "a@example.jp> SIZE=1"}}}
	if _, err := m.Recipients(); err == nil {
		t.Error("an invalid address was accepted")
	}
}
