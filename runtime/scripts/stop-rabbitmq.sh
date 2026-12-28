#!/usr/bin/env bash
set -euo pipefail

# A recreated broker always gets fresh storage. Only retire the image's private
# volume when this launcher opted in and the node can confirm it's idle. RabbitMQ
# "messages" includes both ready and unacknowledged deliveries.
broker_is_idle() {
  local result
  result="$(timeout --kill-after=1s 5s docker exec \
    -e 'RABBITMQ_CTL_ERL_ARGS=+S 1:1 +SDcpu 1 +SDio 1' "$1" \
    rabbitmqctl -q -t 4 eval '
      Ready = lists:keymember(rabbit, 1, application:which_applications()),
      Queues = rabbit_amqqueue:info_all(<<"/">>, [messages, type, state]),
      Ready andalso
      rabbit_vhost:list_names() =:= [<<"/">>] andalso
      rabbit_networking:connections_local() =:= [] andalso
      length(Queues) =:= rabbit_amqqueue:count() andalso
      lists:all(fun(Q) ->
        proplists:get_value(state, Q) =:= running andalso
        lists:member(proplists:get_value(type, Q), [classic, quorum]) andalso
        proplists:get_value(messages, Q) =:= 0
      end, Queues).
    ' 2>/dev/null)" || return 1
  [ "$result" = true ]
}

remove_broker() {
  local name="$1" details id policy
  local -a flags=(-f)
  # Pin the inspected container ID. Never sweep dangling volumes or pass
  # --volumes for legacy containers or unexpected additional volume mounts.
  details="$(docker container inspect --format \
    '{{.Id}} {{.State.Running}} {{index .Config.Labels "app.dunedocker.rabbitmq-data"}} {{range .Mounts}}{{if eq .Type "volume"}}{{.Destination}} {{end}}{{end}}' \
    "$name" 2>/dev/null)" || return 0
  read -r id policy <<< "$details"
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] || return 0
  if [ "$policy" = 'true ephemeral /var/lib/rabbitmq' ] && broker_is_idle "$id"; then
    # Docker retains named volumes, shared volumes and bind mounts.
    flags+=(--volumes)
  else
    echo "Keeping $name storage. The broker was not confirmed idle and disposable." >&2
  fi
  docker rm "${flags[@]}" "$id" >/dev/null
}

# Bound shutdown latency to one probe window for the pair.
remove_broker dune-rmq-game &
game_pid=$!
remove_broker dune-rmq-admin &
admin_pid=$!
rc=0
wait "$game_pid" || rc=1
wait "$admin_pid" || rc=1
exit "$rc"
