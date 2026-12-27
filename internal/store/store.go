// Package store keeps the mail accounts and settings of each user in SQLite.
// Messages are never stored; they stay on the IMAP server.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"

	"github.com/mumeinosato/webmail/internal/mailserver"
	"github.com/mumeinosato/webmail/internal/secret"
)

var (
	ErrNotFound = errors.New("account not found")
	ErrExists   = errors.New("this address is already registered")
	ErrLimit    = errors.New("too many accounts")
)

type Account struct {
	ID        int64             `json:"id"`
	Address   string            `json:"address"`
	Login     string            `json:"login"`
	Name      string            `json:"name"`
	Signature string            `json:"signature"`
	Server    mailserver.Server `json:"server"`
	Password  string            `json:"-"`
}

type Store struct {
	db  *sql.DB
	box *secret.Box
}

const schema = `
CREATE TABLE IF NOT EXISTS accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  address    TEXT NOT NULL COLLATE NOCASE,
  login      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  signature  TEXT NOT NULL DEFAULT '',
  server     TEXT NOT NULL,
  password   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, address)
);
CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT PRIMARY KEY,
  value   TEXT NOT NULL
);`

func Open(path string, box *secret.Box) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	// The rollback journal is used instead of WAL because the file may be on a network volume.
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(10000)&_pragma=journal_mode(DELETE)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	_ = os.Chmod(path, 0o600)
	return &Store{db: db, box: box}, nil
}

func (s *Store) Close() error { return s.db.Close() }

const columns = `id, address, login, name, signature, server, password`

func (s *Store) scan(user string, row interface{ Scan(...any) error }) (*Account, error) {
	var a Account
	var server, password string
	if err := row.Scan(&a.ID, &a.Address, &a.Login, &a.Name, &a.Signature, &server, &password); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if err := json.Unmarshal([]byte(server), &a.Server); err != nil {
		return nil, err
	}
	// An unreadable password (SECRET_KEY changed) must not hide the account: the user can enter it again.
	if plain, err := s.box.Open(password, user); err == nil {
		a.Password = string(plain)
	}
	return &a, nil
}

func (s *Store) Accounts(ctx context.Context, user string) ([]*Account, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+columns+` FROM accounts WHERE user_id = ? ORDER BY id`, user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Account{}
	for rows.Next() {
		a, err := s.scan(user, rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// Account returns an account only if it belongs to the user.
func (s *Store) Account(ctx context.Context, user string, id int64) (*Account, error) {
	return s.scan(user, s.db.QueryRowContext(ctx, `SELECT `+columns+` FROM accounts WHERE user_id = ? AND id = ?`, user, id))
}

func (s *Store) Add(ctx context.Context, user string, a *Account, limit int) error {
	server, err := json.Marshal(a.Server)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var count, same int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*), COALESCE(SUM(address = ?), 0) FROM accounts WHERE user_id = ?`,
		a.Address, user).Scan(&count, &same); err != nil {
		return err
	}
	if same > 0 {
		return ErrExists
	}
	if count >= limit {
		return ErrLimit
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO accounts (user_id, address, login, name, signature, server, password, created_at) VALUES (?,?,?,?,?,?,?,?)`,
		user, a.Address, a.Login, a.Name, a.Signature, string(server), s.box.Seal([]byte(a.Password), user), time.Now().Unix())
	if err != nil {
		return err
	}
	if a.ID, err = res.LastInsertId(); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) UpdateProfile(ctx context.Context, user string, id int64, name, signature string) error {
	return s.one(s.db.ExecContext(ctx, `UPDATE accounts SET name = ?, signature = ? WHERE user_id = ? AND id = ?`, name, signature, user, id))
}

func (s *Store) UpdatePassword(ctx context.Context, user string, id int64, password string) error {
	return s.one(s.db.ExecContext(ctx, `UPDATE accounts SET password = ? WHERE user_id = ? AND id = ?`,
		s.box.Seal([]byte(password), user), user, id))
}

func (s *Store) Delete(ctx context.Context, user string, id int64) error {
	return s.one(s.db.ExecContext(ctx, `DELETE FROM accounts WHERE user_id = ? AND id = ?`, user, id))
}

func (s *Store) one(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return ErrNotFound
	}
	return nil
}

// Settings returns the interface settings as JSON.
func (s *Store) Settings(ctx context.Context, user string) (json.RawMessage, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE user_id = ?`, user).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return json.RawMessage(`{}`), nil
	}
	return json.RawMessage(v), err
}

func (s *Store) SaveSettings(ctx context.Context, user string, v json.RawMessage) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO settings (user_id, value) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET value = excluded.value`, user, string(v))
	return err
}
