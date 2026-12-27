# Webmail

[English](README.en.md)

既存のメールサーバーを、IMAPとSMTPでそのまま使うWebメールです。1人のユーザーが複数のメールアドレスを登録でき、受信トレイには全アドレスのメールがまとめて表示されます。

![受信トレイ](docs/inbox.png)

## 機能

- 全アドレスをまとめた受信トレイと、アドレスごとの絞り込み
- 会話（スレッド）表示、スター、アーカイブ、迷惑メール、ゴミ箱、ラベル（IMAPフォルダ）、操作の取り消し
- 作成、返信、全員に返信、転送、添付、画像の貼り付け、下書きの自動保存、送信の取り消し、署名
- 検索（`from:` `to:` `subject:` `has:attachment` `is:unread` `in:` `before:` `after:` `larger:` など。`-` を付けると除外）
- OpenID Connect（Keycloakなど）によるログイン
- キーボードショートカット（`?` で一覧）、ダークテーマ、スマートフォン表示、日本語と英語
- ISO-2022-JP、Shift_JIS、EUC-JPのメールと、日本語の添付ファイル名

メール本文はメールサーバーに置いたままで、このアプリは保存しません。保存するのは登録したアドレス、暗号化したパスワード、表示設定だけです。

## 動かす

コンテナイメージは `ghcr.io/mumeinosato/webmail` です。

```sh
docker run -d -p 8080:8080 -v webmail:/data \
  -e SECRET_KEY="$(openssl rand -hex 32)" \
  -e PUBLIC_URL=https://webmail.example.com \
  -e OIDC_ISSUER=https://sso.example.com/realms/example \
  -e OIDC_CLIENT_ID=webmail -e OIDC_CLIENT_SECRET=... \
  -e ALLOWED_USERS=alice \
  -e MAIL_SERVERS='[{"name":"さくら","imap":{"host":"example.sakura.ne.jp"}}]' \
  -e TZ=Asia/Tokyo \
  ghcr.io/mumeinosato/webmail:0.1.0
```

HTTPSを終端するリバースプロキシの後ろで動かしてください。Kubernetesの例は [container/manifest/sync/sample.yaml](container/manifest/sync/sample.yaml) にあります。SQLiteを使うため、起動するのは1つだけにしてください。

`SECRET_KEY` を変えると保存済みのパスワードを復号できなくなり、アドレスを登録し直す必要があります。

### 設定

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `SECRET_KEY` | 必須 | 32文字以上の乱数。パスワードとCookieの暗号化に使う |
| `PUBLIC_URL` | `http://localhost:8080` | ブラウザから見えるURL |
| `OIDC_ISSUER` | 必須 | 例: `https://sso.example.com/realms/example` |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | IDは必須 | OIDCクライアント。公開クライアントではシークレットを空にする |
| `OIDC_NAME` | `SSO` | ログインボタンに出す名前 |
| `ALLOWED_USERS` | 空（全員） | 利用できるユーザー名、メールアドレス、ドメインをカンマ区切りで指定。メールアドレスは確認済みのものだけが対象 |
| `MAIL_SERVERS` | 下を参照 | 選べるメールサーバーのJSON配列 |
| `ALLOW_CUSTOM_SERVERS` | `false` | ユーザーによるサーバー名の入力を許す。公開アドレスのサーバーにだけ接続する |
| `DATABASE_PATH` | `/data/webmail.db` | SQLiteファイル（コンテナでの既定値） |
| `SESSION_TTL` | `168h` | ログインの有効期間 |
| `MAX_MESSAGE_MB` / `MAX_ACCOUNTS` | `25` / `20` | メールの最大サイズ / 1人あたりのアドレス数 |
| `FOLDER_SENT` `FOLDER_DRAFTS` `FOLDER_TRASH` `FOLDER_SPAM` `FOLDER_ARCHIVE` | 自動判定 | IMAPフォルダ名を固定する |
| `APP_NAME` | `Webmail` | 画面に出す名前 |
| `LISTEN` | `:8080` | 待ち受けるアドレス |

`MAIL_SERVERS` か `ALLOW_CUSTOM_SERVERS=true` のどちらかが必要です。省略できる項目を含めると次の形になります。

```json
[{
  "id": "main", "name": "メイン",
  "imap": {"host": "mail.example.com", "port": 993, "tls": "tls"},
  "smtp": {"host": "mail.example.com", "port": 465, "tls": "tls"}
}]
```

`tls` は `tls`、`starttls`、`none` のいずれかです。接続先はアドレスの登録時に保存されるので、あとから変えた設定は新しく登録するアドレスにだけ使われます。

### さくらのメールボックス / レンタルサーバ

`host` には独自ドメインではなく初期ドメイン（`xxx.sakura.ne.jp`）を指定します。ログイン名はメールアドレス全体です（[公式の設定情報](https://help.sakura.ad.jp/mail/2114/)）。

### Keycloak

クライアントを次の内容で作ります。

- Standard flowだけを有効にする。Client authenticationはOnでもOffでもよい（Offなら `OIDC_CLIENT_SECRET` は不要）
- Proof Key for Code Exchange (PKCE) Method: S256
- Valid redirect URIs: `https://webmail.example.com/auth/callback`
- Valid post logout redirect URIs: `https://webmail.example.com/`

## セキュリティ

- メールのパスワードはAES-256-GCMで暗号化して保存します。鍵は `SECRET_KEY` から作ります。
- HTMLメールは無害化したうえで、スクリプトを実行できないiframeに表示します。外部画像は許可するまで読み込みません。
- ログインにはPKCEを使い、セッションは暗号化したHttpOnly Cookieに入れます。

## 開発

GoとNode.jsとDockerを使います。

```sh
docker compose -f container/compose.yaml up -d --build   # テスト用のCourier IMAPとSMTP
go run ./dev/seed                                   # 見本のメールを入れる
(cd web && npm ci && npm run build)
. dev/env.sh && go run .                            # http://localhost:8080
```

テスト用アドレスは `me@example.jp`、`info@example.jp`、`shop@example.com` で、パスワードはすべて `password` です。画面だけを直すときは `cd web && npm run dev` も使えます。Keycloakのログインを試すときは `--profile oidc` を付けて起動し、`dev/env.sh` の代わりに `dev/env-oidc.sh` を読み込みます（ユーザー `alice`）。

テストは `go test ./...` です。`v0.1.0` のようなタグを付けるとGitHub Actionsがイメージを公開します。

## ライセンス

[MIT](LICENSE)。同梱のアイコン（Material Symbols）はApache License 2.0、フォント（Roboto）はSIL Open Font License 1.1です。
