#!/bin/sh
# OpenClaw checks local GitHub identity even before a scenario registers its mock.
# The container is signed out; actual scenario calls still go to the runner.
if [ "$#" -eq 7 ] && [ "$*" = 'auth status --active --hostname github.com --json hosts' ]; then
  printf '%s\n' '{"hosts":{}}'
  exit 0
fi
if [ "$#" -eq 4 ] && [ "$*" = 'auth token --hostname github.com' ]; then
  exit 1
fi
exec node /opt/openclaw-test/mocks/dist/mock-cli-shim.js "$0" "$@"
