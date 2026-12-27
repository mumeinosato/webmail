# Like env.sh, but with a login through the Keycloak in container/compose.yaml. Usage: . dev/env-oidc.sh
. dev/env.sh
unset DEV_USER
export OIDC_ISSUER=http://localhost:8081/realms/dev
export OIDC_CLIENT_ID=webmail
export OIDC_CLIENT_SECRET=development-only
export OIDC_NAME=Keycloak
export ALLOWED_USERS=alice
