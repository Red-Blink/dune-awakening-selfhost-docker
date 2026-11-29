#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

[ -f .env ] && . ./.env
[ -r runtime/generated/battlegroup.env ] && . runtime/generated/battlegroup.env

[ -r runtime/generated/image-tags.env ] && . runtime/generated/image-tags.env
source runtime/scripts/host-paths.sh
source runtime/scripts/runtime-env.sh
source runtime/scripts/image-tags.sh
source runtime/scripts/generated-file-paths.sh
source runtime/scripts/fake-k8s-serviceaccount.sh
WORLD_IMAGE_TAG="$(resolve_world_image_tag)"
IMAGE="registry.funcom.com/funcom/self-hosting/seabass-server-bg-director:${WORLD_IMAGE_TAG}"
DIRECTOR_PORT="$(resolve_director_port)"

TOKEN_FILE="runtime/secrets/funcom-token.txt"
RMQ_SECRET_FILE="runtime/secrets/rmq-http-token-auth-secret.txt"
FLS_APIKEY_FILE="runtime/secrets/fls-apikey.txt"

if [ ! -s "$TOKEN_FILE" ]; then
  echo "Missing Funcom token file: $TOKEN_FILE"
  exit 1
fi

if [ ! -s "$RMQ_SECRET_FILE" ]; then
  openssl rand -hex 32 > "$RMQ_SECRET_FILE"
  chmod 600 "$RMQ_SECRET_FILE"
fi

if [ ! -s "$FLS_APIKEY_FILE" ]; then
  openssl rand -hex 16 > "$FLS_APIKEY_FILE"
  chmod 600 "$FLS_APIKEY_FILE"
fi

FUNCOM_TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")"
RMQ_HTTP_TOKEN_AUTH_SECRET="$(tr -d '\r\n' < "$RMQ_SECRET_FILE")"
FLS_APIKEY="$(tr -d '\r\n' < "$FLS_APIKEY_FILE")"

SERVER_LOGIN_PASSWORD_SECRET="$(resolve_server_login_password_secret)"
USERNAME_SERVER_LOGIN_SECRET="$(resolve_username_server_login_secret)"
LOGIN_PASSWORD_SKEW_SECONDS="$(resolve_login_password_skew_seconds)"

SERVER_TITLE="$(resolve_server_title)"
SERVER_REGION="$(resolve_server_region)"
SERVER_IP="$(resolve_server_ip)"
HOST_DATACENTER_ID_VALUE="$(resolve_host_datacenter_id)"
BATTLEGROUP_ID="$(resolve_battlegroup_id)"
DUNE_DB_PASSWORD="${DUNE_DB_PASSWORD:-dune}"
FAKE_K8S_SERVICEACCOUNT_DIR="$(fake_k8s_serviceaccount_dir director)"


mkdir -p runtime/director/config
mkdir -p runtime/generated/director-bundle
mkdir -p "$FAKE_K8S_SERVICEACCOUNT_DIR"

repair_generated_file_path runtime/director/config/director_config.ini

# The file collects secrets (login secrets, the GME AppKey) before the chmod 600 below, so it is
# created private rather than at the default umask.
(umask 077 && : >runtime/director/config/director_config.ini)
chmod 600 runtime/director/config/director_config.ini
cat > runtime/director/config/director_config.ini <<'EOF'
[Battlegroup]
AuthorizationPreset=BattlegroupInternal
; Refresh each Sietch's browser heartbeat independently of settings changes.
; The Director default is 28800 seconds; its separate battlegroup heartbeat
; does not refresh the per-partition timestamp sent by this update path.
FlsServerHeartbeatUpdateFrequencySeconds=60
EOF

if [ -s runtime/generated/director-character-transfer.ini ]; then
  awk '
    /^\[/ { next }
    /^[[:space:]]*(;|#|$)/ { print; next }
    { print }
  ' runtime/generated/director-character-transfer.ini >> runtime/director/config/director_config.ini
fi

cat >> runtime/director/config/director_config.ini <<'EOF'

[InstancingModes]
Overmap=SingleServer
Survival_1=Dimension
DeepDesert_1=Dimension
CB_Halloween_Event_Shipwreck_01=ClassicalInstancing

[Server]
PlayerHardCap=40
ShouldUpdatePlayerCountOnFls=false
ForceLock=false
DauCap=1000000
WauCap=3360
HbsCap=1000000
AllowGroupTravel=false
ScalingResourceTarget=ServerSetScale

[Overmap]
PlayerHardCap=1000

[Survival_1]
PlayerHardCap=60
ShouldUpdatePlayerCountOnFls=true
NpeGrantDurationInMinutes=90

[DeepDesert_1]
PlayerHardCap=80
QueueFailMap=Overmap
QueueFailLocation=-32289.657183, -138433.689956, 500.000000

; Preserve the stock solo-story admission rules. The global cap otherwise
; lets another player enter an occupied story and immediately get sent back
; by RemoveFromStory, even when an empty instance is available.
[CB_Story_Hephaestus]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Story_Ecolab_Carthag]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Story_WaterFatManor]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Arrakis_Generic_Sietch_Room]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Arrakis_Story_Paranoid_PrayerRoom]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Arrakis_Story_Glutton_DiningRoom]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Story_DestroyedZanovar]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Story_OrbitalMonitor]
PlayerHardCap=1
KeepPartiesTogether=false
NumExtraServers=0

[CB_Dungeon_Hephaestus]
NumExtraServers=0

[CB_Dungeon_OldCarthag]
NumExtraServers=0

; Preserve the native event contract: one party of up to four players.
[CB_Halloween_Event_Shipwreck_01]
PlayerHardCap=4
MaxParties=1
QueueFailMap=Overmap

[CB_Ecolab_Bronze_Green_024]
NumExtraServers=0

[CB_Ecolab_Bronze_Green_089]
NumExtraServers=0

[CB_Ecolab_Bronze_Green_136]
NumExtraServers=0

[CB_Ecolab_Bronze_Green_152]
NumExtraServers=0

[CB_Ecolab_Bronze_Green_195]
NumExtraServers=0

[CB_Overland_M_01]
NumExtraServers=0

[CB_Overland_S_04]
NumExtraServers=0

[CB_Overland_S_05]
NumExtraServers=0

[CB_Overland_S_06]
NumExtraServers=0
MaxParties=1

[CB_Overland_S_07]
NumExtraServers=0
MaxParties=1

[CB_Overland_S_08]
NumExtraServers=0
MaxParties=1

[CB_Story_BanditFortress01]
NumExtraServers=0

[CB_Dungeon_ThePit]
NumExtraServers=0

[SH_Arrakeen]
PlayerHardCap=80
ShouldUpdatePlayerCountOnFls=false
AllowGroupTravel=false
NumExtraServers=0
MinServers=0

[SH_HarkoVillage]
PlayerHardCap=80
ShouldUpdatePlayerCountOnFls=false
AllowGroupTravel=false
NumExtraServers=0
MinServers=0

[Story_ArtOfKanly]
PlayerHardCap=30
ShouldUpdatePlayerCountOnFls=false
AllowGroupTravel=false
NumExtraServers=0

[Story_Faction_Outpost_Atre]
PlayerHardCap=1
ShouldUpdatePlayerCountOnFls=false
AllowGroupTravel=false
KeepPartiesTogether=false
NumExtraServers=0

[Story_Faction_Outpost_Hark]
PlayerHardCap=1
ShouldUpdatePlayerCountOnFls=false
AllowGroupTravel=false
KeepPartiesTogether=false
NumExtraServers=0

[Story_HeighlinerDungeon]
PlayerHardCap=1
ShouldUpdatePlayerCountOnFls=false
AllowGroupTravel=false
KeepPartiesTogether=false
NumExtraServers=0
EOF

if [ -s runtime/generated/director-deepdesert-dual.ini ]; then
  cat runtime/generated/director-deepdesert-dual.ini >> runtime/director/config/director_config.ini
fi

# Keep the public directory's capacity source independent from the live
# Director bind mount. Self-updates and Console rebuilds can safely retain this
# secret-free snapshot without copying Director authentication material.
DIRECTOR_CAPACITY_SNAPSHOT="runtime/generated/director-capacity.ini"
repair_generated_file_path "$DIRECTOR_CAPACITY_SNAPSHOT"
capacity_snapshot_tmp="$(mktemp runtime/generated/.director-capacity.ini.tmp.XXXXXX)"
awk '
  /^\[[^]]+\]$/ { print; next }
  /^(PlayerHardCap|ShouldUpdatePlayerCountOnFls)=/ { print }
' runtime/director/config/director_config.ini > "$capacity_snapshot_tmp"
chmod 600 "$capacity_snapshot_tmp"
# A root-run restart (the game auto-update unit) must not leave the snapshot
# unreadable to the host user's Console.
dune_set_host_path_owner "$capacity_snapshot_tmp"
mv -f "$capacity_snapshot_tmp" "$DIRECTOR_CAPACITY_SNAPSHOT"

cat >> runtime/director/config/director_config.ini <<EOF

[AuthenticationConfiguration]
DefaultScheme=BackendLogin
DefaultAuthenticateScheme=BackendLogin
DefaultChallengeScheme=BackendLogin
AuthenticationScheme=BackendLogin
RequireAuthenticatedSignIn=false

[BackendLoginConfiguration]
Secret=$USERNAME_SERVER_LOGIN_SECRET
UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET
ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET
ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET
UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET
LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS
LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS

[AuthenticationConfiguration:BackendLoginConfiguration]
Secret=$USERNAME_SERVER_LOGIN_SECRET
UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET
ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET
ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET
UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET
LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS
LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS

[AuthenticationConfiguration:SchemeMap:BackendLogin]
Secret=$USERNAME_SERVER_LOGIN_SECRET
UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET
ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET
ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET
UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET
LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS
LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS

[AuthenticationConfiguration:SchemeMap:BackendLogin:BackendLoginConfiguration]
Secret=$USERNAME_SERVER_LOGIN_SECRET
UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET
ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET
ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET
UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET
LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS
LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS

[ServerAuthenticationSecrets]
UsernameServerLoginSecret="$USERNAME_SERVER_LOGIN_SECRET"
ServerLoginPasswordSecret="$SERVER_LOGIN_PASSWORD_SECRET"
EOF

# Voice tokens for the optional voice relay (runtime/scripts/voice-relay.sh). The relay
# checks them with the same AppKey, so both read runtime/secrets/gme-appkey.txt.
# BattlEye blocks the voice client file, so a relay left on when BattlEye was turned on is
# stopped here (with a warning), where the BattlEye setting takes effect.
if [ -x runtime/scripts/voice-relay.sh ]; then
  runtime/scripts/voice-relay.sh guard || echo "Warning: the voice relay BattlEye check failed." >&2
  # After an update: the token library must be rebuilt before the Director loads it below.
  runtime/scripts/voice-relay.sh prepare >/dev/null 2>&1 ||
    echo "Warning: the voice relay could not be rebuilt; the Director keeps the existing voice token library. Check: dune voice-relay reconcile" >&2
fi
# Read as data, not sourced: just the two keys this needs, validated.
voice_relay_enabled=false
voice_relay_appid=1000000001
if [ -r runtime/generated/voice-relay.env ]; then
  grep -qx 'DUNE_VOICE_RELAY_ENABLED=true' runtime/generated/voice-relay.env && voice_relay_enabled=true
  voice_relay_env_appid="$(sed -n 's/^VOICE_RELAY_APPID=\([0-9]\{1,10\}\)$/\1/p' runtime/generated/voice-relay.env | head -n 1)"
  [ -n "$voice_relay_env_appid" ] && voice_relay_appid="$voice_relay_env_appid"
fi
if [ "$voice_relay_enabled" = "true" ] && [ -s runtime/secrets/gme-appkey.txt ]; then
  GME_APPKEY="$(tr -d '\r\n' <runtime/secrets/gme-appkey.txt)"
  cat >> runtime/director/config/director_config.ini <<EOF

[GmeSettings]
GmeAppId=$voice_relay_appid
GmeAppKey=$GME_APPKEY
EOF
  unset GME_APPKEY
fi
# Signed voice tokens: the Director loads our libAuthbuffer.so instead of its own, and reads
# per-token hints from conf/token.conf (a directory mount, so later rewrites reach it).
voice_auth_args=()
if [ "$voice_relay_enabled" = "true" ]; then
  voice_relay_ttl="$(sed -n 's/^VOICE_TOKEN_TTL_HOURS=\([0-9]\{1,3\}\)$/\1/p' runtime/generated/voice-relay.env | head -n 1)"
  if [ -s runtime/generated/voice-auth/libAuthbuffer.so ] && [ ! -L runtime/generated/voice-auth/libAuthbuffer.so ] &&
     runtime/scripts/voice-relay.sh token-conf; then
    voice_auth_args=(
      -v "$(host_path "$PWD/runtime/generated/voice-auth/libAuthbuffer.so"):/Tools/Battlegroups/Director/BattlegroupDirector/libAuthbuffer.so:ro"
      -v "$(host_path "$PWD/runtime/generated/voice-auth/conf"):/run/dune-voice:ro"
      -e "VOICE_TOKEN_TTL_HOURS=${voice_relay_ttl:-24}"
    )
  else
    echo "Warning: the voice token library is missing (run: dune voice-relay reconcile). The Director will issue stock voice tokens, which the voice relay refuses." >&2
  fi
fi

prepare_fake_k8s_serviceaccount "$FAKE_K8S_SERVICEACCOUNT_DIR" funcom-seabass-dune-docker
chmod 755 runtime/director/config
chmod 600 runtime/director/config/director_config.ini

if [ ! -f runtime/director/config/director_config.ini ]; then
  echo "Failed to prepare director config file: runtime/director/config/director_config.ini"
  exit 1
fi

docker network create dune-net 2>/dev/null || true
docker rm -f dune-director 2>/dev/null || true

docker run -d \
  "${DUNE_DOCKER_LOG_ARGS[@]}" \
  --name dune-director \
  --network dune-net \
  --restart unless-stopped \
  -p "127.0.0.1:${DIRECTOR_PORT}:11717/tcp" \
  -v "$(host_path "$PWD/runtime/director/config/director_config.ini"):/Tools/Battlegroups/Director/BattlegroupDirector/director_config.ini:ro" \
  -v "$(host_path "$PWD/runtime/generated/director-bundle"):/opt/dune-director-bundle" \
  -v "$(host_path "$FAKE_K8S_SERVICEACCOUNT_DIR"):/run/secrets/kubernetes.io/serviceaccount:ro" \
  -e "DOTNET_BUNDLE_EXTRACT_BASE_DIR=/opt/dune-director-bundle" \
  -e "KUBERNETES_SERVICE_HOST=igwo.local" \
  -e "KUBERNETES_SERVICE_PORT=6443" \
  -e "KUBERNETES_SERVICE_PORT_HTTPS=6443" \
  -e "KUBERNETES_SERVICE_PATH=/run/secrets/kubernetes.io/serviceaccount" \
  -e "BATTLEGROUP=$BATTLEGROUP_ID" \
  -e "BATTLEGROUP_DISPLAY_NAME=$BATTLEGROUP_ID" \
  -e "BATTLEGROUP_TITLE=$SERVER_TITLE" \
  -e "BATTLEGROUP_REGION_NAME=$SERVER_REGION" \
  -e "FuncomLiveServices__ServiceAuthToken=$FUNCOM_TOKEN" \
  -e "FuncomLiveServices__RmqTlsEnabled=true" \
  -e "RMQ_HTTP_TOKEN_AUTH_SECRET=$RMQ_HTTP_TOKEN_AUTH_SECRET" \
  -e "AuthenticationConfiguration__DefaultScheme=BackendLogin" \
  -e "AuthenticationConfiguration__DefaultAuthenticateScheme=BackendLogin" \
  -e "AuthenticationConfiguration__DefaultChallengeScheme=BackendLogin" \
  -e "AuthenticationConfiguration__AuthenticationScheme=BackendLogin" \
  -e "AuthenticationConfiguration__RequireAuthenticatedSignIn=false" \
  -e "DUNE_SERVER_LOGIN_PASSWORD_SECRET=$SERVER_LOGIN_PASSWORD_SECRET" \
  -e "DUNE_USERNAME_SERVER_LOGIN_SECRET=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "DUNE_LOGIN_PASSWORD_SKEW_SECONDS=$LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "BackendLoginConfiguration__Secret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "BackendLoginConfiguration__UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "BackendLoginConfiguration__ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET" \
  -e "BackendLoginConfiguration__ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET" \
  -e "BackendLoginConfiguration__UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET" \
  -e "BackendLoginConfiguration__LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "BackendLoginConfiguration__LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__Secret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "AuthenticationConfiguration__BackendLoginConfiguration__LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__Secret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__Secret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__UsernameServerLoginSecret=$USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__ServerLoginPasswordSecret=$SERVER_LOGIN_PASSWORD_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__ServerLoginPasswordSecretEnvironmentVariable=DUNE_SERVER_LOGIN_PASSWORD_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__UsernameServerLoginSecretEnvironmentVariable=DUNE_USERNAME_SERVER_LOGIN_SECRET" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__LoginPasswordSkewEnvironmentVariable=DUNE_LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "AuthenticationConfiguration__SchemeMap__BackendLogin__BackendLoginConfiguration__LoginPasswordSkew=$LOGIN_PASSWORD_SKEW_SECONDS" \
  -e "fls-apikey=$FLS_APIKEY" \
  -e "HOST_DATACENTER_ID=$HOST_DATACENTER_ID_VALUE" \
  -e "HOST_DATACENTER_IP_ADDRESS=$SERVER_IP" \
  -e "ASPNETCORE_URLS=http://0.0.0.0:11717" \
  -e "DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false" \
  -e "Database_address=dune-postgres:5432" \
  -e "Database_name=dune" \
  -e "Database_user=dune" \
  -e "Database_password=$DUNE_DB_PASSWORD" \
  ${voice_auth_args[@]+"${voice_auth_args[@]}"} \
  "$IMAGE" \
  --RMQGameHostname=dune-rmq-game \
  --RMQGamePort=5672 \
  --RMQAdminHostname=dune-rmq-admin \
  --RMQAdminPort=5672

prune_legacy_fake_k8s_serviceaccounts

sleep 12

docker ps --filter "name=dune-director" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

echo
echo "=== director logs ==="
if ! docker logs --tail 160 dune-director; then
  echo "Director logs are not available from Docker."
  echo
  echo "=== director container state ==="
  docker inspect dune-director --format 'Status={{.State.Status}} ExitCode={{.State.ExitCode}} OOMKilled={{.State.OOMKilled}} RestartCount={{.RestartCount}} Started={{.State.StartedAt}} Finished={{.State.FinishedAt}} Error={{.State.Error}}' 2>/dev/null || true
fi
