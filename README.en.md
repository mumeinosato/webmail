# Webmail

[日本語](README.md)

A webmail client for an existing mail server over IMAP and SMTP. One user can register several mail addresses, and the inbox shows the mail of all of them together.

![Inbox](docs/inbox.png)

## Features

- One inbox for all addresses, with a filter per address
- Conversations, stars, archive, spam, trash, labels (IMAP folders) and undo
- Compose, reply, reply all, forward, attachments, pasted images, saved drafts, undo send, signatures
- Search with `from:` `to:` `subject:` `has:attachment` `is:unread` `in:` `before:` `after:` `larger:` and more; `-` excludes
- Login with OpenID Connect, for example Keycloak
- Keyboard shortcuts (`?` lists them), dark theme, mobile layout, Japanese and English

Mail stays on the mail server. The app only stores the registered addresses, their encrypted passwords and the display settings.

## Run

The image is `ghcr.io/mumeinosato/webmail`.

```sh
docker run -d -p 8080:8080 -v webmail:/data \
  -e SECRET_KEY="$(openssl rand -hex 32)" \
  -e PUBLIC_URL=https://webmail.example.com \
  -e OIDC_ISSUER=https://sso.example.com/realms/example \
  -e OIDC_CLIENT_ID=webmail -e OIDC_CLIENT_SECRET=... \
  -e ALLOWED_USERS=alice \
  -e MAIL_SERVERS='[{"name":"Mail","imap":{"host":"mail.example.com"}}]' \
  ghcr.io/mumeinosato/webmail:0.1.0
```

Run it behind a reverse proxy that terminates HTTPS. [container/manifest/sync/sample.yaml](container/manifest/sync/sample.yaml) is an example for Kubernetes. Run a single instance only, because it uses SQLite.

Changing `SECRET_KEY` makes the stored passwords unreadable, and every address has to be registered again.

### Settings

| Variable | Default | Meaning |
|---|---|---|
| `SECRET_KEY` | required | At least 32 random characters, used to encrypt passwords and cookies |
| `PUBLIC_URL` | `http://localhost:8080` | The URL the browser sees |
| `OIDC_ISSUER` | required | Such as `https://sso.example.com/realms/example` |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | ID required | The OIDC client. Leave the secret empty for a public client |
| `OIDC_NAME` | `SSO` | Name on the login button |
| `ALLOWED_USERS` | empty (everyone) | Comma-separated user names, mail addresses or domains. Only verified addresses count |
| `MAIL_SERVERS` | see below | JSON array of the servers to choose from |
| `ALLOW_CUSTOM_SERVERS` | `false` | Lets users type a server name. Only public addresses are reachable |
| `DATABASE_PATH` | `/data/webmail.db` | SQLite file (default in the container) |
| `SESSION_TTL` | `168h` | How long a login lasts |
| `MAX_MESSAGE_MB` / `MAX_ACCOUNTS` | `25` / `20` | Largest mail / addresses per user |
| `FOLDER_SENT` `FOLDER_DRAFTS` `FOLDER_TRASH` `FOLDER_SPAM` `FOLDER_ARCHIVE` | detected | Fixes the IMAP folder names |
| `APP_NAME` | `Webmail` | Name shown in the UI |
| `LISTEN` | `:8080` | Listen address |

Either `MAIL_SERVERS` or `ALLOW_CUSTOM_SERVERS=true` is required. The full form of an entry:

```json
[{
  "id": "main", "name": "Main",
  "imap": {"host": "mail.example.com", "port": 993, "tls": "tls"},
  "smtp": {"host": "mail.example.com", "port": 465, "tls": "tls"}
}]
```

`tls` is `tls`, `starttls` or `none`. The connection settings are saved with each address when it is registered, so later changes only apply to new addresses.

### Keycloak

Create a client with only the standard flow enabled and the PKCE method set to S256. Client authentication can be on or off; when it is off, `OIDC_CLIENT_SECRET` is not needed. Set the redirect URI to `https://webmail.example.com/auth/callback` and the post logout redirect URI to `https://webmail.example.com/`.

## Security

- Mail passwords are stored with AES-256-GCM. The key is derived from `SECRET_KEY`.
- HTML mail is sanitized and shown in an iframe that cannot run scripts. Remote images stay blocked until you allow them.
- The login uses PKCE, and the session is kept in an encrypted HttpOnly cookie.

## Development

You need Go, Node.js and Docker.

```sh
docker compose -f container/compose.yaml up -d --build   # test servers: Courier IMAP and SMTP
go run ./dev/seed                                   # sample mail
(cd web && npm ci && npm run build)
. dev/env.sh && go run .                            # http://localhost:8080
```

The test addresses are `me@example.jp`, `info@example.jp` and `shop@example.com`, all with the password `password`. To try the Keycloak login, start compose with `--profile oidc` and load `dev/env-oidc.sh` instead of `dev/env.sh` (user `alice`).

Run the tests with `go test ./...`. Pushing a tag such as `v0.1.0` publishes an image through GitHub Actions.

## License

[MIT](LICENSE). The bundled icons (Material Symbols) are under the Apache License 2.0 and the font (Roboto) is under the SIL Open Font License 1.1.
