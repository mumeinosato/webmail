package mailbox

import (
	"errors"
	"sort"
	"strings"

	"github.com/emersion/go-imap/v2"
)

// Folder roles.
const (
	RoleInbox   = "inbox"
	RoleSent    = "sent"
	RoleDrafts  = "drafts"
	RoleTrash   = "trash"
	RoleSpam    = "spam"
	RoleArchive = "archive"
)

type Folder struct {
	Name       string `json:"name"` // full IMAP name, used as the ID
	Label      string `json:"label"`
	Role       string `json:"role"`
	Selectable bool   `json:"selectable"`
	Total      uint32 `json:"total"`
	Unread     uint32 `json:"unread"`
}

var roleAttrs = map[imap.MailboxAttr]string{
	imap.MailboxAttrSent: RoleSent, imap.MailboxAttrDrafts: RoleDrafts, imap.MailboxAttrTrash: RoleTrash,
	imap.MailboxAttrJunk: RoleSpam, imap.MailboxAttrArchive: RoleArchive,
}

// Names used by common servers and mail clients, in order of preference.
var roleNames = map[string][]string{
	RoleSent:    {"sent", "sent messages", "sent items", "sent-mail", "sent mail", "送信済み", "送信済みメール", "送信済みアイテム", "送信済みトレイ"},
	RoleDrafts:  {"drafts", "draft", "下書き"},
	RoleTrash:   {"trash", "deleted messages", "deleted items", "ゴミ箱", "ごみ箱", "削除済みアイテム"},
	RoleSpam:    {"spam", "junk", "junk e-mail", "junk email", "bulk mail", "迷惑メール", "迷惑メールフォルダ", "迷惑メールフォルダー"},
	RoleArchive: {"archive", "archives", "アーカイブ"},
}

var roleCreate = map[string]string{
	RoleSent: "Sent", RoleDrafts: "Drafts", RoleTrash: "Trash", RoleSpam: "Spam", RoleArchive: "Archive",
}

// loadFolders runs LIST, finds the delimiter and prefix, and assigns roles.
func (a *Account) loadFolders() error {
	list, err := a.c.List("", "*", nil).Collect()
	if err != nil {
		return err
	}
	a.delim, a.prefix = "/", ""
	inboxOnly := true
	var folders []*Folder
	for _, d := range list {
		if d.Delim != 0 {
			a.delim = string(d.Delim)
		}
	}
	for _, d := range list {
		f := &Folder{Name: d.Mailbox, Selectable: true}
		for _, attr := range d.Attrs {
			switch attr {
			case imap.MailboxAttrNoSelect, imap.MailboxAttrNonExistent:
				f.Selectable = false
			}
		}
		if strings.EqualFold(d.Mailbox, "INBOX") {
			f.Name, f.Role = "INBOX", RoleInbox
		} else if !strings.HasPrefix(d.Mailbox, "INBOX"+a.delim) {
			inboxOnly = false
		}
		folders = append(folders, f)
	}
	// Courier style servers keep every folder below INBOX.
	if ns, err := a.namespacePrefix(); err == nil {
		a.prefix = ns
	} else if inboxOnly && len(folders) > 1 {
		a.prefix = "INBOX" + a.delim
	}

	byName := map[string]*Folder{}
	for _, f := range folders {
		f.Label = strings.TrimPrefix(f.Name, a.prefix)
		if a.delim != "/" {
			f.Label = strings.ReplaceAll(f.Label, a.delim, "/")
		}
		byName[strings.ToLower(f.Label)] = f
	}
	taken := map[string]bool{RoleInbox: true}
	assign := func(role string, f *Folder) {
		if f != nil && f.Role == "" && f.Selectable && !taken[role] {
			f.Role, taken[role] = role, true
		}
	}
	for role, name := range a.cfg.Folders {
		for _, f := range folders {
			if f.Name == name {
				assign(role, f)
			}
		}
	}
	for i, d := range list {
		for _, attr := range d.Attrs {
			if role, ok := roleAttrs[attr]; ok {
				assign(role, folders[i])
			}
		}
	}
	for role, names := range roleNames {
		for _, n := range names {
			assign(role, byName[n])
		}
	}
	sort.Slice(folders, func(i, j int) bool { return strings.ToLower(folders[i].Label) < strings.ToLower(folders[j].Label) })
	a.folders = folders
	return nil
}

func (a *Account) namespacePrefix() (string, error) {
	if !a.c.Caps().Has(imap.CapNamespace) {
		return "", errors.New("no NAMESPACE")
	}
	ns, err := a.c.Namespace().Wait()
	if err != nil {
		return "", err
	}
	if len(ns.Personal) == 0 {
		return "", errors.New("no personal namespace")
	}
	return ns.Personal[0].Prefix, nil
}

func (a *Account) roleFolder(role string) *Folder {
	for _, f := range a.folders {
		if f.Role == role {
			return f
		}
	}
	return nil
}

func (a *Account) folderByName(name string) *Folder {
	for _, f := range a.folders {
		if f.Name == name {
			return f
		}
	}
	return nil
}

// ensureRole returns the folder for a role and creates it when the account has none.
func (a *Account) ensureRole(role string) (string, error) {
	if f := a.roleFolder(role); f != nil {
		return f.Name, nil
	}
	name := a.cfg.Folders[role]
	if name == "" {
		base, ok := roleCreate[role]
		if !ok {
			return "", ErrNotFound
		}
		name = a.prefix + base
	}
	if err := a.create(name); err != nil {
		return "", err
	}
	if f := a.folderByName(name); f != nil && f.Role == "" {
		f.Role = role
	}
	return name, nil
}

func (a *Account) create(name string) error {
	if err := a.c.Create(name, nil).Wait(); err != nil {
		return err
	}
	_ = a.c.Subscribe(name).Wait()
	return a.loadFolders()
}

// resolve accepts a role ("trash") or a full folder name.
func (a *Account) resolve(nameOrRole string) (string, error) {
	if f := a.folderByName(nameOrRole); f != nil {
		return f.Name, nil
	}
	if nameOrRole == RoleInbox {
		return "INBOX", nil
	}
	return a.ensureRole(nameOrRole)
}

func (a *Account) role(name string) string {
	if f := a.folderByName(name); f != nil {
		return f.Role
	}
	return ""
}

// Folders lists the folders with their counters.
func (a *Account) Folders() ([]Folder, error) {
	var out []Folder
	err := a.do(func() error {
		if err := a.loadFolders(); err != nil {
			return err
		}
		out = nil
		for _, f := range a.folders {
			if f.Selectable {
				st, err := a.c.Status(f.Name, &imap.StatusOptions{NumMessages: true, NumUnseen: true}).Wait()
				if err != nil {
					if isDisconnect(err) {
						return err
					}
				} else {
					if st.NumMessages != nil {
						f.Total = *st.NumMessages
					}
					if st.NumUnseen != nil {
						f.Unread = *st.NumUnseen
					}
				}
			}
			out = append(out, *f)
		}
		return nil
	})
	return out, err
}

func (a *Account) labelToName(label string) (string, error) {
	label = strings.Trim(strings.TrimSpace(label), "/")
	if label == "" || len(label) > 200 || strings.ContainsAny(label, "*%\r\n\x00") {
		return "", ErrBadName
	}
	if a.delim != "/" {
		if strings.Contains(label, a.delim) {
			return "", ErrBadName
		}
		label = strings.ReplaceAll(label, "/", a.delim)
	}
	return a.prefix + label, nil
}

func (a *Account) CreateFolder(label string) error {
	return a.do(func() error {
		name, err := a.labelToName(label)
		if err != nil {
			return err
		}
		return a.create(name)
	})
}

func (a *Account) RenameFolder(name, label string) error {
	return a.do(func() error {
		f := a.folderByName(name)
		if f == nil || f.Role != "" {
			return ErrNotFound
		}
		to, err := a.labelToName(label)
		if err != nil {
			return err
		}
		a.unselect()
		if err := a.c.Rename(name, to, nil).Wait(); err != nil {
			return err
		}
		_ = a.c.Unsubscribe(name).Wait()
		_ = a.c.Subscribe(to).Wait()
		a.idx = map[string]*index{}
		return a.loadFolders()
	})
}

// DeleteFolder moves the messages to the trash and then removes the folder.
func (a *Account) DeleteFolder(name string) error {
	return a.do(func() error {
		f := a.folderByName(name)
		if f == nil || f.Role != "" {
			return ErrNotFound
		}
		if f.Selectable {
			trash, err := a.ensureRole(RoleTrash)
			if err != nil {
				return err
			}
			sel, err := a.selectFolder(name)
			if err != nil {
				return err
			}
			if sel.NumMessages > 0 {
				var all imap.SeqSet
				all.AddRange(1, 0)
				if err := a.move(all, trash); err != nil {
					return err
				}
				a.touch(trash)
			}
		}
		a.unselect()
		if err := a.c.Delete(name).Wait(); err != nil {
			return err
		}
		_ = a.c.Unsubscribe(name).Wait()
		delete(a.idx, name)
		return a.loadFolders()
	})
}
