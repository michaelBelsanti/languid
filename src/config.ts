// Every environment variable Languid's code reads, in one place: what kind of value it takes, checked when
// `languid serve` starts (a malformed one stops it, naming the variable, never the value). Code reads them with
// getEnv('NAME'), whose NAME must be listed here, at call time (tests set them while running); writes go through
// setEnv, and code that needs the whole environment (a child process's) through processEnv(). lint-ratchet's
// languid/rawEnv keeps `process.env` out of src/ everywhere but this file.

type Kind = 'text' | 'secret' | 'url' | 'number' | 'list' | 'flag'
interface Spec {
  kind: Kind
  /** A flag's own words besides 0/1, true/false, on/off and yes/no. */
  also?: readonly string[]
}

export const ENV = {
  APPDATA: { kind: 'text' },
  CLAUDE_CONFIG_DIR: { kind: 'text' },
  CODEX_HOME: { kind: 'text' },
  COMAIL_API_KEY: { kind: 'secret' },
  COMAIL_DID: { kind: 'text' },
  COMAIL_FROM: { kind: 'text' },
  DBUS_SESSION_BUS_ADDRESS: { kind: 'text' },
  DISPLAY: { kind: 'text' },
  FLY_APP_NAME: { kind: 'text' },
  FLY_IMAGE_REF: { kind: 'text' },
  FLY_MACHINE_ID: { kind: 'text' },
  FORCE_COLOR: { kind: 'flag' },
  HERMES_HOME: { kind: 'text' },
  HOME: { kind: 'text' },
  LANGUID_ADMIN_DIDS: { kind: 'list' },
  LANGUID_AGENT: { kind: 'text' },
  LANGUID_ALLOW_LOCAL_MODEL_URLS: { kind: 'flag' },
  LANGUID_APP: { kind: 'text' },
  LANGUID_AS: { kind: 'text' },
  LANGUID_BASELINES: { kind: 'flag' },
  LANGUID_BRAND_DID: { kind: 'text' },
  LANGUID_BSKY_DAILY_WAKES: { kind: 'number' },
  LANGUID_BSKY_LISTEN: { kind: 'flag' },
  LANGUID_BSKY_LISTEN_MS: { kind: 'number' },
  LANGUID_CLIENT_IP_HEADER: { kind: 'text' },
  LANGUID_CLIENT_KIND: { kind: 'text' },
  LANGUID_CLIENT_VERSION: { kind: 'text' },
  LANGUID_COLIBRI: { kind: 'flag' },
  LANGUID_COLIBRI_APPVIEW: { kind: 'text' },
  LANGUID_COLIBRI_DAILY_WAKES: { kind: 'number' },
  LANGUID_COLIBRI_LISTEN: { kind: 'flag' },
  LANGUID_COMMIT: { kind: 'text' },
  LANGUID_COMMUNITY_DID: { kind: 'text' },
  LANGUID_COMPUTERS_URL: { kind: 'url' },
  LANGUID_CUA_DRIVER: { kind: 'text' },
  LANGUID_DEBUG: { kind: 'flag' },
  LANGUID_DECISION_API_KEY: { kind: 'secret' },
  LANGUID_DECISION_MODEL: { kind: 'text' },
  LANGUID_DECISION_URL: { kind: 'url' },
  LANGUID_DEFAULT_MODEL: { kind: 'text' },
  LANGUID_DRAIN_MS: { kind: 'number' },
  LANGUID_EVAL_JUDGE: { kind: 'text' },
  LANGUID_EXEC_MODAL: { kind: 'flag' },
  LANGUID_FAIR_USE_STEPS: { kind: 'number' },
  LANGUID_FREE_HOSTED_AGENTS: { kind: 'number' },
  LANGUID_GROUPS: { kind: 'flag' },
  LANGUID_INBOX: { kind: 'text' },
  LANGUID_GROUPS_NOTIFY_URL: { kind: 'url' },
  LANGUID_GROUP_HOST: { kind: 'url' },
  LANGUID_GROUP_HOSTS: { kind: 'list' },
  LANGUID_GUEST_AGENT_USD_PER_DAY: { kind: 'number' },
  LANGUID_GUEST_MODEL: { kind: 'text' },
  LANGUID_GUEST_MODELS: { kind: 'list' },
  LANGUID_GUEST_TURNS_PER_10M: { kind: 'number' },
  LANGUID_GUEST_TURNS_PER_DAY: { kind: 'number' },
  LANGUID_GUEST_USD_PER_DAY: { kind: 'number' },
  LANGUID_HOME: { kind: 'text' },
  LANGUID_HOUSE_MODELS: { kind: 'list' },
  LANGUID_IMPORT_JOBS: { kind: 'number' },
  LANGUID_IMPORT_PACE_ALL: { kind: 'flag' },
  LANGUID_IMPORT_PDS_DAY_POINTS: { kind: 'number' },
  LANGUID_IMPORT_PDS_HOUR_POINTS: { kind: 'number' },
  LANGUID_IMPORT_PDS_SHARE: { kind: 'number' },
  LANGUID_IMPORT_WINDOW_MB: { kind: 'number' },
  LANGUID_INKLING_API_KEY: { kind: 'secret' },
  LANGUID_INKLING_BASE_URL: { kind: 'url' },
  LANGUID_INVITES_FROM: { kind: 'text' },
  LANGUID_JOB_IDLE_MS: { kind: 'number' },
  LANGUID_JOB_YIELD_MS: { kind: 'number' },
  LANGUID_JOIN_CODE: { kind: 'secret' },
  LANGUID_LAN_URL: { kind: 'url' },
  LANGUID_MAINTAINER_DIDS: { kind: 'list' },
  LANGUID_MAX_AGENTS_PER_OWNER: { kind: 'number' },
  LANGUID_MAX_LOADED_STORES: { kind: 'number' },
  LANGUID_METER_FLUSH_MS: { kind: 'number' },
  LANGUID_MODAL_GLM_URL: { kind: 'url' },
  LANGUID_MODAL_INFERENCE_URL: { kind: 'url' },
  LANGUID_MODEL: { kind: 'text' },
  LANGUID_NETWORK_JETSTREAM: { kind: 'list' },
  LANGUID_NETWORK_LISTEN: { kind: 'flag' },
  LANGUID_NO_BROWSER: { kind: 'flag' },
  LANGUID_NO_REPORTS: { kind: 'flag' },
  LANGUID_NO_UPDATE_CHECK: { kind: 'flag' },
  LANGUID_OAUTH_KEYS: { kind: 'secret' },
  LANGUID_OPENAI_API_KEY: { kind: 'secret' },
  LANGUID_OPENAI_BASE_URL: { kind: 'url' },
  LANGUID_OPENAI_MODELS: { kind: 'list' },
  LANGUID_OPENAI_PROVIDER: { kind: 'text' },
  LANGUID_OPEN_SIGNIN: { kind: 'flag' },
  LANGUID_OPEN_SIGNIN_CREDIT_USD: { kind: 'number' },
  LANGUID_OWNER_APP_PASSWORD: { kind: 'secret' },
  LANGUID_OWNER_PASSWORD: { kind: 'secret' },
  LANGUID_PDS: { kind: 'url' },
  LANGUID_PDS_ACCOUNTS: { kind: 'flag', also: ['closed', 'open'] },
  LANGUID_PDS_ADMIN_PASSWORD: { kind: 'secret' },
  LANGUID_PDS_PRIVATE_URL: { kind: 'url' },
  LANGUID_PDS_RATE_LIMIT_BYPASS_KEY: { kind: 'secret' },
  LANGUID_PLANS: { kind: 'flag', also: ['paused', 'open'] },
  LANGUID_PLC: { kind: 'url' },
  LANGUID_PRIVATE_HOSTS: { kind: 'list' },
  LANGUID_RESERVED_NAMES: { kind: 'list' },
  LANGUID_PROVIDER_DIAGNOSTICS: { kind: 'flag' },
  LANGUID_RATE_LIMITS: { kind: 'flag' },
  LANGUID_REMOTE_JOBS: { kind: 'flag' },
  LANGUID_REMOTE_STEPS: { kind: 'flag', also: ['modal', 'off'] },
  LANGUID_REPORT_LEVEL: { kind: 'flag', also: ['warn', 'error'] },
  LANGUID_REPORT_MESSAGE: { kind: 'text' },
  LANGUID_REPORT_NAME: { kind: 'text' },
  LANGUID_REPORT_STACK: { kind: 'text' },
  LANGUID_RUNNER_IDLE_EXIT: { kind: 'number' },
  LANGUID_RUNNER_NAME: { kind: 'text' },
  LANGUID_RUNNER_TOKEN: { kind: 'secret' },
  LANGUID_RUNNER_TOKEN_FILE: { kind: 'text' },
  LANGUID_SECRET_KEY: { kind: 'secret' },
  LANGUID_SERVICE_ACCOUNT_SUFFIX: { kind: 'text' },
  LANGUID_SELFHOST: { kind: 'flag' },
  LANGUID_SERVER: { kind: 'url' },
  LANGUID_SERVER_TOKEN: { kind: 'secret' },
  LANGUID_SERVICE_URL: { kind: 'url' },
  LANGUID_SIGN_IDENTITY: { kind: 'text' },
  LANGUID_SITES_HOST: { kind: 'text' },
  LANGUID_SMTP_FROM: { kind: 'text' },
  LANGUID_SMTP_URL: { kind: 'url' },
  LANGUID_SOURCE_TARBALL: { kind: 'url' },
  LANGUID_SOURCE_URL: { kind: 'url' },
  LANGUID_SPACES_MOVE: { kind: 'text' },
  LANGUID_SPACES_MOVE_ALLOW_SKIP: { kind: 'flag' },
  LANGUID_SPACE_URI_FORM: { kind: 'text' },
  LANGUID_STEP_HOST: { kind: 'text' },
  LANGUID_STEP_IDLE_MS: { kind: 'number' },
  LANGUID_STEP_SECRET: { kind: 'secret' },
  LANGUID_STEP_SEND_PATIENCE_MS: { kind: 'number' },
  LANGUID_WORKER_TOKEN: { kind: 'secret' },
  LANGUID_STORE_IDLE_MS: { kind: 'number' },
  LANGUID_TANGLED_API: { kind: 'url' },
  LANGUID_STAFF_NAMES: { kind: 'list' },
  LANGUID_TANGLED_JETSTREAM: { kind: 'list' },
  LANGUID_TANGLED_LISTEN: { kind: 'flag' },
  LANGUID_TELEMETRY: { kind: 'flag' },
  LANGUID_TELEMETRY_RECIPIENT: { kind: 'text' },
  LANGUID_TRAINING_HANDLES: { kind: 'list' },
  LANGUID_TRAIN_PYTHON: { kind: 'text' },
  LANGUID_TRANSCRIBE_API_KEY: { kind: 'secret' },
  LANGUID_TRANSCRIBE_MODEL: { kind: 'text' },
  LANGUID_TRANSCRIBE_URL: { kind: 'url' },
  LANGUID_TRIALS: { kind: 'flag' },
  LANGUID_URL: { kind: 'url' },
  LANGUID_VAPID_PRIVATE_KEY: { kind: 'secret' },
  LANGUID_VAPID_PUBLIC_KEY: { kind: 'secret' },
  LANGUID_VAPID_SUBJECT: { kind: 'text' },
  LANGUID_VERSION: { kind: 'text' },
  LETTA_API_KEY: { kind: 'secret' },
  LETTA_BASE_URL: { kind: 'url' },
  LETTA_CONFIG_DIR: { kind: 'text' },
  LETTA_LOCAL_BACKEND_DIR: { kind: 'text' },
  LOCALAPPDATA: { kind: 'text' },
  MODAL_INFERENCE_API_KEY: { kind: 'secret' },
  MODAL_TOKEN_ID: { kind: 'text' },
  MODAL_TOKEN_SECRET: { kind: 'secret' },
  NODE_TEST_CONTEXT: { kind: 'text' },
  NO_COLOR: { kind: 'flag' },
  OPENROUTER_API_KEY: { kind: 'secret' },
  PATH: { kind: 'text' },
  PI_CODING_AGENT_DIR: { kind: 'text' },
  REX_BLOCK: { kind: 'text' },
  REX_SESSION: { kind: 'secret' },
  SAIL_API_KEY: { kind: 'secret' },
  STRIPE_SECRET_KEY: { kind: 'secret' },
  STRIPE_TAX: { kind: 'flag' },
  STRIPE_WEBHOOK_SECRET: { kind: 'secret' },
  STRIPE_WEBHOOK_SECRET_TEST: { kind: 'secret' },
  SUDO_USER: { kind: 'text' },
  TELEGRAM_BOT_TOKEN: { kind: 'secret' },
  TINKER_API_KEY: { kind: 'secret' },
  TOGETHER_API_KEY: { kind: 'secret' },
  USER: { kind: 'text' },
  USERPROFILE: { kind: 'text' },
  WAYLAND_DISPLAY: { kind: 'text' },
  XDG_DATA_HOME: { kind: 'text' },
  XDG_RUNTIME_DIR: { kind: 'text' },
  XDG_STATE_HOME: { kind: 'text' },
} as const satisfies Record<string, Spec>

export type EnvName = keyof typeof ENV

/** The variable's value, as the process has it now (undefined when unset). */
export function getEnv(name: EnvName): string | undefined {
  return process.env[name]
}

/** Set a variable for this process and the children it starts; undefined unsets it. */
export function setEnv(name: EnvName, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

/** The whole environment: for a child process's, or a function that takes one to read from (tests pass their own). */
export function processEnv(): NodeJS.ProcessEnv {
  return process.env
}

const FLAG = ['', '0', '1', 'true', 'false', 'on', 'off', 'yes', 'no']

/** What's wrong with the environment, one line per variable, naming the variable and never its value. */
export function checkEnv(e: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = []
  for (const [name, spec] of Object.entries(ENV) as [EnvName, Spec][]) {
    const raw = e[name]
    if (raw === undefined) continue
    const v = raw.trim()
    if (spec.kind === 'number' && v !== '' && !Number.isFinite(Number(v))) problems.push(`${name} should be a number`)
    else if (spec.kind === 'url' && v !== '' && !URL.canParse(v)) problems.push(`${name} should be a URL`)
    else if (spec.kind === 'flag' && ![...FLAG, ...(spec.also ?? [])].includes(v.toLowerCase())) problems.push(`${name} should be one of ${[...FLAG.slice(1), ...(spec.also ?? [])].join(', ')}`)
  }
  return problems
}
