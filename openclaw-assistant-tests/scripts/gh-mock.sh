#!/bin/sh
# OpenClaw checks GitHub identity before the scenario registers its mock.
case "$*" in
  'auth status --active --hostname github.com --json hosts') printf '%s\n' '{"hosts":{}}'; exit 0 ;;
  'auth token --hostname github.com') exit 1 ;;
esac
exec node /opt/openclaw-test/mocks/dist/mock-cli-shim.js "$0" "$@"
