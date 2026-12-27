package server

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/mumeinosato/webmail/internal/auth"
	"github.com/mumeinosato/webmail/internal/mailbox"
)

func (s *Server) box(ctx context.Context, u *auth.User, id int64) (*mailbox.Account, error) {
	a, err := s.store.Account(ctx, u.ID, id)
	if err != nil {
		return nil, err
	}
	return s.pool.Get(a.ID, s.boxConfig(a)), nil
}

type accountError struct {
	Account int64  `json:"account"`
	Error   string `json:"error"`
}

// each runs fn for the accounts chosen by the "account" parameter (all by default) at the
// same time. One broken account must not hide the others, so errors are returned as data.
func (s *Server) each(r *http.Request, u *auth.User, fn func(id int64, box *mailbox.Account) error) ([]accountError, error) {
	accounts, err := s.store.Accounts(r.Context(), u.ID)
	if err != nil {
		return nil, err
	}
	only := r.URL.Query().Get("account")
	failed := []accountError{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, a := range accounts {
		if only != "" && only != strconv.FormatInt(a.ID, 10) {
			continue
		}
		wg.Go(func() {
			if err := fn(a.ID, s.pool.Get(a.ID, s.boxConfig(a))); err != nil && !errors.Is(err, mailbox.ErrNotFound) {
				_, code, _ := describe(err)
				mu.Lock()
				failed = append(failed, accountError{a.ID, code})
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	slices.SortFunc(failed, func(x, y accountError) int { return cmp.Compare(x.Account, y.Account) })
	return failed, nil
}

func (s *Server) folders(w http.ResponseWriter, r *http.Request, u *auth.User) {
	out := map[int64][]mailbox.Folder{}
	var mu sync.Mutex
	failed, err := s.each(r, u, func(id int64, box *mailbox.Account) error {
		list, err := box.Folders()
		if err != nil {
			return err
		}
		mu.Lock()
		defer mu.Unlock()
		out[id] = list
		return nil
	})
	if err != nil {
		s.error(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": out, "errors": failed})
}

func intParam(r *http.Request, name string, def, maximum int) int {
	n, err := strconv.Atoi(r.URL.Query().Get(name))
	if err != nil || n < 0 {
		return def
	}
	return min(n, maximum)
}

type threadPage struct {
	Threads []*mailbox.Thread `json:"threads"`
	Total   int               `json:"total"`
	Offset  int               `json:"offset"`
	Loading bool              `json:"loading"`
	Partial bool              `json:"partial"`
	Errors  []accountError    `json:"errors"`
}

// threads merges the conversations of the chosen accounts into one list.
func (s *Server) threads(w http.ResponseWriter, r *http.Request, u *auth.User) {
	q := r.URL.Query()
	offset, limit := intParam(r, "offset", 0, 1<<30), max(1, intParam(r, "limit", 50, 100))
	page := threadPage{Threads: []*mailbox.Thread{}, Offset: offset}
	boxes := map[int64]*mailbox.Account{}
	var all []*mailbox.Thread
	var mu sync.Mutex
	failed, err := s.each(r, u, func(id int64, box *mailbox.Account) error {
		var l *mailbox.Listing
		var err error
		if q.Has("q") {
			l, err = box.Search(q.Get("q"))
		} else {
			l, err = box.List(q.Get("folder"), q.Get("refresh") == "1")
		}
		if err != nil {
			return err
		}
		mu.Lock()
		defer mu.Unlock()
		boxes[id] = box
		all = append(all, l.Threads...)
		page.Loading = page.Loading || l.Loading
		page.Partial = page.Partial || l.Partial
		return nil
	})
	if err != nil {
		s.error(w, err)
		return
	}
	mailbox.SortThreads(all)
	page.Total, page.Errors = len(all), failed
	if offset < len(all) {
		page.Threads = all[offset:min(offset+limit, len(all))]
	}
	byAccount := map[int64][]*mailbox.Thread{}
	for _, t := range page.Threads {
		byAccount[t.Account] = append(byAccount[t.Account], t)
	}
	var wg sync.WaitGroup
	for id, list := range byAccount {
		wg.Go(func() {
			if err := boxes[id].Preview(list); err != nil {
				describe(err) // logs it; the list is still useful without snippets
			}
		})
	}
	wg.Wait()
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) contacts(w http.ResponseWriter, r *http.Request, u *auth.User) {
	merged := map[string]*mailbox.Contact{}
	var mu sync.Mutex
	_, err := s.each(r, u, func(_ int64, box *mailbox.Account) error {
		list, err := box.Contacts(strings.TrimSpace(r.URL.Query().Get("q")))
		if err != nil {
			return err
		}
		mu.Lock()
		defer mu.Unlock()
		for _, c := range list {
			k := strings.ToLower(c.Email)
			if m := merged[k]; m == nil {
				merged[k] = &c
			} else {
				m.Score += c.Score
				m.Name = cmp.Or(m.Name, c.Name)
			}
		}
		return nil
	})
	if err != nil {
		s.error(w, err)
		return
	}
	out := make([]*mailbox.Contact, 0, len(merged))
	for _, c := range merged {
		out = append(out, c)
	}
	slices.SortFunc(out, func(x, y *mailbox.Contact) int {
		return cmp.Or(cmp.Compare(y.Score, x.Score), cmp.Compare(x.Email, y.Email))
	})
	writeJSON(w, http.StatusOK, out[:min(8, len(out))])
}

type refsRequest struct {
	Refs []mailbox.Ref `json:"refs"`
	Flag string        `json:"flag"`
	On   bool          `json:"on"`
	To   string        `json:"to"`
	Role string        `json:"role"`
}

// perAccount reads a refsRequest and runs fn for each account named in it.
func (s *Server) perAccount(w http.ResponseWriter, r *http.Request, u *auth.User,
	fn func(req *refsRequest, box *mailbox.Account, refs []mailbox.Ref) error) error {
	var req refsRequest
	if err := readJSON(w, r, &req); err != nil {
		return err
	}
	groups := map[int64][]mailbox.Ref{}
	for _, ref := range req.Refs {
		groups[ref.Account] = append(groups[ref.Account], ref)
	}
	boxes := map[int64]*mailbox.Account{}
	for id := range groups { // check ownership before changing anything
		box, err := s.box(r.Context(), u, id)
		if err != nil {
			return err
		}
		boxes[id] = box
	}
	errs := make(chan error, len(groups))
	for id, refs := range groups {
		go func() { errs <- fn(&req, boxes[id], refs) }()
	}
	var err error
	for range groups {
		err = cmp.Or(err, <-errs)
	}
	return err
}

func (s *Server) flag(w http.ResponseWriter, r *http.Request, u *auth.User) {
	s.reply(w, s.perAccount(w, r, u, func(req *refsRequest, box *mailbox.Account, refs []mailbox.Ref) error {
		return box.SetFlag(refs, req.Flag, req.On)
	}))
}

func (s *Server) move(w http.ResponseWriter, r *http.Request, u *auth.User) {
	moved := []mailbox.Moved{}
	var mu sync.Mutex
	err := s.perAccount(w, r, u, func(req *refsRequest, box *mailbox.Account, refs []mailbox.Ref) error {
		m, err := box.Move(refs, req.To)
		mu.Lock()
		defer mu.Unlock()
		moved = append(moved, m...)
		return err
	})
	if err != nil {
		s.error(w, err)
		return
	}
	writeJSON(w, http.StatusOK, moved)
}

func (s *Server) delete(w http.ResponseWriter, r *http.Request, u *auth.User) {
	s.reply(w, s.perAccount(w, r, u, func(_ *refsRequest, box *mailbox.Account, refs []mailbox.Ref) error {
		return box.Delete(refs)
	}))
}

// empty clears the trash or spam folder of the chosen accounts.
func (s *Server) empty(w http.ResponseWriter, r *http.Request, u *auth.User) {
	var req refsRequest
	if err := readJSON(w, r, &req); err != nil {
		s.error(w, err)
		return
	}
	failed, err := s.each(r, u, func(_ int64, box *mailbox.Account) error { return box.Empty(req.Role) })
	if err == nil && len(failed) > 0 {
		err = mailbox.ErrUnavailable
	}
	s.reply(w, err)
}
