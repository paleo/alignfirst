#!/usr/bin/env bash
#
# Idempotent OpenClaw configuration seeder.
#
# Strategy: `openclaw setup --baseline` creates the initial config without onboarding; every
# customization then goes through `openclaw config set`, which runs the validator and migrates
# across versions. Secrets are derived from .env into ~/.openclaw/secrets/secrets.json and
# reach openclaw.json as file SecretRefs only. The seed also installs environment.d and the
# AlignFirst settings, and creates the companions directory.
#
# Run as the service account, from the seed snapshot:
#   sudo -i -u {{SERVICE_USER}} -- /home/{{SERVICE_USER}}/seed/seed.sh

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$DIR/.env"
OPENCLAW_HOME="$HOME/.openclaw"
SECRETS_FILE="$OPENCLAW_HOME/secrets/secrets.json"
GATEWAY_ENV_FILE="$OPENCLAW_HOME/.env"
ENVIRONMENT_DIR="$HOME/.config/environment.d"
ALIGNFIRST_HOME="$HOME/.alignfirst"
ALIGNFIRST_SETTINGS_FILE="$ALIGNFIRST_HOME/settings.json"
COMPANIONS_DIR="$ALIGNFIRST_HOME/companions"
DEPLOYMENT_PROFILES=
INSTRUCTION_FILE=
CODING_AGENT_CONFIG_DIR=

main() {
  load_env
  load_modules
  load_deployment_profiles
  # `${array[@]+"${array[@]}"}` keeps `set -u` quiet when a module declares an empty array.
  require_variables "${required_common[@]}" \
    ${required_surface[@]+"${required_surface[@]}"} \
    ${required_coding_agent[@]+"${required_coding_agent[@]}"}
  validate_common
  validate_surface
  validate_coding_agent
  prepare_filesystem
  write_secrets_store
  write_gateway_env
  ensure_config
  register_secrets_provider
  configure_common
  configure_surface
  configure_deployment_agents
  install_environment_files
  install_alignfirst_settings
  create_companions_dir
  verify
}

load_env() {
  if [ ! -f "$ENV_FILE" ]; then
    echo "[seed] missing $ENV_FILE — copy .env.example to .env, fill it in," \
      "then refresh the snapshot." >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
}

load_modules() {
  local module missing=()
  for module in common surface coding-agent; do
    if [ ! -f "$DIR/seed/$module.sh" ]; then missing+=("seed/$module.sh"); fi
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "[seed] missing in $DIR: ${missing[*]} — the rendered overlays are incomplete." >&2
    exit 1
  fi
  # shellcheck source=seed/common.sh
  . "$DIR/seed/common.sh"
  # shellcheck source=/dev/null
  . "$DIR/seed/surface.sh"
  # shellcheck source=/dev/null
  . "$DIR/seed/coding-agent.sh"
  local function_name
  for function_name in validate_common configure_common validate_surface configure_surface \
    validate_coding_agent configure_coding_agent; do
    if ! declare -F "$function_name" >/dev/null; then
      echo "[seed] $function_name is not defined by the seed modules." >&2
      exit 1
    fi
  done
  if [ -z "${surface_plugin_id:-}" ]; then
    echo "[seed] surface_plugin_id is not defined by seed/surface.sh." >&2
    exit 1
  fi
}

load_deployment_profiles() {
  DEPLOYMENT_PROFILES=$(node "$DIR/deployment-profiles.mjs" \
    "$DIR/alignfirst.settings.json" "$HOME" "$ALIGNFIRST_SETTINGS_FILE")
  if [ "$(jq -r '.harness' <<<"$DEPLOYMENT_PROFILES")" != "$coding_agent_kind" ]; then
    echo "[seed] deployment profiles do not match the coding-agent overlay" >&2
    exit 1
  fi
  INSTRUCTION_FILE=$(jq -r '.instructionFile' <<<"$DEPLOYMENT_PROFILES")
  CODING_AGENT_CONFIG_DIR=$(jq -r '.configDir' <<<"$DEPLOYMENT_PROFILES")
}

configure_deployment_agents() {
  # Reserve discovery names without touching credentials, sessions, caches or user subagent profiles.
  /usr/bin/node "$DIR/deployment-policy.mjs" prepare \
    "$DIR/alignfirst.settings.json" "$HOME" "$ALIGNFIRST_SETTINGS_FILE"
  local store
  while IFS= read -r store; do
    INSTRUCTION_FILE=$(jq -r '.instructionFile' <<<"$store")
    CODING_AGENT_CONFIG_DIR=$(jq -r '.configDir' <<<"$store")
    configure_coding_agent
  done < <(jq -c --arg harness "$coding_agent_kind" '.stores[] | select(.harness == $harness)' \
    <<<"$DEPLOYMENT_PROFILES")
}

prepare_filesystem() {
  echo "[seed] filesystem"
  # scratch/ sits inside the workspace because the workspace is a static media root read by
  # both delivery paths (MEDIA: and message attachments). It is not a bootstrap file and
  # apply-workspace.sh never enumerates it.
  mkdir -p "$OPENCLAW_HOME/workspace/scratch" "$ENVIRONMENT_DIR" \
    "$HOME/.cache/openclaw-compile-cache"
  install -d -m 700 "$OPENCLAW_HOME/secrets"
}

write_secrets_store() {
  echo "[seed] secret store — $SECRETS_FILE"
  local names=("${secret_variables_common[@]}" \
    ${secret_variables_surface[@]+"${secret_variables_surface[@]}"})
  if [ -n "${RUNTIME_API_KEY:-}" ]; then names+=(RUNTIME_API_KEY); fi
  # Names travel as arguments; node reads the values from its environment, so no value reaches
  # a command line, and JSON.stringify escapes them.
  node -e '
    const { writeFileSync } = require("node:fs");
    const [file, ...names] = process.argv.slice(1);
    const secrets = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    writeFileSync(file, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  ' "$SECRETS_FILE" "${names[@]}"
  chmod 600 "$SECRETS_FILE"
}

write_gateway_env() {
  echo "[seed] gateway env file — $GATEWAY_ENV_FILE"
  # Sole occupant: credentials that external CLIs read per call. Nothing else goes here.
  printf 'CONTEXT7_API_KEY=%s\n' "$CONTEXT7_API_KEY" > "$GATEWAY_ENV_FILE"
  chmod 600 "$GATEWAY_ENV_FILE"
}

ensure_config() {
  if [ ! -f "$OPENCLAW_HOME/openclaw.json" ]; then
    echo "[seed] initializing the config with openclaw setup --baseline"
    openclaw setup --baseline
  fi
}

register_secrets_provider() {
  echo "[seed] secrets provider — file provider over the secret store"
  # Registered before the first ref, so the final config resolves.
  set_json "secrets.providers.$secrets_provider_id" \
    '{"source":"file","path":"'"$SECRETS_FILE"'","mode":"json"}'
}

install_environment_files() {
  echo "[seed] environment.d — $ENVIRONMENT_DIR"
  install -m 644 "$DIR"/environment.d/*.conf "$ENVIRONMENT_DIR"/
  # environment.d does not expand variables, hence the generated file.
  printf 'DOCKER_HOST=unix:///run/user/%s/podman/podman.sock\n' "$(id -u)" \
    > "$ENVIRONMENT_DIR/runtime.conf"
  echo "[seed] a changed variable needs: systemctl --user daemon-reexec, then a gateway restart"
}

install_alignfirst_settings() {
  echo "[seed] AlignFirst settings — $ALIGNFIRST_SETTINGS_FILE"
  # Settings and the entire AlignFirst home stay service-owned and writable.
  if [ ! -d "$ALIGNFIRST_HOME" ]; then install -d -m 755 "$ALIGNFIRST_HOME"; fi
  # An interrupted seed leaves a backup: the settings in place before it.
  local previous="$ALIGNFIRST_SETTINGS_FILE.previous"
  if [ -f "$previous" ]; then mv -f "$previous" "$ALIGNFIRST_SETTINGS_FILE"; fi
  if cmp -s "$DIR/alignfirst.settings.json" "$ALIGNFIRST_SETTINGS_FILE"; then
    validate_coding_profiles
    return
  fi
  # AlignFirst validates the settings at their installed path: install the candidate, then restore
  # the previous settings when AlignFirst rejects it.
  if [ -f "$ALIGNFIRST_SETTINGS_FILE" ]; then mv "$ALIGNFIRST_SETTINGS_FILE" "$previous"; fi
  install -m 644 "$DIR/alignfirst.settings.json" "$ALIGNFIRST_SETTINGS_FILE"
  if validate_coding_profiles; then
    rm -f "$previous"
    return
  fi
  if [ -f "$previous" ]; then
    mv -f "$previous" "$ALIGNFIRST_SETTINGS_FILE"
  else
    rm -f "$ALIGNFIRST_SETTINGS_FILE"
  fi
  echo "[seed] alignfirst rejected $DIR/alignfirst.settings.json;" \
    "$ALIGNFIRST_SETTINGS_FILE keeps its previous state." >&2
  exit 1
}

validate_coding_profiles() {
  # Explicit overrides avoid the seed cwd's project-registry selection. Validate every enabled
  # coding profile, including profiles reachable only through --profile or a project registry.
  local profile
  while IFS= read -r profile; do
    ALIGNFIRST_ASSISTANT_HARNESS=openclaw \
      alignfirst assistant guide code --profile "$profile" >/dev/null || return 1
  done < <(jq -r '.profiles[]' <<<"$DEPLOYMENT_PROFILES")
}

create_companions_dir() {
  # The assistant manages companions and their registry directly.
  if [ ! -d "$COMPANIONS_DIR" ]; then install -d -m 755 "$COMPANIONS_DIR"; fi
}

verify() {
  audit_secrets
  echo "[seed] config validate"
  openclaw config validate
  echo "[seed] doctor (interactive; the first install adds --fix once, see 04-openclaw.md)"
  openclaw doctor
  echo "[seed] done. Apply with: systemctl --user restart openclaw-gateway"
}

audit_secrets() {
  echo "[seed] secrets audit"
  # Not `--check`: it fails on every finding, including the info-level LEGACY_RESIDUE that a
  # provider OAuth login (04-openclaw.md § 9) always produces. Fail on the actionable counters.
  openclaw secrets audit --json | node -e '
    const report = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const summary = report.summary;
    const failures = summary.plaintextCount + summary.unresolvedRefCount +
      summary.shadowedRefCount + summary.storeResidueCount;
    console.log(`[seed] secrets audit: ${JSON.stringify(summary)}`);
    if (failures > 0) {
      console.error(JSON.stringify(report.findings, null, 2));
      process.exit(1);
    }
  '
}

main "$@"
