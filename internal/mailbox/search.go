package mailbox

import (
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/emersion/go-imap/v2"
)

// term is one condition of a Gmail style query.
type term struct {
	op  string // "", from, to, subject, has, is, in, before, after, larger, smaller
	val string
	not bool
}

var searchOps = map[string]string{
	"from": "from", "to": "to", "cc": "to", "subject": "subject", "has": "has", "is": "is", "in": "in", "label": "in",
	"before": "before", "older": "before", "after": "after", "newer": "after", "older_than": "before", "newer_than": "after",
	"larger": "larger", "smaller": "smaller",
}

func parseQuery(q string) []term {
	var terms []term
	rs := []rune(q)
	for i := 0; i < len(rs); {
		if unicode.IsSpace(rs[i]) {
			i++
			continue
		}
		t := term{}
		if rs[i] == '-' && i+1 < len(rs) && !unicode.IsSpace(rs[i+1]) {
			t.not = true
			i++
		}
		var b strings.Builder
		quoted := false
		for ; i < len(rs) && (quoted || !unicode.IsSpace(rs[i])); i++ {
			switch {
			case rs[i] == '"':
				quoted = !quoted
			case rs[i] == ':' && !quoted && t.op == "" && searchOps[strings.ToLower(b.String())] != "":
				t.op = searchOps[strings.ToLower(b.String())]
				b.Reset()
			default:
				b.WriteRune(rs[i])
			}
		}
		if t.val = strings.ToLower(b.String()); t.val != "" {
			terms = append(terms, t)
		}
	}
	return terms
}

// searchDate reads 2026/12/31, 2026-12-31 or an age such as 7d, 2m, 1y.
func searchDate(v string) (time.Time, bool) {
	for _, layout := range []string{"2006/1/2", "2006-1-2"} {
		if t, err := time.ParseInLocation(layout, v, time.Local); err == nil {
			return t, true
		}
	}
	if len(v) > 1 {
		if n, err := strconv.Atoi(v[:len(v)-1]); err == nil {
			switch v[len(v)-1] {
			case 'd':
				return time.Now().AddDate(0, 0, -n), true
			case 'm':
				return time.Now().AddDate(0, -n, 0), true
			case 'y':
				return time.Now().AddDate(-n, 0, 0), true
			}
		}
	}
	return time.Time{}, false
}

func searchSize(v string) int64 {
	mul := int64(1)
	switch {
	case strings.HasSuffix(v, "m"):
		mul, v = 1<<20, v[:len(v)-1]
	case strings.HasSuffix(v, "k"):
		mul, v = 1<<10, v[:len(v)-1]
	}
	n, _ := strconv.ParseInt(v, 10, 64)
	return n * mul
}

func matchAddr(list []Address, v string) bool {
	for _, a := range list {
		if strings.Contains(strings.ToLower(a.Name), v) || strings.Contains(strings.ToLower(a.Email), v) {
			return true
		}
	}
	return false
}

func (t term) match(e *entry, body map[imap.UID]bool) bool {
	ok := true
	switch t.op {
	case "":
		ok = body[e.UID] || strings.Contains(strings.ToLower(e.Subject), t.val) ||
			matchAddr(e.From, t.val) || matchAddr(e.To, t.val) || matchAddr(e.Cc, t.val)
	case "from":
		ok = matchAddr(e.From, t.val)
	case "to":
		ok = matchAddr(e.To, t.val) || matchAddr(e.Cc, t.val)
	case "subject":
		ok = strings.Contains(strings.ToLower(e.Subject), t.val)
	case "has":
		ok = t.val == "attachment" && (e.Mixed || len(e.Attachments) > 0)
	case "is":
		switch t.val {
		case "unread":
			ok = !e.has(imap.FlagSeen)
		case "read":
			ok = e.has(imap.FlagSeen)
		case "starred":
			ok = e.has(imap.FlagFlagged)
		}
	case "before", "after":
		if d, valid := searchDate(t.val); valid {
			ok = e.Date.Before(d) == (t.op == "before")
		}
	case "larger":
		ok = e.Size > searchSize(t.val)
	case "smaller":
		ok = e.Size < searchSize(t.val)
	}
	return ok != t.not
}

// Search finds conversations. Headers are matched in memory and bodies by the server.
// Without in:, every folder except trash and spam is searched.
func (a *Account) Search(query string) (*Listing, error) {
	var out *Listing
	err := a.do(func() error {
		terms := parseQuery(query)
		scope := ""
		var rest []term
		for _, t := range terms {
			if t.op == "in" && !t.not {
				scope = t.val
			} else if t.op != "in" {
				rest = append(rest, t)
			}
		}
		var names []string
		for _, f := range a.folders {
			switch {
			case !f.Selectable:
			case scope == "anywhere",
				scope == "" && f.Role != RoleTrash && f.Role != RoleSpam,
				scope != "" && (strings.EqualFold(f.Label, scope) || f.Role == scope || strings.EqualFold(f.Name, scope)):
				names = append(names, f.Name)
			}
		}
		var all, hits []*entry
		out = &Listing{}
		for _, name := range names {
			ix, err := a.sync(name, relatedFreshFor)
			if err != nil {
				if isDisconnect(err) {
					return err
				}
				continue
			}
			out.Loading = out.Loading || ix.loading
			bodies := make([]map[imap.UID]bool, len(rest))
			for i, t := range rest {
				if t.op != "" || len(ix.msgs) == 0 {
					continue
				}
				if err := a.open(name); err != nil {
					return err
				}
				res, err := a.c.UIDSearch(&imap.SearchCriteria{Body: []string{t.val}}, nil).Wait()
				if err != nil {
					if isDisconnect(err) {
						return err
					}
					out.Partial = true
					continue
				}
				bodies[i] = map[imap.UID]bool{}
				for _, uid := range res.AllUIDs() {
					bodies[i][uid] = true
				}
			}
		next:
			for _, e := range ix.msgs {
				all = append(all, e)
				for i, t := range rest {
					if !t.match(e, bodies[i]) {
						continue next
					}
				}
				hits = append(hits, e)
			}
		}
		hit := make(map[*entry]bool, len(hits))
		for _, e := range hits {
			hit[e] = true
		}
		if len(hits) == 0 {
			return nil
		}
		for _, g := range group(all) {
			var newest *entry
			for _, e := range g {
				if hit[e] {
					newest = e
				}
			}
			if newest != nil {
				t := a.thread(g, newest.Folder)
				t.ID, t.Date = a.ref(newest).String(), newest.Date
				out.Threads = append(out.Threads, t)
			}
		}
		return nil
	})
	return out, err
}
