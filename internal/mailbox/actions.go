package mailbox

import (
	"bytes"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
)

// Flags the interface may change.
var editableFlags = map[string]imap.Flag{
	"seen": imap.FlagSeen, "flagged": imap.FlagFlagged, "answered": imap.FlagAnswered,
}

func byFolder(refs []Ref) map[string][]imap.UID {
	m := map[string][]imap.UID{}
	for _, r := range refs {
		m[r.Folder] = append(m[r.Folder], r.UID)
	}
	return m
}

func (a *Account) SetFlag(refs []Ref, flag string, on bool) error {
	f, ok := editableFlags[flag]
	if !ok {
		return ErrNotFound
	}
	op := imap.StoreFlagsAdd
	if !on {
		op = imap.StoreFlagsDel
	}
	return a.do(func() error {
		for folder, uids := range byFolder(refs) {
			if err := a.open(folder); err != nil {
				return err
			}
			if err := a.c.Store(imap.UIDSetNum(uids...), &imap.StoreFlags{Op: op, Silent: true, Flags: []imap.Flag{f}}, nil).Close(); err != nil {
				return err
			}
			if ix := a.idx[folder]; ix != nil {
				for _, uid := range uids {
					if e := ix.msgs[uid]; e != nil {
						if on {
							e.Flags[canonicalFlag(f)] = true
						} else {
							delete(e.Flags, canonicalFlag(f))
						}
					}
				}
			}
		}
		return nil
	})
}

// Moved tells the client how to undo a move.
type Moved struct {
	From string `json:"from"`
	Refs []Ref  `json:"refs"` // new positions, empty if the server does not report them
}

// move never runs a plain EXPUNGE, which would also remove messages that other
// clients only marked as deleted.
func (a *Account) move(set imap.NumSet, to string) error {
	_, err := a.moveData(set, to)
	return err
}

func (a *Account) moveData(set imap.NumSet, to string) (imap.NumSet, error) {
	caps := a.c.Caps()
	if caps.Has(imap.CapMove) || caps.Has(imap.CapUIDPlus) {
		d, err := a.c.Move(set, to).Wait()
		if err != nil {
			return nil, err
		}
		return d.DestUIDs, nil
	}
	if _, err := a.c.Copy(set, to).Wait(); err != nil {
		return nil, err
	}
	return nil, a.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{imap.FlagDeleted}}, nil).Close()
}

// Move moves messages to a folder given by name or role.
func (a *Account) Move(refs []Ref, target string) ([]Moved, error) {
	out := []Moved{}
	err := a.doOnce(func() error {
		to, err := a.resolve(target)
		if err != nil {
			return err
		}
		for folder, uids := range byFolder(refs) {
			if folder == to {
				continue
			}
			if err := a.open(folder); err != nil {
				return err
			}
			dest, err := a.moveData(imap.UIDSetNum(uids...), to)
			if err != nil {
				return err
			}
			m := Moved{From: folder, Refs: []Ref{}}
			if set, ok := dest.(imap.UIDSet); ok {
				if nums, ok := set.Nums(); ok {
					for _, uid := range nums {
						m.Refs = append(m.Refs, Ref{a.cfg.ID, to, uid})
					}
				}
			}
			out = append(out, m)
			if ix := a.idx[folder]; ix != nil {
				for _, uid := range uids {
					delete(ix.msgs, uid)
				}
			}
			a.touch(to)
		}
		return nil
	})
	return out, err
}

// Delete removes messages for good. Only trash, spam and drafts are allowed.
func (a *Account) Delete(refs []Ref) error {
	return a.do(func() error {
		for folder, uids := range byFolder(refs) {
			switch a.role(folder) {
			case RoleTrash, RoleSpam, RoleDrafts:
			default:
				return ErrNotFound
			}
			if err := a.open(folder); err != nil {
				return err
			}
			if err := a.expunge(imap.UIDSetNum(uids...)); err != nil {
				return err
			}
			if ix := a.idx[folder]; ix != nil {
				for _, uid := range uids {
					delete(ix.msgs, uid)
				}
			}
		}
		return nil
	})
}

func (a *Account) expunge(set imap.UIDSet) error {
	if err := a.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{imap.FlagDeleted}}, nil).Close(); err != nil {
		return err
	}
	if a.c.Caps().Has(imap.CapUIDPlus) {
		return a.c.UIDExpunge(set).Close()
	}
	return nil // hidden by the \Deleted flag until another client expunges
}

// Empty deletes everything in the trash or spam folder.
func (a *Account) Empty(role string) error {
	if role != RoleTrash && role != RoleSpam {
		return ErrNotFound
	}
	return a.do(func() error {
		f := a.roleFolder(role)
		if f == nil {
			return nil
		}
		ix, err := a.sync(f.Name, 0)
		if err != nil {
			return err
		}
		var set imap.UIDSet
		for uid := range ix.msgs {
			set.AddNum(uid)
		}
		if ix.loading {
			set = imap.UIDSet{{Start: 1, Stop: 0}}
		}
		if len(set) == 0 {
			return nil
		}
		if err := a.expunge(set); err != nil {
			return err
		}
		delete(a.idx, f.Name)
		return nil
	})
}

// Append stores a message in the folder of a role and returns its position if known.
func (a *Account) Append(role string, msg []byte, flags ...imap.Flag) (*Ref, error) {
	var ref *Ref
	err := a.doOnce(func() error {
		name, err := a.ensureRole(role)
		if err != nil {
			return err
		}
		cmd := a.c.Append(name, int64(len(msg)), &imap.AppendOptions{Flags: flags, Time: time.Now()})
		if _, err := bytes.NewReader(msg).WriteTo(cmd); err != nil {
			return err
		}
		if err := cmd.Close(); err != nil {
			return err
		}
		data, err := cmd.Wait()
		if err != nil {
			return err
		}
		a.touch(name)
		if data != nil && data.UID != 0 {
			ref = &Ref{a.cfg.ID, name, data.UID}
			return nil
		}
		// Without UIDPLUS, find the message by its Message-ID.
		ids := messageIDs(parseHeader(headerBytes(msg)).Get("Message-Id"))
		ix, err := a.sync(name, 0)
		if err != nil || len(ids) == 0 {
			return err
		}
		for _, e := range ix.msgs {
			if e.MessageID == ids[0] && (ref == nil || e.UID > ref.UID) {
				ref = &Ref{a.cfg.ID, name, e.UID}
			}
		}
		return nil
	})
	return ref, err
}

func headerBytes(msg []byte) []byte {
	if i := bytes.Index(msg, []byte("\r\n\r\n")); i >= 0 {
		return msg[:i+4]
	}
	return msg
}

// Contact is an address with the number of times it was used.
type Contact struct {
	Address
	Score int `json:"-"`
}

// Contacts suggests addresses from the indexed mail. People the user wrote to score higher.
func (a *Account) Contacts(query string) ([]Contact, error) {
	m := map[string]*Contact{}
	err := a.do(func() error {
		clear(m)
		es, _, err := a.entries("INBOX", relatedFreshFor)
		if err != nil {
			return err
		}
		add := func(list []Address, w int) {
			for _, ad := range list {
				k := strings.ToLower(ad.Email)
				if !strings.Contains(k, "@") {
					continue
				}
				s := m[k]
				if s == nil {
					s = &Contact{Address: Address{Email: ad.Email}}
					m[k] = s
				}
				if s.Name == "" {
					s.Name = ad.Name
				}
				s.Score += w
			}
		}
		for _, e := range es {
			switch a.role(e.Folder) {
			case RoleSent:
				add(e.To, 20)
				add(e.Cc, 10)
			case RoleDrafts:
			default:
				add(e.From, 1)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	query = strings.ToLower(query)
	var out []Contact
	for k, s := range m {
		if strings.Contains(k, query) || strings.Contains(strings.ToLower(s.Name), query) {
			out = append(out, *s)
		}
	}
	return out, nil
}
