package mailbox

import (
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
)

// entry is the indexed header of one message.
type entry struct {
	Folder       string
	UID          imap.UID
	MessageID    string
	Refs         []string
	Subject      string
	From, To, Cc []Address
	Date         time.Time
	Size         int64
	Flags        map[imap.Flag]bool
	Mixed        bool // multipart/mixed: probably has attachments

	preview     bool
	Snippet     string
	Attachments []Attachment
}

func (e *entry) has(f imap.Flag) bool { return e.Flags[canonicalFlag(f)] }

func canonicalFlag(f imap.Flag) imap.Flag { return imap.Flag(strings.ToLower(string(f))) }

func flagSet(flags []imap.Flag) map[imap.Flag]bool {
	m := make(map[imap.Flag]bool, len(flags))
	for _, f := range flags {
		m[canonicalFlag(f)] = true
	}
	return m
}

type index struct {
	validity uint32
	msgs     map[imap.UID]*entry
	synced   time.Time
	loading  bool // older messages are still being fetched
}

const (
	firstBatch = 500
	batchSize  = 500
	// A list request within this time reuses the flags already known.
	freshFor = 10 * time.Second
	// Folders that only contribute to conversations are refreshed less often.
	relatedFreshFor = 3 * time.Minute
)

var headerSection = &imap.FetchItemBodySection{
	Specifier:    imap.PartSpecifierHeader,
	HeaderFields: []string{"From", "To", "Cc", "Subject", "Date", "Message-ID", "References", "In-Reply-To", "Content-Type"},
	Peek:         true,
}

// touch makes the next sync reload the folder.
func (a *Account) touch(names ...string) {
	for _, n := range names {
		if ix := a.idx[n]; ix != nil {
			ix.synced = time.Time{}
		}
	}
}

// sync brings the index of a folder up to date.
func (a *Account) sync(name string, maxAge time.Duration) (*index, error) {
	ix := a.idx[name]
	if ix != nil && time.Since(ix.synced) < maxAge {
		return ix, nil
	}
	sel, err := a.selectFolder(name)
	if err != nil {
		return nil, err
	}
	if ix == nil || ix.validity != sel.UIDValidity {
		ix = &index{validity: sel.UIDValidity, msgs: map[imap.UID]*entry{}}
		a.idx[name] = ix
	}
	seen := make(map[imap.UID]bool, sel.NumMessages)
	var missing []imap.UID
	if sel.NumMessages > 0 {
		var all imap.UIDSet
		all.AddRange(1, 0)
		msgs, err := a.c.Fetch(all, &imap.FetchOptions{UID: true, Flags: true}).Collect()
		if err != nil {
			return nil, err
		}
		for _, m := range msgs {
			if m.UID == 0 {
				continue
			}
			flags := flagSet(m.Flags)
			if flags[canonicalFlag(imap.FlagDeleted)] {
				continue
			}
			seen[m.UID] = true
			if e := ix.msgs[m.UID]; e != nil {
				e.Flags = flags
			} else {
				missing = append(missing, m.UID)
			}
		}
	}
	for uid := range ix.msgs {
		if !seen[uid] {
			delete(ix.msgs, uid)
		}
	}
	slices.SortFunc(missing, func(x, y imap.UID) int { return int(int64(y) - int64(x)) })
	n := min(len(missing), firstBatch)
	if err := a.fetchHeaders(name, ix, missing[:n]); err != nil {
		return nil, err
	}
	if len(missing) > n && !ix.loading {
		ix.loading = true
		go a.loadRest(name, ix, missing[n:])
	}
	ix.synced = time.Now()
	return ix, nil
}

// loadRest fetches older headers in batches and lets other requests run in between.
func (a *Account) loadRest(name string, ix *index, uids []imap.UID) {
	for len(uids) > 0 {
		n := min(len(uids), batchSize)
		stop := false
		err := a.do(func() error {
			if a.idx[name] != ix {
				stop = true
				return nil
			}
			if err := a.open(name); err != nil {
				return err
			}
			return a.fetchHeaders(name, ix, uids[:n])
		})
		if err != nil {
			slog.Warn("loading older messages failed", "err", err)
		}
		if err != nil || stop {
			break
		}
		uids = uids[n:]
		time.Sleep(20 * time.Millisecond)
	}
	a.mu.Lock()
	ix.loading = false
	a.mu.Unlock()
}

func (a *Account) fetchHeaders(folder string, ix *index, uids []imap.UID) error {
	if len(uids) == 0 {
		return nil
	}
	msgs, err := a.c.Fetch(imap.UIDSetNum(uids...), &imap.FetchOptions{
		UID: true, Flags: true, InternalDate: true, RFC822Size: true,
		BodySection: []*imap.FetchItemBodySection{headerSection},
	}).Collect()
	if err != nil {
		return err
	}
	for _, m := range msgs {
		if m.UID == 0 || len(m.BodySection) == 0 {
			continue
		}
		h := parseHeader(m.BodySection[0].Bytes)
		e := &entry{
			Folder: folder, UID: m.UID, Subject: h.text("Subject"),
			From: h.addresses("From"), To: h.addresses("To"), Cc: h.addresses("Cc"),
			Date: h.date(m.InternalDate), Size: m.RFC822Size, Flags: flagSet(m.Flags),
			Mixed: strings.HasPrefix(strings.ToLower(strings.TrimSpace(h.Get("Content-Type"))), "multipart/mixed"),
			Refs:  messageIDs(h.Get("References"), h.Get("In-Reply-To")),
		}
		if ids := messageIDs(h.Get("Message-Id")); len(ids) > 0 {
			e.MessageID = ids[0]
		}
		ix.msgs[m.UID] = e
	}
	return nil
}
