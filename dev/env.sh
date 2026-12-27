# Settings for "go run ." against container/compose.yaml. Usage: . dev/env.sh
export SECRET_KEY=development-only-0123456789abcdef
export PUBLIC_URL=http://localhost:8080
export DATABASE_PATH=data/dev.db
export DEV_USER=developer
export MAIL_SERVERS='[{"id":"dev","name":"Development","imap":{"host":"localhost","port":1143,"tls":"none"},"smtp":{"host":"localhost","port":1025,"tls":"none"}}]'
