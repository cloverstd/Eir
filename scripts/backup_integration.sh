#!/bin/sh
# Run inside the built Eir image so CI also checks the bundled PG clients.
set -eu
cd "$(dirname "$0")/.."
project="eir-test-backup-$$"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/eir-test-backup.XXXXXX")
export COMPOSE_PROJECT_NAME="$project" COMPOSE_FILE=compose.yaml:compose.test.yaml
export POSTGRES_PASSWORD=eir_isolated_test_only MQTT_URL=tcp://mosquitto:1883 EIR_PUBLIC_URL=http://eir:8080
export EIR_IMAGE=${EIR_TEST_IMAGE:-eir:backup-test}
export EIR_BACKUP_ADMIN_PASSWORD=
cleanup() {
  docker compose down --volumes --remove-orphans
  rm -f "$tmp/backup.test"
  rmdir "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
if [ "${EIR_TEST_SKIP_BUILD:-0}" != 1 ]; then docker compose build eir; fi
docker compose up -d --wait postgres
server=$(docker compose ps -q postgres)
test -n "$server"
CGO_ENABLED=0 GOOS=linux go test -c -o "$tmp/backup.test" ./internal/backup
docker run --rm --network "container:$server" \
  -v "$tmp/backup.test:/tmp/backup.test:ro" \
  -e "EIR_TEST_BACKUP_PG=postgres://eir:$POSTGRES_PASSWORD@127.0.0.1:5432/postgres?sslmode=disable" \
  --entrypoint /tmp/backup.test "$EIR_IMAGE" -test.run '^TestBackupIntegration$' -test.v
