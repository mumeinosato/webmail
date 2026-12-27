package mailbox

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
)

// Ref points at one message.
type Ref struct {
	Account int64    `json:"account"`
	Folder  string   `json:"folder"`
	UID     imap.UID `json:"uid"`
}

func (r Ref) String() string { return fmt.Sprintf("%d:%s:%d", r.Account, r.Folder, r.UID) }

type Participant struct {
	Address
	Unread bool `json:"unread"`
	Draft  bool `json:"draft"`
}

// Thread is a row of the message list.
type Thread struct {
	Account      int64         `json:"account"`
	ID           string        `json:"id"`
	Subject      string        `json:"subject"`
	Snippet      string        `json:"snippet"`
	Participants []Participant `json:"participants"`
	Recipients   []Address     `json:"recipients"`
	Date         time.Time     `json:"date"`
	Count        int           `json:"count"`
	Unread       bool          `json:"unread"`
	Starred      bool          `json:"starred"`
	Folders      []string      `json:"folders"`
	Refs         []Ref         `json:"refs"`
	Attachments  []Attachment  `json:"attachments"`
	Draft        *Ref          `json:"draft,omitempty"`

	msgs []*entry
}

// Listing holds every matching conversation of one account, without previews.
type Listing struct {
	Threads []*Thread
	Loading bool // older messages are still being indexed
	Partial bool // the server could not search the message bodies
}

// related lists the folders whose messages join conversations with the given one.
// Trash and spam stay on their own.
func (a *Account) related(name string) []string {
	role := a.role(name)
	if role == RoleTrash || role == RoleSpam {
		return []string{name}
	}
	names := []string{name}
	for _, r := range []string{RoleInbox, RoleSent, RoleDrafts, RoleArchive} {
		if f := a.roleFolder(r); f != nil && f.Name != name {
			names = append(names, f.Name)
		}
	}
	return names
}

func (a *Account) entries(name string, maxAge time.Duration) (es []*entry, loading bool, err error) {
	names := a.related(name)
	// The listed folder goes last so that it stays selected for the previews.
	for _, n := range slices.Backward(names) {
		age := relatedFreshFor
		if n == name {
			age = maxAge
		}
		ix, err := a.sync(n, age)
		if err != nil {
			if n != name && !isDisconnect(err) {
				continue
			}
			return nil, false, err
		}
		loading = loading || ix.loading
		for _, e := range ix.msgs {
			es = append(es, e)
		}
	}
	return es, loading, nil
}

// group joins messages that reference each other (union-find over Message-IDs).
func group(es []*entry) [][]*entry {
	parent := make(map[string]string, len(es)*2)
	var find func(string) string
	find = func(x string) string {
		p, ok := parent[x]
		if !ok {
			parent[x] = x
			return x
		}
		if p == x {
			return x
		}
		r := find(p)
		parent[x] = r
		return r
	}
	key := func(e *entry) string {
		if e.MessageID != "" {
			return e.MessageID
		}
		return fmt.Sprintf("%s\x00%d", e.Folder, e.UID)
	}
	for _, e := range es {
		k := find(key(e))
		for _, r := range e.Refs {
			if rk := find(r); rk != k {
				parent[rk] = k
			}
		}
	}
	groups := map[string][]*entry{}
	for _, e := range es {
		k := find(key(e))
		groups[k] = append(groups[k], e)
	}
	out := make([][]*entry, 0, len(groups))
	for _, g := range groups {
		slices.SortFunc(g, func(x, y *entry) int {
			return cmp.Or(x.Date.Compare(y.Date), cmp.Compare(x.Folder, y.Folder), cmp.Compare(x.UID, y.UID))
		})
		out = append(out, g)
	}
	return out
}

func (a *Account) ref(e *entry) Ref { return Ref{a.cfg.ID, e.Folder, e.UID} }

func (a *Account) thread(msgs []*entry, folder string) *Thread {
	t := &Thread{Account: a.cfg.ID, Count: len(msgs), msgs: msgs, Attachments: []Attachment{}, Refs: []Ref{}, Participants: []Participant{}, Recipients: []Address{}}
	seen := map[string]int{}
	var anchor *entry
	for _, e := range msgs {
		t.Refs = append(t.Refs, a.ref(e))
		if !slices.Contains(t.Folders, e.Folder) {
			t.Folders = append(t.Folders, e.Folder)
		}
		unread := !e.has(imap.FlagSeen)
		draft := a.role(e.Folder) == RoleDrafts
		if draft {
			unread = false
			r := a.ref(e)
			t.Draft = &r
		}
		t.Unread = t.Unread || unread
		t.Starred = t.Starred || e.has(imap.FlagFlagged)
		if e.Folder == folder || anchor == nil {
			anchor = e
		}
		p := Participant{Unread: unread, Draft: draft}
		if len(e.From) > 0 {
			p.Address = e.From[0]
		}
		k := strings.ToLower(p.Email)
		if draft {
			k = "\x00draft"
		}
		if i, ok := seen[k]; ok {
			t.Participants[i].Unread = t.Participants[i].Unread || unread
		} else {
			seen[k] = len(t.Participants)
			t.Participants = append(t.Participants, p)
		}
	}
	t.ID = a.ref(anchor).String()
	t.Subject = msgs[0].Subject
	t.Date = anchor.Date // the newest message inside the listed folder
	t.Recipients = append(t.Recipients, anchor.To...)
	return t
}

// List returns the conversations of a folder given by name or role.
func (a *Account) List(folder string, refresh bool) (*Listing, error) {
	var out *Listing
	err := a.do(func() error {
		out = &Listing{}
		name := folder
		if a.folderByName(folder) == nil {
			f := a.roleFolder(folder)
			if f == nil {
				if _, known := roleCreate[folder]; known {
					return nil // created when the first message goes there
				}
				return ErrNotFound
			}
			name = f.Name
		}
		maxAge := freshFor
		if refresh {
			maxAge = 0
		}
		es, loading, err := a.entries(name, maxAge)
		if err != nil {
			return err
		}
		out.Loading = loading
		for _, g := range group(es) {
			if slices.ContainsFunc(g, func(e *entry) bool { return e.Folder == name }) {
				out.Threads = append(out.Threads, a.thread(g, name))
			}
		}
		return nil
	})
	return out, err
}

// SortThreads puts the newest conversation first.
func SortThreads(threads []*Thread) {
	slices.SortFunc(threads, func(x, y *Thread) int {
		return cmp.Or(y.Date.Compare(x.Date), cmp.Compare(x.ID, y.ID))
	})
}

// Preview fills in the snippets and attachments of threads from this account.
func (a *Account) Preview(threads []*Thread) error {
	return a.do(func() error {
		var need []*entry
		for _, t := range threads {
			for _, e := range t.msgs {
				if !e.preview && (e == t.msgs[len(t.msgs)-1] || e.Mixed) {
					need = append(need, e)
				}
			}
		}
		err := a.loadPreviews(need)
		for _, t := range threads {
			t.Snippet = t.msgs[len(t.msgs)-1].Snippet
			t.Attachments = []Attachment{}
			for _, e := range t.msgs {
				t.Attachments = append(t.Attachments, e.Attachments...)
			}
		}
		return err
	})
}

// find returns the conversation that contains a message.
func (a *Account) find(ref Ref) ([]*entry, error) {
	es, _, err := a.entries(ref.Folder, freshFor)
	if err != nil {
		return nil, err
	}
	for _, g := range group(es) {
		for _, e := range g {
			if e.Folder == ref.Folder && e.UID == ref.UID {
				return g, nil
			}
		}
	}
	return nil, ErrNotFound
}
