package mailbox

import (
	"reflect"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
)

func TestDecodeHeader(t *testing.T) {
	for in, want := range map[string]string{
		"=?ISO-2022-JP?B?GyRCMnE1RBsoQg==?=":            "会議",
		"=?UTF-8?B?44GT44KT?= =?UTF-8?B?44Gr44Gh44Gv?=": "こんにちは",
		"plain subject":            "plain subject",
		"\x83\x65\x83\x58\x83\x67": "テスト", // Shift_JIS without any declaration
	} {
		if got := decodeHeader(in); got != want {
			t.Errorf("decodeHeader(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestParseQuery(t *testing.T) {
	got := parseQuery(`From:hanako -is:unread subject:"来週 の" 請求書 http://x`)
	want := []term{
		{op: "from", val: "hanako"}, {op: "is", val: "unread", not: true}, {op: "subject", val: "来週 の"},
		{val: "請求書"}, {val: "http://x"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func TestMatch(t *testing.T) {
	e := &entry{
		UID: 7, Subject: "12月分の請求書", From: []Address{{Name: "経理部", Email: "Keiri@example.net"}},
		Date: time.Date(2026, 12, 26, 12, 0, 0, 0, time.Local), Size: 3 << 20, Mixed: true, Flags: flagSet([]imap.Flag{imap.FlagSeen}),
	}
	for q, want := range map[string]bool{
		"請求書": true, "from:keiri": true, "-from:keiri": false, "is:unread": false, "has:attachment": true,
		"after:2026/12/26 before:2026/12/27": true, "before:2026/12/26": false, "larger:2m": true, "見積": false, "本文": true,
	} {
		ok := true
		for _, term := range parseQuery(q) {
			ok = ok && term.match(e, map[imap.UID]bool{7: q == "本文"})
		}
		if ok != want {
			t.Errorf("%q: got %v, want %v", q, ok, want)
		}
	}
}

func TestGroup(t *testing.T) {
	es := []*entry{
		{Folder: "INBOX", UID: 3, MessageID: "<c>", Refs: []string{"<a>", "<b>"}, Date: time.Unix(3, 0)},
		{Folder: "INBOX", UID: 1, MessageID: "<a>", Date: time.Unix(1, 0)},
		{Folder: "Sent", UID: 1, MessageID: "<b>", Refs: []string{"<a>"}, Date: time.Unix(2, 0)},
		{Folder: "INBOX", UID: 4, Date: time.Unix(4, 0)},
		{Folder: "INBOX", UID: 5, Date: time.Unix(5, 0)},
	}
	sizes := map[int]int{}
	for _, g := range group(es) {
		sizes[len(g)]++
		if len(g) == 3 && (g[0].MessageID != "<a>" || g[1].MessageID != "<b>" || g[2].MessageID != "<c>") {
			t.Errorf("wrong order: %v", g)
		}
	}
	if want := (map[int]int{3: 1, 1: 2}); !reflect.DeepEqual(sizes, want) {
		t.Errorf("group sizes %v, want %v", sizes, want)
	}
}

func TestSnippet(t *testing.T) {
	if got := snippet("<style>p{}</style><p>A &amp; B</p>\n<p>次\u200b</p>", "html"); got != "A & B 次" {
		t.Errorf("got %q", got)
	}
}
