#!/bin/sh
# Starts the image, stops it, updates it and breaks it, the way it goes in real life.
set -eu
image="$1"
volume="taska-try-$$"
name="taska-try-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm -f "$volume" >/dev/null 2>&1 || true' EXIT

start() {
  docker run -d --name "$name" --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1:8275:8275 "$@" "$image" >/dev/null
}
wait_for() {
  for _ in $(seq 1 60); do
    status=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8275/healthz || true)
    [ "$status" = "$1" ] && return 0
    sleep 0.5
  done
  echo "Expected $1, got $status"
  docker logs "$name" 2>&1 || true
  return 1
}
call() {
  curl -sf -b cookies.txt -c cookies.txt -H 'Origin: http://127.0.0.1:8275' -H 'Content-Type: application/json' "$@"
}

echo '- a first start, with a volume that Docker made'
start -v "$volume:/data"
wait_for 200
code=$(docker logs "$name" 2>&1 | sed -n 's/.*first start is //p')
call -d "{\"code\":\"$code\",\"password\":\"correct horse\",\"timeZone\":\"Europe/Berlin\"}" http://127.0.0.1:8275/api/setup
call -d '{"id":"abcdefgh1234","name":"Water the plants","every":1,"unit":"w","left":3,"groupId":null}' http://127.0.0.1:8275/api/tasks >/dev/null
test "$(docker exec "$name" id -u)" != 0
printf 'battery staple\n' | docker exec -i "$name" taska password
backup=$(docker exec "$name" taska backups | sed -n 's/^  //p' | head -1)

echo '- it stops at once, instead of being killed after ten seconds'
before=$(date +%s)
docker stop "$name" >/dev/null
test $(($(date +%s) - before)) -lt 6
test "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0
docker rm "$name" >/dev/null

echo '- a new container finds the same data'
start -v "$volume:/data"
wait_for 200
call -d '{"password":"battery staple"}' http://127.0.0.1:8275/api/sign-in >/dev/null
call http://127.0.0.1:8275/api/home | grep -q 'Water the plants'
docker rm -f "$name" >/dev/null

echo '- restoring a backup with a command'
docker run --rm -v "$volume:/data" "$image" restore "$backup"

echo '- a folder it may not write to gives a clear message'
folder=$(mktemp -d)
chmod 755 "$folder"
docker run --name "$name" --user 12345:12345 -v "$folder:/data" "$image" >out.txt 2>&1 && exit 1
grep -q 'cannot write to its data folder' out.txt
grep -q 'chown -R 12345' out.txt
docker rm -f "$name" >/dev/null

echo '- compose.yaml, and moving existing data into it, as described in docs/server.md'
docker run -d --name "$name" -v "$volume:/data" "$image" >/dev/null
docker cp "$name:/data" "$folder/moved" >/dev/null
docker rm -f "$name" >/dev/null
sed "s#image: .*#image: $image#" compose.yaml > "$folder/compose.yaml"
compose() { docker compose --project-directory "$folder" -f "$folder/compose.yaml" "$@"; }
trap 'compose down -v >/dev/null 2>&1 || true; docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm -f "$volume" >/dev/null 2>&1 || true' EXIT
compose create
compose cp "$folder/moved/." taska:/data
compose run --rm --user root --cap-add CHOWN --cap-add DAC_OVERRIDE --entrypoint chown taska -R node:node /data
compose up -d
wait_for 200
call -d '{"password":"battery staple"}' http://127.0.0.1:8275/api/sign-in >/dev/null
compose exec -T taska taska backup
compose stop
compose run --rm -T taska backups
compose run --rm -T taska restore "$backup"
compose up -d
wait_for 200
compose down -v
rm -f cookies.txt out.txt
echo 'All good.'
