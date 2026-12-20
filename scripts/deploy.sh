#!/bin/bash
# Deploys a version of the app.
#
# NOTE: Runs on the server, not locally
# NOTE: output ends up in GitHub Actions logs, which are public, so never print app logs or backup output here
set -euo pipefail

fail() {
	echo "ERROR: $1" >&2
	exit 1
}

# Safety: wrapped in one function so bash reads the whole script before running it
# This can prevent worst-case scenarios with being overwritten during deploys
main() {
	if [[ $# -ne 2 ]]; then
		fail 'usage: deploy.sh <version> <backup-script>'
	fi
	local version=$1
	local backup_script=$2

	if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
		fail "invalid version '$version', expected e.g. 0.15.0"
	fi

	# Directory of the script, where the compose file lives too.
	cd "$(dirname "$0")"

	exec 9> .deploy.lock
	flock -n 9 || fail 'another deploy is already running'

	echo "Checking config for $version"
	# Pin the version, so the compose file says exactly what's deployed
	sed "s/\${APP_VERSION:?}/$version/" compose.next.yaml > compose.pinned.yaml
	if grep -q 'APP_VERSION' compose.pinned.yaml; then
		fail 'could not pin the version in the compose file'
	fi
	# Not needed anymore, prevent is kicking around and causing confusion
	rm compose.next.yaml
	# Compose's errors and warnings can quote values from `.env`, so keep them on the server.
	# Warnings fail the deploy too, as the compose commands below would print them again.
	if ! (umask 077 && docker compose -f compose.pinned.yaml config -q 2> config.log) || [[ -s config.log ]]; then
		fail "invalid config (see $PWD/config.log)"
	fi

	# Pull now (before backup/startup), so a missing image fails early and the backup is as recent as possible.
	# Only pulls missing images, to guard against patch releases from services like the DB restarting the database during an app deploy.
	echo 'Pulling images'
	docker compose -f compose.pinned.yaml pull -q --policy missing

	local project
	local volumes
	project=$(docker compose -f compose.pinned.yaml config | sed -n 's/^name: //p')
	volumes=$(docker volume ls -q)
	if grep -qxF "${project}_clash-armies-db" <<< "$volumes"; then
		echo 'Backing up database'
		"$backup_script" < /dev/null > backup.log 2>&1 || fail "backup failed, bailing (see $PWD/backup.log)"
	else
		echo 'No database yet (first deploy), skipping backup'
	fi

	echo "Starting $version"
	mv compose.pinned.yaml compose.yaml
	# Waits for the app to be healthy, which it only is once migrations have finished.
	# The timeout should be longer than the Dockerfile health check's start period.
	if ! docker compose up -d --wait --wait-timeout 360; then
		docker compose ps --all
		fail "$version did not become healthy (see logs with: cd $PWD && docker compose logs -f -n 500)"
	fi

	docker compose ps
	echo "Deployed $version"
}

main "$@"
exit
