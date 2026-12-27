// Package mailbox talks to one IMAP account and keeps a header index in memory.
package mailbox

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-sasl"

	"github.com/mumeinosato/webmail/internal/mailserver"
)

var (
	ErrAuth        = errors.New("the mail server rejected the login")
	ErrUnavailable = errors.New("cannot connect to the mail server")
	ErrNotFound    = errors.New("not found")
	ErrBadName     = errors.New("invalid folder name")
)

type Config struct {
	ID       int64 // set on every Ref the account returns
	Server   mailserver.Server
	Login    string
	Password string
	// Folders overrides the folder detection (role -> IMAP name).
	Folders map[string]string
}

// Account is one IMAP login. A single connection serves every request in turn,
// because servers such as Courier allow only a few connections per address.
type Account struct {
	cfg Config

	mu       sync.Mutex
	c        *imapclient.Client
	folders  []*Folder
	delim    string
	prefix   string
	idx      map[string]*index
	lastUsed time.Time
	closed   bool
	// A refused login is remembered, so that polling does not lock the account.
	refused     error
	refusedTill time.Time
}

const refusedFor = 5 * time.Minute

func NewAccount(cfg Config) *Account {
	return &Account{cfg: cfg, idx: map[string]*index{}, lastUsed: time.Now()}
}

func dial(ctx context.Context, cfg Config) (*imapclient.Client, error) {
	ep := cfg.Server.IMAP
	conn, err := ep.Dial(ctx, cfg.Server.Custom)
	if err != nil {
		return nil, errors.Join(ErrUnavailable, err)
	}
	opts := &imapclient.Options{TLSConfig: ep.TLSConfig(), WordDecoder: wordDecoder}
	var c *imapclient.Client
	if ep.TLS == mailserver.TLSStart {
		if c, err = imapclient.NewStartTLS(conn, opts); err != nil {
			conn.Close()
			return nil, errors.Join(ErrUnavailable, err)
		}
	} else {
		c = imapclient.New(conn, opts)
	}
	if err := c.WaitGreeting(); err != nil {
		c.Close()
		return nil, errors.Join(ErrUnavailable, err)
	}
	if c.Caps().Has(imap.AuthCap("PLAIN")) {
		err = c.Authenticate(sasl.NewPlainClient("", cfg.Login, cfg.Password))
	} else {
		err = c.Login(cfg.Login, cfg.Password).Wait()
	}
	if err != nil {
		c.Close()
		if isDisconnect(err) {
			return nil, errors.Join(ErrUnavailable, err)
		}
		return nil, errors.Join(ErrAuth, err)
	}
	return c, nil
}

// Check logs in once to verify the settings.
func Check(ctx context.Context, cfg Config) error {
	c, err := dial(ctx, cfg)
	if err != nil {
		return err
	}
	_ = c.Logout().Wait()
	return c.Close()
}

func isDisconnect(err error) bool {
	var status *imap.Error
	if errors.As(err, &status) {
		return status.Type == imap.StatusResponseTypeBye
	}
	var netErr net.Error
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed) ||
		errors.As(err, &netErr) || strings.Contains(err.Error(), "closed")
}

func (a *Account) connect() error {
	if a.closed {
		return ErrUnavailable
	}
	if a.c != nil {
		select {
		case <-a.c.Closed():
			a.drop()
		default:
			return nil
		}
	}
	if time.Now().Before(a.refusedTill) {
		return a.refused
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	c, err := dial(ctx, a.cfg)
	if err != nil {
		if errors.Is(err, ErrAuth) {
			a.refused, a.refusedTill = err, time.Now().Add(refusedFor)
		}
		return err
	}
	a.c = c
	if err := a.loadFolders(); err != nil {
		a.drop()
		return err
	}
	return nil
}

func (a *Account) drop() {
	if a.c != nil {
		a.c.Close()
		a.c = nil
	}
}

// do runs fn with a live connection. A dropped connection is reopened once, so fn
// must be safe to repeat.
func (a *Account) do(fn func() error) error { return a.run(true, fn) }

// doOnce is for commands that must not run twice, such as APPEND and MOVE.
func (a *Account) doOnce(fn func() error) error { return a.run(false, fn) }

func (a *Account) run(retry bool, fn func() error) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.lastUsed = time.Now()
	if err := a.connect(); err != nil {
		return err
	}
	if !retry {
		// Find out about a dead idle connection before the real command.
		if err := a.c.Noop().Wait(); err != nil {
			a.drop()
			if err := a.connect(); err != nil {
				return err
			}
		}
	}
	err := fn()
	if err != nil && isDisconnect(err) {
		a.drop()
		if !retry {
			return errors.Join(ErrUnavailable, err)
		}
		if err := a.connect(); err != nil {
			return err
		}
		if err = fn(); err != nil && isDisconnect(err) {
			a.drop()
			return errors.Join(ErrUnavailable, err)
		}
	}
	return err
}

func (a *Account) selectFolder(name string) (*imap.SelectData, error) {
	return a.c.Select(name, nil).Wait()
}

// open selects a folder unless it is already selected.
func (a *Account) open(name string) error {
	if m := a.c.Mailbox(); m != nil && m.Name == name {
		return nil
	}
	_, err := a.selectFolder(name)
	return err
}

func (a *Account) unselect() {
	if a.c.Mailbox() != nil && a.c.Caps().Has(imap.CapUnselect) {
		_ = a.c.Unselect().Wait()
	}
}

func (a *Account) Close() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.closed = true
	if a.c != nil {
		_ = a.c.Logout().Wait()
		a.drop()
	}
}

// Pool shares accounts between requests and closes the idle ones.
type Pool struct {
	mu sync.Mutex
	m  map[int64]*Account
}

const idleTimeout = 15 * time.Minute

func NewPool() *Pool {
	p := &Pool{m: map[int64]*Account{}}
	go func() {
		for range time.Tick(time.Minute) {
			p.sweep()
		}
	}()
	return p
}

// Get returns the account for a database ID. Changed credentials replace the connection.
func (p *Pool) Get(id int64, cfg Config) *Account {
	p.mu.Lock()
	defer p.mu.Unlock()
	if a := p.m[id]; a != nil {
		if a.cfg.Password == cfg.Password && a.cfg.Login == cfg.Login && a.cfg.Server == cfg.Server {
			return a
		}
		go a.Close()
	}
	a := NewAccount(cfg)
	p.m[id] = a
	return a
}

func (p *Pool) Remove(id int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if a := p.m[id]; a != nil {
		delete(p.m, id)
		go a.Close()
	}
}

func (p *Pool) sweep() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for id, a := range p.m {
		if !a.mu.TryLock() {
			continue // busy
		}
		idle := time.Since(a.lastUsed) > idleTimeout
		a.mu.Unlock()
		if idle {
			delete(p.m, id)
			go a.Close()
		}
	}
}

func (p *Pool) Close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	var wg sync.WaitGroup
	for id, a := range p.m {
		delete(p.m, id)
		wg.Go(a.Close)
	}
	wg.Wait()
}
