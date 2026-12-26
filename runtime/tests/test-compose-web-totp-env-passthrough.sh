#!/usr/bin/env bash
# Regression test: CONSOLE_TOTP_ENABLED (RFC docs/rfc-console-auth.md
# §2.3/§4, #407) is documented as an operator-facing flag in .env.example
# and must be wired into docker-compose.web.yml's console service
# environment block -- otherwise the flag is unreachable in any real
# docker-compose deployment regardless of what an operator set in .env.
# This does not need Docker -- it just checks the compose YAML
# text directly, so it runs anywhere this repo's tests already run.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
compose_file="$repo_root/docker-compose.web.yml"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$compose_file" ] || fail "$compose_file not found"

grep -qE '^\s*CONSOLE_TOTP_ENABLED:\s*"\$\{CONSOLE_TOTP_ENABLED:-' "$compose_file" \
  || fail "CONSOLE_TOTP_ENABLED is not passed through to the console service in docker-compose.web.yml -- an operator setting it in .env has no effect on the running container"

echo "PASS: CONSOLE_TOTP_ENABLED is wired into docker-compose.web.yml's console environment"

# Hosted-bot console-initiated OAuth registration (#739): the exact same bug
# class as CONSOLE_TOTP_ENABLED above -- these 4 keys must be in this
# allowlist, or they would be unreachable in any real docker-compose
# deployment regardless of .env: deploymentChoice would always read null
# (permanently fail-closing /oauth/start), the hosted-bot redirect URI would
# never reach buildAuthorizeUrl() (it has no secrets-file fallback, unlike
# DISCORD_OAUTH_CLIENT_SECRET, so it's env-only), and a successful
# registration's persisted "Connected" status would not survive a
# container recreate.
for hosted_bot_var in \
  DUNE_DISCORD_ADAPTER_DEPLOYMENT_CHOICE \
  DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI \
  DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID \
  DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_ID \
  DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED \
  DUNE_DISCORD_HOSTED_BOT_TOKEN_SHARED_FINGERPRINT \
  DUNE_DISCORD_HOSTED_BOT_CONNECTED_GUILD_NAME; do
  grep -qE "^\\s*${hosted_bot_var}:\\s*\"\\\$\\{${hosted_bot_var}:-" "$compose_file" \
    || fail "$hosted_bot_var is not passed through to the console service in docker-compose.web.yml -- an operator's hosted-bot Discord OAuth registration would be unreachable in any real deployment regardless of .env"
done

echo "PASS: hosted-bot OAuth registration's env vars are wired into docker-compose.web.yml's console environment"

# Hosted bot service values: config.js reads all six server-side and they
# have no built-in default, so an operator who uses a hosted bot service can
# only set them in a real docker-compose deployment if they are passed through.
for hosted_service_var in MENTAT_BACKEND_REGISTER_URL MENTAT_LINK_AUTO_INVITE_START_URL MENTAT_LINK_CONFIRMATION_STATUS_URL MENTAT_LINK_CONSOLES_BASE_URL AUTO_INVITE_DISCORD_REDIRECT_URI AUTO_INVITE_DISCORD_CLIENT_ID; do
  grep -qE "^\\s*${hosted_service_var}:\\s*\"\\\$\\{${hosted_service_var}:-" "$compose_file" \
    || fail "$hosted_service_var is not passed through to the console service in docker-compose.web.yml -- an operator's hosted bot service setting would be unreachable in any real deployment regardless of .env"
done

echo "PASS: the hosted bot service values are wired into docker-compose.web.yml's console environment"
