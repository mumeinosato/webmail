package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"time"

	"github.com/emersion/go-imap/v2"

	"github.com/mumeinosato/webmail/internal/mailbox"
	"github.com/mumeinosato/webmail/internal/outgoing"
)

func noContent(w http.ResponseWriter, err error) error {
	if err == nil {
		w.WriteHeader(http.StatusNoContent)
	}
	return err
}

type folderRequest struct {
	Name  string `json:"name"`
	Label string `json:"label"`
}

func (s *Server) createFolder(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	var req folderRequest
	if err := readJSON(w, r, &req); err != nil {
		return err
	}
	return noContent(w, c.box.CreateFolder(req.Label))
}

func (s *Server) renameFolder(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	var req folderRequest
	if err := readJSON(w, r, &req); err != nil {
		return err
	}
	return noContent(w, c.box.RenameFolder(req.Name, req.Label))
}

func (s *Server) deleteFolder(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	return noContent(w, c.box.DeleteFolder(r.URL.Query().Get("name")))
}

func refParam(r *http.Request) (mailbox.Ref, error) {
	uid, err := strconv.ParseUint(r.URL.Query().Get("uid"), 10, 32)
	if err != nil || uid == 0 {
		return mailbox.Ref{}, mailbox.ErrNotFound
	}
	return mailbox.Ref{Folder: r.URL.Query().Get("folder"), UID: imap.UID(uid)}, nil
}

func (s *Server) conversation(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	ref, err := refParam(r)
	if err != nil {
		return err
	}
	msgs, err := c.box.Conversation(ref)
	if err == nil {
		writeJSON(w, http.StatusOK, msgs)
	}
	return err
}

// Only these types are shown inside the browser. Everything else is downloaded, so an
// attachment can never run as a page of this site.
var viewable = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/avif": true, "application/pdf": true,
}

func (s *Server) part(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	ref, err := refParam(r)
	if err != nil {
		return err
	}
	att, data, err := c.box.Part(ref, r.URL.Query().Get("part"))
	if err != nil {
		return err
	}
	h := w.Header()
	typ, disposition := "application/octet-stream", "attachment"
	if viewable[att.Type] && r.URL.Query().Get("download") == "" {
		typ, disposition = att.Type, "inline"
	}
	h.Set("Content-Type", typ)
	h.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": att.Name}))
	h.Set("Content-Length", strconv.Itoa(len(data)))
	h.Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'")
	h.Set("X-Frame-Options", "SAMEORIGIN")
	h.Set("Cache-Control", "private, max-age=86400")
	_, err = w.Write(data)
	if err != nil {
		slog.Debug("attachment aborted", "err", err)
	}
	return nil
}

func (s *Server) raw(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	ref, err := refParam(r)
	if err != nil {
		return err
	}
	data, err := c.box.Raw(ref)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	if r.URL.Query().Get("download") != "" {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", `attachment; filename="message.eml"`)
	}
	w.Write(data)
	return nil
}

type composeRequest struct {
	outgoing.Message
	Draft   *mailbox.Ref `json:"draft"`   // the saved draft this one replaces
	ReplyTo *mailbox.Ref `json:"replyTo"` // the message being answered
}

func (s *Server) readCompose(w http.ResponseWriter, r *http.Request, c *mailContext) (*composeRequest, error) {
	// Base64 makes the message a third larger, so the limit applies to the raw files.
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.MaxMessageBytes+4<<20)
	mr, err := r.MultipartReader()
	if err != nil {
		return nil, errBadRequest
	}
	req := &composeRequest{}
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(p)
		if err != nil {
			return nil, err
		}
		switch p.FormName() {
		case "message":
			if json.Unmarshal(data, req) != nil {
				return nil, errBadRequest
			}
		case "file":
			req.Files = append(req.Files, outgoing.File{Name: p.FileName(), Type: p.Header.Get("Content-Type"), Data: data})
		}
	}
	req.From = mailbox.Address{Name: c.acc.Name, Email: c.acc.Address}
	return req, nil
}

func (s *Server) draft(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	req, err := s.readCompose(w, r, c)
	if err != nil {
		return err
	}
	msg, err := req.Build(outgoing.NewMessageID(c.acc.Address), time.Now(), true)
	if err != nil {
		return err
	}
	ref, err := c.box.Append(mailbox.RoleDrafts, msg, imap.FlagDraft, imap.FlagSeen)
	if err != nil {
		return err
	}
	s.dropDraft(r.Context(), c, req.Draft)
	writeJSON(w, http.StatusOK, map[string]any{"draft": ref})
	return nil
}

// dropDraft removes the previous version, which may be in another account when the
// sender address was changed.
func (s *Server) dropDraft(ctx context.Context, c *mailContext, ref *mailbox.Ref) {
	if ref == nil || ref.UID == 0 {
		return
	}
	box, err := s.box(ctx, c.user, ref.Account)
	if err == nil {
		err = box.Delete([]mailbox.Ref{*ref})
	}
	if err != nil {
		slog.Warn("could not remove the old draft", "err", err)
	}
}

func (s *Server) send(w http.ResponseWriter, r *http.Request, c *mailContext) error {
	req, err := s.readCompose(w, r, c)
	if err != nil {
		return err
	}
	rcpt, err := req.Recipients()
	if err != nil {
		return err
	}
	if len(rcpt) == 0 {
		return outgoing.ErrAddress
	}
	id, now := outgoing.NewMessageID(c.acc.Address), time.Now()
	msg, err := req.Build(id, now, false)
	if err != nil {
		return err
	}
	// Once started, sending must not stop because the browser went away.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 6*time.Minute)
	defer cancel()
	if err := outgoing.Send(ctx, c.acc.Server, c.acc.Login, c.acc.Password, c.acc.Address, rcpt, msg); err != nil {
		return err
	}
	// From here the mail is out. Problems below are reported without failing the request,
	// because a retry would send it twice.
	saved := true
	copyMsg, err := req.Build(id, now, true)
	if err == nil {
		_, err = c.box.Append(mailbox.RoleSent, copyMsg, imap.FlagSeen)
	}
	if err != nil {
		slog.Error("could not save the sent message", "err", err)
		saved = false
	}
	if saved {
		s.dropDraft(ctx, c, req.Draft)
	}
	if req.ReplyTo != nil && req.ReplyTo.Account == c.acc.ID {
		if err := c.box.SetFlag([]mailbox.Ref{*req.ReplyTo}, "answered", true); err != nil {
			slog.Warn("could not mark the message as answered", "err", err)
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"saved": saved})
	return nil
}
