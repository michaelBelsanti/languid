// languid service: the one place that reads and writes agent records.
//
// Clients (pi-languid, future UIs, the hosted harness) never touch the PDS or
// hold agent credentials. They call these XRPC methods with a bearer token
// that identifies an owner (a session from `languid login`, which signs in
// with the owner's atproto account, or the installation's own token), and see
// only that owner's agents, computers and runs. Browsers get a landing page at
// `/` and can sign in there too (src/web.ts); a browser's session cookie opens
// the service's pages and the chat at /agents/<name>, never its XRPC methods.
// The service:
//   - compiles each request's context from the agent's records,
//   - records turns, assigning computer tool calls to exactly one computer,
//   - executes tools (block edits here, computer tools on runners, which
//     long-poll this service for jobs: see src/hub.ts and src/runner.ts),
//   - serializes every write per agent. The Spaces alpha has no
//     compare-and-swap, so a single writer is what keeps block edits from
//     overwriting each other.

import { setBreachHandler, withEvalRun } from './eval-guard.ts'
import { configureReplyGuard } from './reply-guard.ts'
import { hostAllowed, hostOf, normalizeDomain, withDomain } from './fetch-domains.ts'
/** The web fetch method: its Always allow saves the site. */
const WEB_FETCH_METHOD = 'ai.languid.web.fetch'
/** Ways a turn reaches an agent from someone other than its owner (chat-app bots, Bluesky, Colibri, groups, agent messaging). */
const STRANGER_VIAS: ReadonlySet<string> = new Set(['discord', 'telegram', 'bluesky', 'colibri', 'group', 'message', 'atproto'])
import crypto from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { getSupportedThinkingLevels, type AssistantMessage, type Model, type Models, type ToolResultMessage, type UserMessage } from '@earendil-works/pi-ai'
import { DEFAULT_REASONING, Harness, type MachineRun } from './harness.ts'
import { IDLE_LIMITS, idleCompactionDue, idleSettings } from './compaction.ts'
import { APP_PASSWORD_NAME_HELP, APP_PASSWORD_NSIDS, APP_PASSWORD_OPERATIONS, appPasswordName, manageAppPasswords, type AppPasswordOperation } from './app-passwords.ts'
import { accountOnPds, adoptOpsAgent, agentSession, checkHandle, createAccount, createAgent, createLinkedAgent, createSelfAgent, DELETE_GRACE_DAYS, deactivateAgent, deleteAccount, ensureBotLabel, hasBotLabel, handleDomain, installationAuthority, isOpsAgent, knownAccounts, moveHandle, normalizeAgentName, OPS_AGENT, OPS_AGENT_KEPT, opsAuthority, purgeDeletedAgents, trainingAuthority, resolveHandle, selfAgentName, setAccountPassword, setSelfAgentSessions } from './manager.ts'
import { casePage, evalsPage, type EvalRunRow } from './eval-page.ts'
import type { ToolStreamEvent } from './tool-stream.ts'
import type { Actor } from './atproto/space.ts'
import { Session, XrpcError, type AgentSession, type PdsCall } from './atproto/xrpc.ts'
import { cleanImportWrite, IMPORT_BATCH, ImportInputError, type ImportWrite } from './letta-import.ts'
import { canonicalModelId, canonicalModelIds, canonicalModelRef, createModels, flatRate, INKLING, UPSTREAM_INKLING } from './models.ts'
import { CHECK_TRIALS, checkCostUsd, checkOutcome, evalCheckPage, type CheckChange } from './eval-check.ts'
import { CHANGE_CARD_TOOLS, changeCard, isFixProposal } from './change-card.ts'
import { MACHINE_CARD_TOOLS, machineCard, typicalRunCost, type MachineCardContext, type MachineLine } from './machine-card.ts'
import { canInfer, chargeInference, DEFAULT_MAX_OUTPUT_TOKENS, estimateReservationUsd, inferenceRefusal, MAX_PENDING_COMPLETIONS, newCompletionId, pendingCompletions, pruneCompletions, Sail, SAIL_MODELS, SailError, SPEEDS, type Completion as SailCompletion, type Speed as SailSpeed } from './sail.ts'
import { backfillCandidates, suggestTitle } from './auto-title.ts'
import { ClaudeConnections } from './anthropic.ts'
import { GeminiConnections, VertexConnections } from './google.ts'
import { KeyError, OpenRouterConnections } from './model-keys.ts'
import { CustomEndpoints, EndpointError, type EndpointView, isCustomProvider, isTuned, localCustomCalls, tunedFor } from './custom-endpoints.ts'
import { KEY_CONNECTIONS, type KeyConnection, type KeyStatus, keyPage, modelsPage } from './models-page.ts'
import { addServerPage, editServerPage } from './own-server-section.ts'
import { AuthStreaks } from './auth-streaks.ts'
import { ChatGPTConnections, CODEX, renewingChatGPT, withOwnerChatGPT, XAI, type Connection as SubscriptionConnection } from './chatgpt.ts'
import { codexSpeeds } from './codex-speeds.ts'
import { type Connection, naturalDesc, newestModel, pushRecent } from './model-groups.ts'
import { isVia, now, NSID, onboardingMemory, languidSystemMemory, SYSTEM_DESCRIPTION, aboutAnswers, ABOUT_LIMITS, PACE_APPROVAL, ownerProfileMemory, publicProfileMemory, parseOwnerProfile, withOwnerAnswers, type OwnerProfile, type ApprovalRequest, type ToolApproval, type ChatIntent, type ComputerNode, type MessagePart, type Schedule, type ToolCall, type Wakeup, type Machine } from './records.ts'
import { DEFAULT_SERVICE, displayNameOf, getAgent, home, keepUsageOutOfState, loadState, peekState as peekStateOnDisk, saveState, updateState, type AgentEntry, type PendingTask, type State } from './state.ts'
import { stateReader, type StateView } from './state-access.ts'
import { agentRefusal, FREE_HOSTED_AGENTS, grandfatherFamiliars, hostedAgentsOf, hostedHere, pausedFamiliars, sameHost } from './agent-tier.ts'
import { approvalOf, moveRules } from './approvals.ts'
import { bashCommand, parseCommands, RULE_TOOLS, suggestCommand, toolMode, type ComputerRules } from './permissions.ts'
import { ABILITIES, abilityChoice, COMPUTER_ROWS, ruleOf, setAbility, type Choice } from './abilities.ts'
import { hashToken, RunnerHub } from './hub.ts'
import { ACCOUNTS_COOKIE, atprotoProtocol, CLIENT_SCOPE, cookie, EXTRA_SCOPES, extraScope, FILES_SPACE_SCOPE, grantedExtras, SELF_AGENT_SCOPE, grantsSelfAgent, grantsTelemetry, LoginError, Logins, oauthKeysFromEnv, oauthOrigin, returnPath, SESSION_COOKIE, type AgentSetup, type OAuthProtocol, type Page, type SpaceGrant } from './oauth.ts'
import { freeName, inviteId, inviteOpen, MAX_TTL_MINUTES, newJoinCode, parseLabels, parseUses, spendInvite, type InviteEntry, type JoinToken, type Labels } from './enroll.ts'
import { agentSettingsPage, SETTINGS_LIMITS, tabOf } from './agent-settings.ts'
import { correctionPrompt, memoryPage } from './memory-page.ts'
import { UNITS, validZone, zonedToIso } from './schedules-page.ts'
import { formProblem, listWhen, machinePage, machinesPage, nextScheduledRun } from './machines-page.ts'
import { homeLog, nextSetupStep, osOf, ownerName, partOfDay, setupSteps, type HomeNeed, type HomeView, type SetupStep } from './home-page.ts'
import { settle, staticSuggestions, writeSuggestions, type Suggestion } from './home-suggest.ts'
import { ACTIVITY_PAGE_SIZE, activityPage, matches, parseFilter } from './activity-page.ts'
import { backlinksOf, collectionPage, navHref, recordPage, recordsIndexPage, refTarget, repoOf, repoPage, uriHref, type Listing, type Members, type RecordRow, type RepoRef, type Where } from './records-page.ts'
import { SpaceRepo, type SpaceRecord } from './atproto/space.ts'
import { DELETE_PUBLIC_PROFILES, deletePublicProfile, moveOwnerProfile, readOwnerProfile, writeOwnerConsent, writeOwnerProfile } from './owner-space.ts'
import { atprotoSigningKey, guardedFetch, resolveRepo, verifiedHandle, xrpcUrl } from './atproto/identity.ts'
import { BSKY_APPVIEW, callAuthenticatedXrpc, parseServiceTarget, resolveService, serviceLabel } from './atproto/service-proxy.ts'
import { channelPost } from './channel-post.ts'
import { PostEmbeds, type PostEmbed } from './bsky-embed.ts'
import { TileReader } from './tiles.ts'
import { BSKY_WAKE_REASONS, BskyListener, bskyMessage, bskyTurn, parentsOf, rootOf, type BskyPost } from './bsky-listen.ts'
import { DAILY_REPLIES, gate, MESSAGE_METHOD, MESSAGE_REPLY_METHOD, ReplyCap, WHO_LABEL } from './messaging.ts'
import { ServiceAuth, ServiceAuthError, didDocument as serviceDidDocument, looksLikeJwt, serviceDid } from './service-auth.ts'
import { decide, DEFAULT_POLICY, isServiceRule, isWriteRule, isXrpcRule, parsePolicy, serviceRule, writeRule, xrpcRule, XRPC_CALL_METHOD } from './policy.ts'
import { SITE_HEADERS, SiteHost, sitesHostname } from './sites.ts'
import { sendPdsBypass } from './pds-bypass.ts'
import { DiscordBots } from './discord/bots.ts'
import { TelegramBots } from './telegram/bots.ts'
import { GuestLimits, Lru } from './inbound/guard.ts'
import { quietMs } from './inbound/debounce.ts'
import { findWaiting } from './inbound/buttons.ts'
import type { StartInput } from './inbound/types.ts'
import { maybeProfileBoot } from './boot-profile.ts'
import { StallProfiler } from './stall-profile.ts'
import { BOOT_GRACE_MS, Health, RunMarker, uncleanExitMessage } from './health.ts'
import { boundedId } from './safe-id.ts'
import { smoke } from './smoke.ts'
import { observeRest } from './discord/gateway.ts'
import { CLIENT_HEADER, parseClient, parseRetried, RETRIED_HEADER } from './client-retry.ts'
import { OpsMessages } from './messages.ts'
import { SystemNote } from './system-note.ts'
import { groupApprovals, type PendingApproval } from './inbox-page.ts'
import { AgentMcp, McpCredentials, McpHost, type McpCallInfo } from './mcp-host.ts'
import { checkMcpUrl, guardedMcpFetch } from './mcp-net.ts'
import { appsHubPage } from './apps-page.ts'
import { clientMatches, CONNECT_APPS, ConnectError, connectApp, connectAppFor, consent, CookieJar, openAuthorize, pdsFetch, PendingConnects, submitHandle } from './mcp-connect.ts'
import { clientMetadataDocument } from './mcp-oauth.ts'
import { defaultMode, isMcpName, MAX_SERVERS as MAX_MCP_SERVERS, MCP_MODES, modeOf, slugFor, toolHash, type McpMode, type McpServerSetting } from './mcp-config.ts'
import type { McpFetch, McpTool as RemoteTool } from './mcp-client.ts'
import { LATEST_NEWS, NEWS_COOKIE, NEWS_PATH, newsPage, newsUnread } from './news-page.ts'
import { recordUsage, runSource, withSource } from './usage.ts'
import { FairUseError, measureRecords, meterRun, meterSandbox, meterStorage, STEP_OPTION, storageDue, storageLocation } from './meter.ts'
import { requestMemo, serverTiming, timeRequest } from './request-timing.ts'
import { STYLE_PATH, styleResponse } from './static-css.ts'
import { applyStripeEvent, applySubscription, createSubscriptionCheckout, customerOf, isActive, PLANS, setSeats, stripeConfig, supportAgentAccounts, type BillingEntry } from './billing.ts'
import { POLL_MS, RemoteSteps, spawnModalStepWorker, workerAuthorized } from './remote-steps.ts'
import { JOB_METHODS, jobRequest, RemoteJobs, setRemoteJobs, spawnModalJobWorker } from './remote-jobs.ts'
import { INCLUDED_HOURS, ModalSandboxes, modalConfigured, SANDBOX_COMPUTER, type SandboxProvider } from './sandboxes.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES } from './images.ts'
import { AUTO_MODEL, autoRefusal, chargeCheck, opsMessage as autoOpsMessage, review as autoApprove, type AutoVerdict } from './auto-approve.ts'
import { decisionJudge, decisionName, decisionUsable, isDecisionModel, judgeByDecision } from './decision-judge.ts'
import { chargeSearch, checkSearchKey, languidSearch, SEARCH_PROVIDERS, FETCH_MAX_CHARS, FetchError, ownSearchKey, ownSearchKeys, pickableById, providerById, providersFor, removeSearchKey, saveSearchKey, SearchError, SearchKeyError, searchProviderFor, searchRefusal, webFetch, webSearch, type SearchResult } from './web-search.ts'
import { servicesSummary } from './services-summary.ts'
import { CHANNELS, comailConfig, deliver, isOn, notice, NotifyLimiter, PendingNotices, removePushDevice, settingsOf, startEmailLink, validEmail, type ChannelDeps } from './notify.ts'
import { checkCredit, confirmLinkEmail, sendAccountEmail, type MailDeps } from './account-email.ts'
import { SEARCH_ACTIONS } from './search-settings.ts'
import { audioType, canTranscribe, chargeTranscription, MAX_AUDIO_BYTES, MAX_HEARD_SECONDS, MAX_SECONDS, transcribe, transcribeRefusal, type Heard, type Transcribed } from './transcribe.ts'
import { aboutYouPage } from './about-you-page.ts'
import { ago, agentAskLabel, callIntention, agentState, isOwnAccountAgent, setHandleExample, accountPage, FIRST_TASK_MAX, firstJobFromText, firstJobPrompt, handleFromName, handleShapeOk, isFirstJob, type FirstJob, wakingEnd, wakingHeaders, wakingStart, welcomePage, type CreditConnecting, isAgentHome, AGENT_COOKIE, agentBase, setAgentHandles, APP_RAIL, APP_AGENT, agentSwitch, appRail, page, callChange, chatPage, modelMenuRest, esc, FONT_FILES, installCommand, type AgentState, landingPage, notFoundPage, signupDonePage, signupGonePage, sentence, signupPage, simplePage, flowPage, appManifest, COLOR_SCHEME_HINT, suggestedAgentBase, type ChatCall, type ChatItem, installCommandWindows, newAgentPage, SETTINGS_NAV, settingsNav, agentHead, type AgentTab, type ModelPickerView, spaceRequestPage } from './web.ts'
import { aboutFlowPage, aboutStateFrom, ABOUT_STEPS, type AboutState, type AboutStep } from './about-page.ts'
import { budgetLeft, budgetRefusal, BudgetError, managedPrice, onLanguidKeys, MAX_INVITE_USES, returnOwnerInvite, takeOwnerInvite, guestDefaultModel, installDefaultModel, houseModels, findOwnerDid, findOwnerInvite, HANDLE_LABEL, inviteRef, meteredModels, flushMeterWrites, MIN_PASSWORD, newOwnerInvite, ownerSummary } from './owners.ts'
import { hostOrTailnet, RateLimiter, type LimitOptions } from './limits.ts'
import { chatAdmissionKey, chatProof, chatProofSecret, validChatProof } from './chat-proof.ts'
import { transferAgent, transferRefusal } from './transfer.ts'
import { createGroups } from './groups-service.ts'
import { GroupIndex, groupsEnabled } from './groups.ts'
import { AgentStore, needsApproval, transcriptKey, type AgentLink, type RunningWork, type Sender, type SessionOptions, type ScriptApproval } from './store.ts'
import {
  ACCESS_TTL_MS,
  answerRpc,
  headerMismatch,
  httpStatusFor,
  INSTRUCTIONS,
  FILES_INSTRUCTIONS,
  FILES_SCOPE,
  scopesOf,
  mcpTaskId,
  mcpTaskRef,
  type McpTasks,
  AuthCodes,
  authorizationServerMetadata,
  authRedirect,
  int,
  MAX_MCP_CLIENTS,
  MCP_SCOPE,
  mcpConsentPage,
  mcpErrorPage,
  mcpSignInPage,
  MCP_JS,
  MCP_JS_PATH,
  McpToolError,
  OAuthError,
  parseAuthRequest,
  protectedResourceMetadata,
  REFRESH_TTL_MS,
  registerClient,
  str,
  type McpTool,
} from './mcp.ts'
import { asksForMethods, GROUP_POSTS, specByName, takesLock, withoutIntention } from './tools.ts'
import { abandonScripts, callMethod, MAX_SCRIPT_OUTPUT } from './codemode.ts'
import { DESKTOP_TOOLS } from './desktop.ts'
import { fireNow, FULL_LIST_MS, listWakeupInputs, nextSweepAt, pendingWakeups, performWakeup, reconcileWakeups, ref, type OpLog, type RecordWatch } from './wakeups.ts'
import { issueAction } from './ops-issues.ts'
import { deliveryOf, hookFor, hookHash, hookIdOf, newHookId, openHookId, sealHookId, WEBHOOK_MAX_BODY, webhookPrompt } from './webhooks.ts'
import { indexAgent, WorkIndex } from './work-index.ts'
import { FileIndex, PassageIndexer } from './file-index.ts'
import { AGENT_OWN, blockChanges, CHANGE_OPTIONS, flattenInherited, isMemoryMachine, suggestedMachine, maintainerMachines, ERROR_TRIAGE_DAILY_RUNS, ERROR_TRIAGE_TRIGGER, type WatchedRecord, JOB_REVIEW_GOAL, machineEdits, MEMORY_MACHINE, mayOf, machinePolicy, migrateLegacy, MAX_STEPS, NEVER_EXPIRES, askingThreads, parked, parkedView, runNote, runsToday, validateMachine, type MachineCardFields } from './machines.ts'
import { forgetUsage, machineUsage, UsageBook, usageBook, USAGE_DAYS, useUsageBook } from './usage.ts'
import { chatKind, RUN_TRIM_AFTER_MS, runKey, Runs, RunTally, trimRunEvents, runRecord, runTotals, withRunTally, type RunOutcome, type RunRecord } from './runs.ts'
import { ThreadState } from './thread-state.ts'
import { McpTaskWatch, type ParkedMcpTask } from './mcp-tasks.ts'
import type { ElicitAction } from './mcp-elicit.ts'
import { tid } from './atproto/tid.ts'
import { CLIENT_ERRORS_PATH, clientErrorEvent } from './client-errors.ts'
import { routeTemplate, Visits } from './visits.ts'
import { failedSignups, firstSessionOf, Funnel, signupOwner, type FunnelEvent, type FunnelStep } from './funnel.ts'
import { computerEvent, errorEvent, OpsLog, opsLogText, OpsSpace, reportEvent } from './ops.ts'
import { Analytics } from './analytics/index.ts'
import { threadsPage } from './threads-page.ts'
import { ANALYTICS_NS, funnelAnalytics, LANGUID_EVENTS, NAV_ITEMS } from './analytics-events.ts'
import { analyticsRoutes } from './routes/analytics.ts'
import { productAnalyticsRoutes } from './routes/product-analytics.ts'
import { analyticsReport, Projects } from './analytics-projects.ts'
import { feedbackInbox, FeedbackTriageJournal, triageFilter } from './feedback-triage.ts'
import { invalid, notWaiting, XrpcHttpError } from './xrpc-error.ts'
import { FILE_ROOT, limitOf, normalizePath, shown } from './files.ts'
import type { Where as FileWhere } from './file-index.ts'

/** A file method's work, with the store's refusals (a missing file, a taken path, a limit) as InvalidRequest. */
async function fileCall<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof XrpcHttpError) throw e
    throw invalid(e instanceof Error ? e.message : String(e))
  }
}
import type { PageCtx, Route } from './routes/ctx.ts'
import type { ApprovalAnswerInput, ApprovalListParams, GetCompletionParams, VoiceTranscribeInput, WebFetchParams, WebSearchParams } from './lexicon-input.ts'
import { adminRoutes } from './routes/admin.ts'
import { adminEmailRoutes } from './routes/admin-email.ts'
import { adminOpsRoutes } from './routes/admin-ops.ts'
import { adminControlRoutes } from './routes/admin-control.ts'
import { usageRoutes } from './routes/usage.ts'
import { agentAppsRoutes } from './routes/agent-apps.ts'
import { getOwnRecord, listApps, listOwnRecords } from './account-apps.ts'
import { newestFirst } from './account-writes.ts'
import { inboxRoutes } from './routes/inbox.ts'
import { trainingRoutes } from './routes/training.ts'
import { BASES, parseReport, Training, trainingAllowed } from './training.ts'
import { MANY_SENDS, sendsOf } from './outbound-sends.ts'
import { grantCoversScope } from './scope-cover.ts'
import { groupMethods, groupNotice, groupRoutes } from './routes/groups.ts'
import { threadsPath, type InviteCard } from './groups-page.ts'
import { feedbackRoutes } from './routes/feedback.ts'
import { notificationsRoutes } from './routes/notifications.ts'
import { notifyRoutes } from './routes/notify.ts'
import { passwordResetRoutes } from './routes/password-reset.ts'
import { billingRoutes } from './routes/billing.ts'
import { discordRoutes } from './routes/discord.ts'
import { telegramRoutes } from './routes/telegram.ts'
import { serveStaticFile } from './routes/static-files.ts'
import { docsRoutes } from './routes/docs.ts'
import { computersRoutes } from './routes/computers.ts'
import { installRoutes } from './routes/install.ts'
import { shortcutRoutes } from './routes/shortcuts.ts'
import { apiKeysRoutes } from './routes/api-keys.ts'
import { blueskyRoutes } from './routes/bluesky.ts'
import { edgeCached, signedOut } from './edge-cache.ts'
import { isSpaceUri, parseSpaceUri } from './space-uri.ts'
import { accessWords, addMember, COLIBRI_MOD_SCOPE, lacksManage, parseRequestPath, requestKey, requestPath, spaceHostOf, spaceWords, type AccessDecision, type AccessRequest, type SpaceAccessArgs, type SpaceAccessOutcome } from './space-access.ts'
import { appViewCall, changeColibriSettings, COLIBRI, colibriEnabled, colibriAppView, colibriHooks, colibriLevel, readLevel, spaceSettings, spaceSwitch, type AppViewCall, type ColibriAgent } from './colibri.ts'
import { colibriWake, ColibriListener, isThreadRef, socketUrl, SYNC, type ColibriEntry } from './colibri-listen.ts'
import { namesOf } from './colibri-route.ts'
import { Inbound } from './inbound/index.ts'
import { colibriSettingsPage, colibriSpacePage, colibriSpacePath, type ColibriPageView } from './colibri-page.ts'
import type { PendingSignIn } from './inbox-page.ts'
import { COLIBRI_APPVIEW_SCOPE, scopesOfExtra, stampClientScopes } from './scopes.ts'
import { AgentTelemetry, clientReport, errorReport, feedbackRecord, languidVersion, replyRecord, scrub, setTelemetryRecipient, TELEMETRY_RECIPIENT, TelemetryError, type ErrorReport, type FeedbackItem, type Source } from './telemetry.ts'
import { isAdmin } from './admins.ts'
import type { StepContext } from './trace.ts'
import type { AgentActivity } from './signups.ts'
import { describeRequest, describeScope, needsSignIn, permissionLabels, onlySpaces, REQUEST_SCOPES, requestsOf, requestText, type ScopeChange } from './scope-change.ts'
import { checkScopeChange, lexiconDoc, lexiconPublished } from './scope-check.ts'
import { ACCOUNT_WRITE_TOOLS, learnLexicon, postsToRead, recordCard, recordWrite } from './record-card.ts'
import { appStep, approvalWords, routineWhen, type AppItem, type AppStep } from './app-view.ts'
import type { CardNode } from './machine-card.ts'
import { outsideApproval, outsideThread } from './thread-origin.ts'
import { sweepTempFiles, writeFileAtomicQuiet } from './durable.ts'
import { type ToolLoop, toolLoopNote } from './tool-failures.ts'

/** pi's thinking levels, weakest first: what a reasoning level may be. */
const REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** Where OpenRouter's sign-in sends the owner back, with a code. */
const OPENROUTER_CALLBACK = '/settings/models/openrouter'
/** Where the welcome page's Credit step goes back to once credit or a model is in place (creditReturn). */
const CREDIT_RETURN_COOKIE = 'languid_return'
const OPENROUTER_STATE_COOKIE = 'languid_openrouter_state'

/** One suggestion for the sign-in field. */
type TypeaheadActor = { did: string; handle: string; displayName?: string; avatar?: string }

export { XrpcHttpError }

/** A thread title as it is stored: one line, trimmed, at most 200 characters. */
function threadTitle(title: unknown): string {
  const clean = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
  if (!clean) throw invalid('a title is required')
  if (clean.length > 200) throw invalid('at most 200 characters')
  return clean
}

/** Body size limits: unauthenticated registration, runners and owner calls (both may carry images: pi's read attaches them). */
const MAX_BODY = { register: 16 * 1024, runner: 16 * 1024 * 1024, owner: 16 * 1024 * 1024, chat: Math.ceil((MAX_IMAGES * MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024 }

/** A short single line from a computer's own description of itself: no control characters, at most `max` chars. */
const oneLine = (s: string, max: number) => s.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max)

/** Read a request body, refusing anything over `max` bytes before buffering it. */
async function readText(req: http.IncomingMessage, max: number): Promise<string> {
  const tooLarge = () => new XrpcHttpError(413, 'PayloadTooLarge', `request body is over ${max} bytes`)
  if (Number(req.headers['content-length'] ?? 0) > max) throw tooLarge()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** A 429 with Retry-After, as XRPC errors are shaped. */
function tooMany(res: http.ServerResponse, retry: number, message = `too many requests; try again in ${retry}s`) {
  if (res.headersSent || res.destroyed) return
  res.writeHead(429, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'retry-after': String(retry) })
  res.end(JSON.stringify({ error: 'RateLimitExceeded', message }))
}

/** A 303 See Other to `location`, never cached. */
function seeOther(res: http.ServerResponse, location: string) {
  res.writeHead(303, { location, 'cache-control': 'no-store' })
  return res.end()
}

/** A JSON answer, never cached. `extra` adds headers after the usual two. */
function sendJson(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra })
  return res.end(JSON.stringify(body))
}

const withRetry = (p: Page, retry: number): Page => ({ ...p, headers: { ...p.headers, 'retry-after': String(retry) } })

async function readJson(req: http.IncomingMessage, max: number): Promise<any> {
  const body = await readText(req, max)
  try {
    return body ? JSON.parse(body) : {}
  } catch {
    throw invalid('body must be JSON')
  }
}

/** Who is calling: an owner DID, from a login session or the installation's token. */
interface Caller {
  did: string
  /** app: an app calling through the owner's PDS with a service token (service-auth.ts); it can call only APP_METHODS. */
  via: 'session' | 'token' | 'app'
  handle?: string
  /** For sessions: the state key, so the session can be ended. */
  session?: string
  /** A named key from Settings → API keys: it can't make credentials that outlive it, or act as an admin. */
  apiKey?: true
  /** An MCP app's token: the scopes it was granted (mcp.ts MCP_SCOPES), space-separated. */
  scope?: string
}

const browserSessionRequired = (what: string) =>
  new XrpcHttpError(403, 'BrowserSessionRequired', `an API key can't ${what}; sign in on the web, or use languid login, to do this`)

type Handler = (input: any, caller: Caller) => Promise<unknown>

const SESSION_TTL_MS = 30 * 24 * 60 * 60_000
/** How long a one-time sign-in link works (`languid admin sign-in-link`). */
const SIGN_IN_LINK_TTL_MS = 10 * 60_000

/**
 * A self-hosted install's address on its own network (LANGUID_LAN_URL, like http://192.168.1.5:2590):
 * its pages are also served there, and one-time sign-in links (`languid admin sign-in-link`) open
 * there without an atproto sign-in. Undefined unless LANGUID_SELFHOST=1, and never on Fly.
 */
export function lanOrigin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.LANGUID_SELFHOST !== '1' || env.FLY_APP_NAME) return undefined
  const raw = env.LANGUID_LAN_URL?.trim()
  if (!raw) return undefined
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined
  } catch {
    return undefined
  }
}
/** How often an owner's lastSeenAt is written, at most. */
const LAST_SEEN_EVERY_MS = 5 * 60_000
/** Browser error reports kept per session per minute, at most. */
const CLIENT_ERRORS_PER_MINUTE = 10
/** A run failing this soon after an owner's first message counts as their first chat failing. */
const FIRST_CHAT_WINDOW_MS = 30 * 60_000
/** How many other accounts a browser keeps signed in beside the one in use. */
const MAX_OTHER_ACCOUNTS = 5
/** Agents a signed-in owner may have. Each one is an account on the PDS and a DID on the PLC directory, which is permanent. */
const MAX_AGENTS_PER_OWNER = Number(process.env.LANGUID_MAX_AGENTS_PER_OWNER ?? 5)
/** Anyone with an atproto account on a PDS with Spaces may sign in and become an owner, with starting credit. Off: invite-only. */
const OPEN_SIGNIN = process.env.LANGUID_OPEN_SIGNIN === '1'
/**
 * What an owner who comes in without an invite may spend to start, in US dollars: none (Cameron, 2026-12-07: open it up
 * "but not give anyone credit"), so they buy credit or connect a model before their first agent (needsCreditOrModel).
 * LANGUID_OPEN_SIGNIN_CREDIT_USD overrides.
 */
export const OPEN_SIGNIN_CREDIT_USD = (() => {
  const n = Number(process.env.LANGUID_OPEN_SIGNIN_CREDIT_USD ?? 0)
  return Number.isFinite(n) && n >= 0 ? n : 0
})()

export interface ServeOptions {
  host: string
  port: number
  /** Calls to Colibri's AppView as an account (colibri.ts appViewCall); tests pass their own. */
  colibriCall?: (who: ColibriAgent, nsid: string, o: Parameters<AppViewCall>[1]) => Promise<unknown>
  /** The installation's own token: it acts as the installation owner (state.owner). */
  token: string
  /** The address clients use. Sign-in needs it to be HTTPS on port 443, or loopback. */
  url?: string
  /** The sign-in protocol; defaults to atproto OAuth when `url` allows it. Tests pass a fake. */
  oauth?: OAuthProtocol
  log?: (s: string) => void
  /** State source; reloaded on each store load so new agents/runners are picked up. */
  state?: () => State
  /** Models for service-side runs. Defaults to pi's ModelRuntime (auth.json + env keys). */
  models?: () => Promise<Models>
  /** Sail Research for balanced and flex inference (sail.ts); tests pass one with a fake fetch. */
  sail?: Sail
  /** Owner-scoped subscription storage/login; injectable for offline tests. */
  chatgpt?: ChatGPTConnections
  claude?: ClaudeConnections
  gemini?: GeminiConnections
  vertex?: VertexConnections
  openrouter?: OpenRouterConnections
  /** Owners' own Anthropic-compatible servers (custom-endpoints.ts). */
  customEndpoints?: CustomEndpoints
  /**
   * Rate limits (src/limits.ts); false turns them off. The client-address header defaults to
   * LANGUID_CLIENT_IP_HEADER, and LANGUID_RATE_LIMITS=off turns them off.
   */
  limits?: LimitOptions | false
  /** Wakeup polling interval; false disables the automatic worker (manual tick still works). */
  wakeups?: { intervalMs?: number } | false
  /** false: no credit-running-low emails (src/account-email.ts). On only when comail is set up. */
  creditEmails?: false
  /** false: record no error reports (src/telemetry.ts). */
  telemetry?: false
  /** Write the service's ops events to the ops space (src/ops.ts). `languid serve` turns it on; tests leave it off. */
  ops?: boolean
  /** Connect the Discord bots owners added on /discord (on by default; tests turn it off). */
  discord?: boolean
  /** Point Telegram's webhooks at this service (on by default; tests turn it off). */
  telegram?: boolean
  /** Agents in Colibri Spaces listen for mentions (src/colibri-listen.ts). Default: on, except with a given state (tests). */
  colibriListen?: boolean
  /** Cloud sandboxes (sandboxes.ts). Defaults to Modal when MODAL_TOKEN_ID and MODAL_TOKEN_SECRET are set; tests pass a fake. */
  sandboxes?: SandboxProvider
  /** Model steps on remote workers (remote-steps.ts). Defaults to Modal when LANGUID_REMOTE_STEPS=modal and LANGUID_STEP_SECRET are set. */
  remoteSteps?: RemoteSteps
  /** Eval trials and episode replays on job workers (remote-jobs.ts). Defaults to Modal along with remote steps. */
  remoteJobs?: RemoteJobs
  /** The secret remote step workers present. Defaults to LANGUID_STEP_SECRET. */
  stepSecret?: string
  /** How long a run waits for the owner's answer. Unset (the default): until they answer, as every run does. Tests set it. */
  approvalTimeoutMs?: number
  /** Sail deferred-completion reconciliation interval in ms; false disables automatic polling. */
  sailReconcileMs?: number | false
  /** How often to look for approvals the owner wrote outside Languid, in ms (pollApprovals); false: never (tests). */
  approvalPollMs?: number | false
  /** How long a thread goes unused before only stubs of its records stay in memory (default STUB_IDLE_MS; tests). */
  stubIdleMs?: number
  /** Speech to text (default transcribe.ts: Scribe v2 on OpenRouter); tests pass a fake. */
  transcribe?: (audio: Buffer, mimeType: string) => Promise<Transcribed>
  /** Web search and fetch (default web-search.ts); tests pass fakes. */
  webSearch?: typeof webSearch
  /** Checks owners' own search keys with the provider (tests stub it). */
  searchKeyFetch?: typeof fetch
  webFetch?: typeof webFetch
  /** fetch for notification channels (comail, push services); tests pass a fake. */
  notifyFetch?: typeof fetch
  /** fetch for remote MCP servers and their OAuth servers (default: SSRF-guarded, src/mcp-net.ts); tests pass their own. */
  mcpFetch?: McpFetch
  /** Origins MCP calls may reach without the SSRF checks (tests only). */
  mcpTrusted?: string[]
}

export type RunEvent =
  | { seq: number; type: 'text'; text: string }
  /** The reply just shown is a record now, so the page can offer 👍/👎 on it. */
  | { seq: number; type: 'saved'; message: string }
  // `machine`: the same as `computer`, for clients from before the rename (see LEGACY_METHODS).
  | { seq: number; type: 'tool_call'; id: string; tool: string; arguments: string; computer?: string; machine?: string }
  | { seq: number; type: 'tool_result'; id: string; tool: string; output: string; isError: boolean }
  /**
   * A run that asks (web chat, Discord) is waiting for the owner to approve or deny this call.
   * `always` is the rule an "Always allow" would save, when one fits: a bash command by its leading
   * words, or (without `command`) the whole tool on that computer.
   */
  /** `request`: the ai.languid.approval.request record behind it, to answer with ai.languid.approval.answer. */
  | { seq: number; type: 'approval'; id: string; tool: string; arguments: string; computer?: string; machine?: string; always?: AlwaysRule; request?: string; mcp?: McpCallInfo }
  | { seq: number; type: 'decision'; id: string; approved: boolean; reason?: string }
  /** A message the owner queued during the run (see Queued) is in the thread now: the next model request sees it. */
  | { seq: number; type: 'queued_sent'; id: string; text: string; images: number; message: string }

/**
 * A message the owner sent while the thread's run was going, held until the run's next model
 * request: until then the owner can edit or remove it. Lives in memory with the run; on a restart
 * it's written into the thread (interruptRuns), where the recovered run finds it.
 */
interface Queued {
  id: string
  text: string
  images: { data: string; mimeType: string }[]
  from: Sender
}

interface Run {
  id: string
  agent: string
  owner: string
  thread: string
  status: 'running' | 'done' | 'error'
  error?: string
  events: RunEvent[]
  /** The assistant text streamed so far in the current turn, until the turn ends and it becomes a text event. */
  partial?: string
  /** The owner stopped it. */
  stopped?: boolean
  /** It went on from a reply a restart cut off. */
  resumed?: boolean
  startedAt: string
  finishedAt?: string
  /** The client the run came from (`web`, `discord`, `api`…): tasks and MCP watches it starts carry it on. */
  via?: string
  /** Queued messages the run ended without taking (stopped, failed): the chat puts them back in the composer. */
  unsent?: { id: string; text: string }[]
  /** Its long event fields were shortened (trimRunEvents), RUN_TRIM_AFTER_MS after it finished. */
  trimmed?: boolean
  /** What it has cost so far (USD): chat apps cap guests' spend with it (src/inbound/guard.ts). */
  usd?: () => number
}

/**
 * What a run does with computer tool calls that change things (bash, edit, write): deny them, allow
 * them, ask the owner and wait (the web chat, where someone is watching), or let a classifier model
 * approve the reversible ones the owner asked for and ask about the rest (src/auto-approve.ts).
 */
export type ApprovalMode = 'deny' | 'allow' | 'ask' | 'auto'
const APPROVAL_MODES: readonly string[] = ['deny', 'allow', 'ask', 'auto']
/** How long a fresh boot waits before resuming cut-off runs, so computers can reconnect first. */

/** A rule "Always allow" saves: a bash command by its leading words, a computer tool, or an XRPC method. */
export interface AlwaysRule {
  command?: string
  /** An ATProto service: what Always allow saved for XRPC calls before 2026-12-03. Open requests may still offer it. */
  service?: string
  /** An XRPC call: Always for that method NSID, on any service. */
  xrpc?: string
  /** A web fetch: Always for that site (the agent's fetchDomains, src/fetch-domains.ts). */
  domain?: string
  /** An MCP tool: Always for that one tool. */
  mcp?: boolean
}

/** The rule an "Always allow" on this call would save, if any: bash gets a narrow command rule, xrpc.call gets its method NSID. */
export function alwaysRuleFor(tool: string, argumentsJson: string, computer?: string): AlwaysRule | undefined {
  // An MCP tool: Always for that tool (not for mcp_tools, which calls many).
  if (isMcpName(tool)) return tool === 'mcp_tools' || tool === 'mcp_skill' ? undefined : { mcp: true }
  if (tool === XRPC_CALL_METHOD) {
    try {
      const nsid = JSON.parse(argumentsJson)?.nsid
      return typeof nsid === 'string' && nsid ? { xrpc: xrpcRule(nsid, 'allow').xrpc! } : undefined
    } catch {
      return undefined
    }
  }
  if (tool === WEB_FETCH_METHOD) {
    try {
      const domain = normalizeDomain(hostOf(String(JSON.parse(argumentsJson)?.url ?? '')))
      return domain ? { domain } : undefined
    } catch {
      return undefined
    }
  }
  if (!computer) return undefined
  if (tool !== 'bash') return {}
  const command = suggestCommand(bashCommand(argumentsJson) ?? '')
  return command ? { command } : undefined
}

/** How long a run waits for the owner to answer an approval before denying the call. */
/** Why a run that denies changes refused one: no one was asked. */
const NO_ONE_ASKED = 'no one was asked: this run was started with changes denied (approval "deny"); start it with approval "ask" or "allow"'
/** What a call the owner never answered gets as its result. */
const NO_ANSWER = 'the owner was asked, and there was no answer in time'
/** "Not now" on a routine suggestion card: the decision's reason, and what the agent hears. */
const NOT_NOW = 'not now'
const NOT_NOW_ANSWER = "your owner said not now. Don't suggest a routine again in this thread"
/** Why a script's question was withdrawn: the script stopped (its time limit, or the run was stopped) before the owner answered. */
const SCRIPT_STOPPED = 'the script stopped before your owner answered'
/** A script's method call that asked the owner, parked across a restart: its own id (`<callId>.<n>`), method and arguments as they saw them. */
type ScriptAsk = { id: string; method: string; arguments: string }
const clipResult = (text: string) => (text.length > MAX_SCRIPT_OUTPUT ? `${text.slice(0, MAX_SCRIPT_OUTPUT)}…` : text)

type NewRunEvent = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'seq'> : never) : never

const MAX_RUNS_KEPT = 200
/** A thread nobody has used for this long keeps only stubs of its records in memory (src/store.ts stubIdle). */
const STUB_IDLE_MS = 30 * 60_000
/** How long a run that ends before its new thread's name is written waits for it (src/auto-title.ts). */
const TITLE_WAIT_MS = 5_000

/** ai.languid.computer.* methods by their names before "machine" became "computer" (Nov 15). */
export const LEGACY_METHODS = {
  list: 'ai.languid.machine.list',
  invite: 'ai.languid.machine.invite',
  attach: 'ai.languid.machine.attach',
  remove: 'ai.languid.machine.remove',
  register: 'ai.languid.machine.register',
} as const

/** Collections the owner writes into their own repo of an agent's space (ai.languid.space.putRecord): their word, not the agent's. */
export const OWNER_COLLECTIONS: readonly string[] = [NSID.toolApproval]

/** Methods that make a credential that can outlive the key that asks: a named API key can't call them. */
export const BROWSER_ONLY_METHODS = new Set<string>(['ai.languid.computer.invite', LEGACY_METHODS.invite, APP_PASSWORD_NSIDS.create])

/**
 * The address clients on the service's own computer should use. A public URL goes through a proxy,
 * which the installation token isn't accepted from, so they get a direct one instead: loopback when
 * the service listens on every interface, else the address it listens on.
 */
export function localClientUrl(url: string, host: string, port: number, tailnetName?: string) {
  const o = oauthOrigin(url)
  if (!('origin' in o) || o.loopback) return url
  if (host === '0.0.0.0' || host === '::') return `http://127.0.0.1:${port}`
  if (tailnetName) return `http://${tailnetName}:${port}`
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}`
}

export function createService(opts: ServeOptions) {
  /** A fresh, private copy of the state, for read-modify-write paths only: reads go through `reads` below (src/state-access.ts). */
  const readState = opts.state ?? loadState
  /** The state for reading only, parsed once per change on disk (src/state.ts): for hot paths that never write. */
  const peekState = opts.state ?? peekStateOnDisk
  /** Typed read-only accessors over peekState (src/state-access.ts): for every read that doesn't write back. */
  const reads = stateReader(peekState)
  // The service's own calls to its PDS skip that PDS's per-IP limits (src/pds-bypass.ts).
  sendPdsBypass(reads.view().pds ?? process.env.LANGUID_PDS)
  /** An agent's Permissions mode: the owner's choice, else Auto while they have credit and Ask first without (approvals.ts). */
  const permissionsOf = (h: { config: { approval?: string }; entry: { owner: string } }) => approvalOf(h.config.approval, !autoRefusal(reads.view(), h.entry.owner))
  const recoverySecret = chatProofSecret(opts.token)
  const log = opts.log ?? (() => {})
  /** Agents whose bot self-label was checked this process. */
  const botLabelled = new Set<string>()
  /** Agents in Atmosphere groups (src/groups-service.ts): off unless LANGUID_GROUPS=1 on a Spaces beta PDS (groupsEnabled). */
  const groups = createGroups({
    index: new GroupIndex(),
    secret: recoverySecret,
    localPds: () => reads.view().pds,
    origin: () => process.env.LANGUID_GROUPS_NOTIFY_URL || opts.url,
    log: (line) => log(line),
    agentByDid: (did) => {
      const a = Object.values(reads.view().agents).find((x) => x.agent.did === did)
      return a ? { name: a.name, owner: a.owner ?? reads.installOwner() ?? '', did: a.agent.did, handle: a.agent.handle } : undefined
    },
    store: (agent) => store(agent, null),
    session: async (agent) => (await store(agent, null)).session,
    withLock: (agent, fn) => withLock(agent, fn),
    startRun: (owner, input, approval) => startRun({ did: owner, via: 'token' }, { ...input, via: 'group' }, approval),
    startTask: (agent, from, args) => startTask(agent, from, args),
    ownerOf: (agent) => reads.agent(agent)?.owner ?? reads.installOwner() ?? '',
  })
  /** The ops space (src/ops.ts): the service's own log and the sign-up funnel, on the ops account. */
  const opsSpace = new OpsSpace({
    account: () => opsAuthority(readState),
    readers: () => {
      const owner = reads.owner()?.did
      return owner ? [owner] : []
    },
    legacy: async () => (reads.owner() ? installationAuthority(reads.view()) : undefined),
    log,
  })
  const ops = new OpsLog(() => opsSpace.open(), log)
  // Evals are just evals (src/eval-guard.ts): a write or send an eval run tried, refused, is a breach of the layers above.
  setBreachHandler((b) => {
    log(`EVAL BREACH refused: ${b.what} (${b.run.kind}${b.run.agent ? ` for ${b.run.agent}` : ''})`)
    ops.event({ level: 'error', kind: 'eval-breach', message: `an eval run (${b.run.kind}) tried ${b.what}; refused, nothing sent`, ...(b.run.agent ? { subject: b.run.agent } : {}) })
  })
  // An agent on its owner's account whose sign-in doesn't reach memory files (store.ts): keep the files scope for the next
  // sign-in, so the owner's Inbox shows one "sign in to allow" card until a sign-in grants it. Once per agent per start.
  const filesAsked = new Set<string>()
  AgentStore.onFilesRefused = (entry) => {
    if (!entry.self || filesAsked.has(entry.agent.did)) return
    filesAsked.add(entry.agent.did)
    try {
      keepScopes(entry.agent.did, [FILES_SPACE_SCOPE])
      log(`${entry.name}: its sign-in doesn't reach memory files; kept ${FILES_SPACE_SCOPE} for its owner's next sign-in`)
    } catch (e) {
      log(`${entry.name}: files scope not kept: ${e instanceof Error ? e.message : e}`)
    }
  }
  // Replies go only to posts that exist (src/reply-guard.ts): refusals, and checks a lookup failure skipped, go to ops.
  configureReplyGuard({
    pds: reads.view().pds ?? process.env.LANGUID_PDS,
    report: (r) => {
      log(`reply guard: ${r.message}`)
      ops.event({ level: 'warn', kind: 'sends', message: r.message })
    },
  })
  /** Product analytics (src/analytics/): events checked against the registry, kept in the ops space. */
  const analytics = new Analytics({
    namespace: ANALYTICS_NS,
    store: () => opsSpace.open(),
    types: LANGUID_EVENTS,
    secret: process.env.LANGUID_SECRET_KEY || opts.token,
    consent: (did) => reads.preferences(did)?.telemetry === true,
    writer: process.env.FLY_MACHINE_ID ?? 'service',
    log,
  })
  /** Product analytics for owners' own apps (src/analytics-projects.ts): each project a private space of its owner's, written by the ops account. */
  const projects = new Projects({
    ops: () => opsSpace.open(),
    writer: () => opsAuthority(readState),
    ownerActor: (did) => ownerActor(did),
    secret: process.env.LANGUID_SECRET_KEY || opts.token,
    log,
  })
  // Usage history lives in usage.sqlite, not state.json, which every model call rewrites (src/usage.ts).
  // What state.json still holds moves over once; if the file won't open, usage stays in state as before.
  // Another service in this process (tests) may have it open already: share it, and leave it to that one.
  let book: UsageBook | undefined
  let ownBook = false
  const usageFile = path.join(home(), 'usage.sqlite')
  try {
    const shared = usageBook()?.file === usageFile ? usageBook() : undefined
    ownBook = !shared
    const b = shared ?? new UsageBook(usageFile)
    book = b
    // The file itself: what moves is what's on disk.
    const s = loadState()
    const moved = s.usage ? b.importMissing(s.usage) : 0
    useUsageBook(b)
    keepUsageOutOfState(true)
    if (s.usage) {
      delete s.usage
      saveState(s)
      log(`usage: moved ${moved} owner(s) from state.json to usage.sqlite`)
    }
  } catch (e) {
    if (ownBook) book?.close()
    book = undefined
    ownBook = false
    ops.event(errorEvent('error', 'bug', e, { message: 'usage.sqlite would not open; usage stays in state.json' }))
  }
  // Which threads have work left, and how far each space's op log was read: pointers only (docs/work.md#index).
  const workIndex = new WorkIndex(path.join(home(), 'work-index.sqlite'))
  // Memory search (src/file-index.ts): one index for every agent, passages read in the background.
  AgentStore.memoryIndex = new FileIndex(path.join(home(), 'file-index.sqlite'))
  AgentStore.passageIndexer = new PassageIndexer(AgentStore.memoryIndex, { log: (line) => log(line) })
  const opLogFor = (name: string): OpLog => ({
    index: workIndex,
    onFallback: (reason, { ops: n }) => ops.event({ level: 'info', kind: 'work-index', message: `op log check fell back to a full listing (${reason}, ${n} ops)`, subject: name }),
  })
  /**
   * Whether the sweep must load an agent that isn't in memory: the index says so (sweepDue), or its
   * space changed since the index last read it, checked on the op log at most every FULL_LIST_MS (a
   * write the index missed: a crash between a write and its indexing, or a writer other than this service).
   * The first sweep after a start checks every one, whatever the index's last check.
   */
  const opLogCheckedHere = new Set<string>()
  async function unloadedSweepDue(name: string): Promise<boolean> {
    const entry = reads.agent(name)
    if (!entry) return false
    const space = entry.space
    const member = entry.agent.did
    if (workIndex.sweepDue(space)) return true
    const checked = workIndex.checkedAt(space, member)
    if (opLogCheckedHere.has(space) && checked !== undefined && Date.now() - checked < FULL_LIST_MS) return false
    opLogCheckedHere.add(space)
    const rev = workIndex.rev(space, member)
    if (!rev) return true
    try {
      const { ops: changed } = await new SpaceRepo(await agentSession(reads.view(), entry), space).opsSince(rev, { excludeValues: true, max: 1 })
      if (changed.length) return true
      workIndex.touch(space, member)
      return false
    } catch {
      return true
    }
  }
  /** Messages from Languid in owners' Inboxes (src/messages.ts), kept in the ops space. */
  const opsMessages = new OpsMessages(() => opsSpace.open(), log)
  /** The languid-system block's text (src/system-note.ts): edited on /admin/system, kept in the ops space, the code's text until then. */
  const systemNote = new SystemNote(() => opsSpace.open(), () => languidSystemMemory({ origin: serviceOrigin() }), log)
  const systemBlock = () => ({ origin: serviceOrigin(), description: SYSTEM_DESCRIPTION, value: systemNote.current() })
  /** Give every loaded agent the text now in force, one at a time; agents not loaded get it when they load. */
  const pushSystemNote = async () => {
    let n = 0
    for (const [name, st] of [...loadedStores]) {
      try {
        st.system = systemBlock()
        await st.syncSystemBlock()
        n++
      } catch (e) {
        log(`system note: couldn't update ${name}: ${e instanceof Error ? e.message : e}`)
      }
    }
    return n
  }
  // Stall signals (src/health.ts): ops events only, on /admin/control and /admin/logs?kind=stall. They
  // used to send the installation owner an Inbox note at most hourly, which filled Cameron's
  // Notifications (2026-11-27: "A _lot_ of these"); service health belongs to ops, not a person's Inbox.
  // A file saying the service is running (src/health.ts RunMarker): found at boot, the last process died
  // without stopping (exit 134 is V8 out of heap), which nothing in that process could log.
  const runMarker = opts.ops && !opts.state ? new RunMarker(path.join(home(), 'running.json')) : undefined
  const health = new Health({ event: (ev) => ops.event(ev), onMinute: (m) => runMarker?.beat(m) })
  // Archive the stall notes sent before that, once they're loaded (a no-op when there are none).
  const STALL_TITLE = 'The service stalled'
  setTimeout(() => {
    const to = reads.installOwner()
    if (!to || !reads.ops()) return
    opsMessages
      .dismissAll(to, undefined, (m) => m.title === STALL_TITLE && m.to === to)
      .then((n) => n && log(`archived ${n} old stall notes`))
      .catch((e) => log(`old stall notes not archived: ${e?.message ?? e}`))
  }, 30_000).unref?.()
  // A run stopped by a repeating tool failure: a note in the installation owner's Inbox, at most hourly. It carries
  // the error and arguments only when the agent is the installation owner's own; anyone else's are scrubbed.
  let toolLoopAlertAt = 0
  const toolLoopAlert = (entry: AgentEntry, e: ToolLoop) => {
    const to = reads.installOwner()
    if (!to || !reads.ops() || Date.now() - toolLoopAlertAt < 60 * 60_000) return
    toolLoopAlertAt = Date.now()
    const state = reads.view()
    const ownerDid = entry.owner ?? to
    const owner = state.owners?.[ownerDid]?.handle ?? (ownerDid === state.owner?.did ? state.owner.handle : ownerDid)
    const note = toolLoopNote({ ...e, agent: entry.name, owner, own: ownerDid === to, model: `${e.provider ?? '?'}/${e.model ?? '?'}`, origin: serviceOrigin(), agentPath: agentBase(entry.name) })
    void opsMessages.send({ ...note, to }).catch((err) => log(`tool loop alert not sent: ${err?.message ?? err}`))
  }
  const feedbackTriage = new FeedbackTriageJournal(() => opsSpace.open())
  // An approval waits for the owner in the Inbox until they answer, however long that takes (Cameron,
  // 2026-11-26: "if a conversation hits an approval, it should just wait in the inbox"). A restart
  // doesn't end the wait: the request stays open, and answering it resumes the thread from records.
  const approvalTimeout = opts.approvalTimeoutMs
  const approvalExpiry = () => (approvalTimeout ? Date.now() + approvalTimeout : Date.parse(NEVER_EXPIRES))
  /** A timer for a request's expiry, or none when it waits until answered (setTimeout can't hold years). */
  const expiryTimer = (at: number, fire: () => void) => {
    const ms = at - Date.now()
    if (ms > 2 ** 31 - 1) return undefined
    const t = setTimeout(fire, Math.max(0, ms))
    t.unref?.()
    return t
  }
  const getModels = opts.models ?? createModels
  // Remote steps (remote-steps.ts): Machine and schedule steps' model calls on Modal workers, with the
  // in-process call as the fallback. LANGUID_REMOTE_STEPS unset (the default): everything runs here.
  const stepSecret = opts.stepSecret ?? process.env.LANGUID_STEP_SECRET
  const remoteSteps: RemoteSteps | undefined =
    opts.remoteSteps ?? (process.env.LANGUID_REMOTE_STEPS === 'modal' && stepSecret && modalConfigured() ? new RemoteSteps({ spawn: spawnModalStepWorker(), log }) : undefined)
  if (remoteSteps) log('remote steps: on (Modal)')
  // Remote jobs (remote-jobs.ts): eval trials and episode replays on Modal job workers, on in-memory copies of the
  // agent. On with remote steps; LANGUID_REMOTE_JOBS=off keeps them here. They run here when no worker takes them.
  const remoteJobsQueue: RemoteJobs | undefined =
    opts.remoteJobs ?? (remoteSteps && stepSecret && process.env.LANGUID_REMOTE_JOBS !== 'off' && modalConfigured() ? new RemoteJobs({ spawn: spawnModalJobWorker(), secret: stepSecret, log, ...(process.env.FLY_IMAGE_REF ? { version: languidVersion() } : {}) }) : undefined)
  if (remoteJobsQueue) {
    setRemoteJobs(remoteJobsQueue)
    log('remote jobs: on (Modal)')
  }
  const remote = <T extends Models>(m: T): T => (remoteSteps ? remoteSteps.wrap(m) : m)
  const chatgpt = opts.chatgpt ?? new ChatGPTConnections()
  const claude = opts.claude ?? new ClaudeConnections()
  const openrouter = opts.openrouter ?? new OpenRouterConnections()
  const gemini = opts.gemini ?? new GeminiConnections()
  const vertex = opts.vertex ?? new VertexConnections()
  /** Owners' own API keys, by provider (model-keys.ts), and their SuperGrok / X plan once signed in. */
  const keyConnections = [claude, openrouter, gemini, vertex]
  /** The pasted-key connections by their id on Model connections, `languid connect` and the API. */
  const keyById = { claude, openrouter, gemini, vertex } as const
  type KeyId = keyof typeof keyById
  const isKeyId = (id: string): id is KeyId => Object.hasOwn(keyById, id)
  /** Owners' own Anthropic-compatible servers: each is a provider of its own, `custom-<id>`. */
  const customEndpoints = opts.customEndpoints ?? new CustomEndpoints({ selfOrigins: () => [serviceOrigin(), ...(opts.url ? [opts.url] : []), DEFAULT_SERVICE] })
  const ownKeys = (did: string) => [...keyConnections.filter((k) => k.has(did)).map((k) => k.provider), ...(chatgpt.has(did, XAI) ? [XAI] : []), ...customEndpoints.providers(did)]
  /** Calls the owner pays for themselves (their ChatGPT plan, their own API keys): no Languid budget. */
  const ownerFunded = (did: string, model: { provider: string }) => model.provider === CODEX || ownKeys(did).includes(model.provider)
  /**
   * An owner from open sign-in with no credit left and no model connection of their own (ChatGPT or Grok plan, an API
   * key, their own server): nothing their agents run on would be paid for, so the welcome page asks for one first.
   */
  const needsCreditOrModel = async (did: string, state: StateView = reads.view()) => {
    if (!state.owners?.[did]?.open || (budgetLeft(state, did) ?? Infinity) > 0) return false
    // A plan sign-in is known only once their runtime has loaded.
    await chatgpt.runtime(did)
    return !chatgpt.has(did, CODEX) && !ownKeys(did).length
  }
  /** Which of the owner's connections pays for a call to this model, for the pickers. */
  const connectionOf = (did: string, model: { provider: string }): Connection =>
    model.provider === CODEX ? 'chatgpt' : model.provider === XAI && chatgpt.has(did, XAI) ? 'grok' : isCustomProvider(model.provider) && ownKeys(did).includes(model.provider) ? (isTuned((model as { id?: string }).id ?? '') ? 'tuned' : 'custom') : ownKeys(did).includes(model.provider) ? (`${model.provider}-key` as Connection) : 'languid'
  /** Remembers a model the owner picked, newest first, for the pickers' Recent list. */
  const noteRecentModel = (did: string, value: string) => {
    const state = readState()
    const prefs = ((state.preferences ??= {})[did] ??= {})
    prefs.recentModels = pushRecent(canonicalModelIds(prefs.recentModels), canonicalModelId(value))
    saveState(state)
  }
  // One owner's calls to one provider refused on sign-in several times in a row: one ops error, so
  // Error triage on the ops agent hears about it (auth-streaks.ts). No content, just the owner and provider.
  const authStreaks = new AuthStreaks((owner, provider, count, message) =>
    ops.event({ level: 'error', kind: 'model-auth', subject: owner, message: `${provider} refused sign-in ${count} times in a row: ${message}` }),
  )
  const ownerModels = async (did: string): Promise<Models> => {
    const host = remote(await getModels())
    // Renewal wraps the remote steps too: a worker's refused token is renewed here and the step retried.
    // Calls to the owner's own servers stay on this host (custom-endpoints.ts localCustomCalls).
    const owner = renewingChatGPT(localCustomCalls(remote(await chatgpt.runtime(did))), did, chatgpt)
    for (const k of keyConnections) await k.apply(did, owner)
    // On the runtime itself, so it's registered once, not again for every wrapper made per call.
    await customEndpoints.apply(did, await chatgpt.runtime(did))
    // Preserve pi credentials for the installation owner, never for invited owners.
    const install = () => did === peekState().owner?.did
    // The owner's own ChatGPT runtime lists no speed models of its own: add them (codex-speeds.ts).
    const models = codexSpeeds(withOwnerChatGPT(host, owner, () => install() && !owner.hasConfiguredAuth(CODEX), () => ownKeys(did)))
    // Everyone else is offered only the models they may run (LANGUID_GUEST_MODELS, or their own connections).
    return authStreaks.watch(new Proxy(models, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target)
        if (prop !== 'getAvailable' || typeof v !== 'function') return v
        return async (...args: any[]) => {
          const list = await v.apply(target, args)
          // Languid's keys serve only Languid's picks, for everyone; the rest need the owner's own connection.
          // Newest first everywhere models are listed: reverse natural order, each provider together.
          return naturalDesc(list.filter((m: any) => ownerFunded(did, m) || onLanguidKeys(m)))
        }
      },
    }), did)
  }
  const stores = new Map<string, Promise<Harness>>()
  /** The stores that have loaded, for what must be read without waiting (the sidebar's Inbox count). */
  const loadedStores = new Map<string, Harness>()
  /** Each agent's error reports (src/telemetry.ts), with its own login, apart from its store. */
  const telemetries = new Map<string, Promise<AgentTelemetry>>()
  /**
   * Where feedback and error reports go: the ops account (ops.<handle domain>, src/ops.ts), made
   * if it isn't there yet. Sharing a telemetry space adds it as a reader. Undefined when
   * LANGUID_TELEMETRY_RECIPIENT names someone else.
   */
  async function feedbackDestination(): Promise<string | undefined> {
    if (process.env.LANGUID_TELEMETRY_RECIPIENT) return undefined
    if (!reads.ops()) await opsAuthority(readState)
    const account = reads.ops()
    if (account) setTelemetryRecipient(account.handle)
    return account?.did
  }
  if (reads.ops()) setTelemetryRecipient(reads.ops()!.handle)
  /**
   * Save one feedback for an agent: the agent's own (the feedback tool, a CLI run's sendFeedback) or
   * its owner's (/feedback). Every way feedback arrives goes through here. Throws TelemetryError on bad input.
   */
  async function submitFeedback(agent: string, kind: unknown, text: unknown, extra: Parameters<typeof feedbackRecord>[2] = {}, via?: string) {
    const t = await telemetryOf(agent)
    const rkey = await t.recordFeedback(feedbackRecord(kind, text, extra))
    if (rkey) log(`feedback ${rkey} from ${extra.source === 'owner' ? `${agent}'s owner` : agent}${via ? ` (via ${via})` : ''}`)
    return { saved: !!rkey, ...(await t.isShared()) }
  }
  /** Share an agent's error reports and feedback with the maintainer: the owner's yes to feedback_share, or the box on /feedback. */
  async function shareFeedback(agent: string, by: string) {
    await feedbackDestination()
    return (await telemetryOf(agent)).setSharing(true, by, reads.pds())
  }
  /** Spaces owners shared before the ops account was the destination now share with it (AgentTelemetry.follow). */
  async function followFeedbackDestination() {
    if (!(await feedbackDestination())) return
    for (const [name, entry] of Object.entries(reads.view().agents)) {
      if (entry.self) continue
      try {
        if (await (await telemetryOf(name)).follow(reads.pds())) log(`${name}'s shared error reports and feedback now go to ${TELEMETRY_RECIPIENT()}`)
      } catch (e: any) {
        log(`${name}'s error reports couldn't move to ${TELEMETRY_RECIPIENT()}: ${e?.message ?? e}`)
      }
    }
  }
  /** Who the installation owner reads shared feedback as: themselves (old shares) and the ops account. */
  const maintainerDids = () => [reads.installOwner(), reads.ops()?.did].filter((d): d is string => !!d)
  /** The maintainer's feedback inbox (src/feedback-triage.ts): shared feedback with its triage, as items or text. */
  const inbox = feedbackInbox({ shared: () => sharedWith(maintainerDids(), Number.MAX_SAFE_INTEGER), journal: feedbackTriage })
  const feedbackItems = inbox.items
  const feedbackInboxText = inbox.text
  const triageFeedback = inbox.triage
  /** Listings recordWritten Machines watch, by agent and collection: read at most every WATCH_MS, so the 30-second sweep stays cheap. */
  const watchCache = new Map<string, { at: number; records: Promise<WatchedRecord[]> }>()
  const WATCH_MS = 2 * 60_000
  const invalidateWatch = (agentName: string, collection: string) => watchCache.delete(`${agentName}|${collection}`)
  /**
   * The records of `collection` a recordWritten Machine on `h` can fire on: the agent's own space
   * (including owner-written eval cases and runs in that space, never the holdout), and for the
   * maintainer's agents the ops space (ai.languid.ops.*) and every feedback shared with Languid.
   */
  function watchedRecords(h: { entry: { name: string; owner: string; space: string }; repo: { list(c: string): Promise<SpaceRecord[]> } }, collection: string, maintainer: boolean): Promise<WatchedRecord[]> {
    const key = `${h.entry.name}|${collection}`
    const hit = watchCache.get(key)
    // Shared feedback means reading every sharing agent's space: every 5 minutes, not 2.
    if (hit && Date.now() - hit.at < (collection === NSID.telemetryFeedback ? 5 * 60_000 : WATCH_MS)) return hit.records
    const records = (async (): Promise<WatchedRecord[]> => {
      if (maintainer && collection.startsWith('ai.languid.ops.')) return (await (await opsSpace.open()).list(collection)).map((r) => ({ uri: r.uri, cid: r.cid, value: r.value }))
      if (maintainer && collection === NSID.telemetryFeedback) {
        const agents = await sharedWith(maintainerDids(), 200)
        return agents.flatMap((a) => a.feedback.map(({ uri, cid, reply: _r, rkey: _k, ...value }) => ({ uri, cid, value: { ...value, agent: a.handle } })))
      }
      const own = (await h.repo.list(collection)).map((r) => ({ uri: r.uri, cid: r.cid, value: r.value }))
      if (collection === NSID.evalCase || collection === NSID.evalRun) {
        const owner = await ownerActor(h.entry.owner).catch(() => undefined)
        if (owner) {
          const fromOwner = (await new SpaceRepo(owner, h.entry.space, h.entry.owner).list(collection).catch(() => [])).map((r) => ({ uri: r.uri, cid: r.cid, value: r.value }))
          return [...fromOwner, ...own]
        }
      }
      return own
    })()
    watchCache.set(key, { at: Date.now(), records })
    records.catch(() => watchCache.delete(key))
    return records
  }
  /** The ops log as text, for the maintainer's agents' ops_log tool (src/ops.ts opsLogText). */
  async function opsLogFor(query: Parameters<typeof opsLogText>[0]): Promise<string> {
    if (query.mode === 'funnel') return opsLogText(query, { events: [], fromMemory: false }, await funnel.list())
    return opsLogText(query, await ops.list(), undefined)
  }
  /**
   * The ops account as an agent of the installation owner (adoptOpsAgent). Once: a no-op when the
   * agent exists. Best effort, at boot. Its routines come from ensureMaintainerMachines.
   */
  async function ensureOpsAgent() {
    const owner = reads.owner()
    if (!owner || reads.agent(OPS_AGENT)) return
    if (!reads.ops()) await opsAuthority(readState)
    const inkling = { provider: INKLING.slice(0, INKLING.indexOf('/')), model: INKLING.slice(INKLING.indexOf('/') + 1) }
    const available = await (await ownerModels(owner.did)).getAvailable().catch(() => [])
    const model = available.some((m) => m.provider === inkling.provider && m.id === inkling.model) ? inkling : ((await defaultModelFor(owner.did, reads.view())) ?? inkling)
    const entry = await adoptOpsAgent(readState(), { model })
    if (!entry) return
    log(`ops agent: ${entry.agent.handle} (${entry.agent.did}) is now an agent of ${owner.handle}, on ${model.provider}/${model.model}`)
    ops.event({ level: 'info', kind: 'other', subject: OPS_AGENT, message: `the ops account is now an agent of the installation owner, on ${model.provider}/${model.model}` })
  }
  /**
   * The ops agent's routines (maintainerMachines): Triage, off, and Error triage, on, each carrying the
   * maintainer's rules. Once: skipped when either is there (a template family made before routines
   * was flattened into them when the agent loaded: flattenInherited).
   */
  async function ensureMaintainerMachines() {
    const owner = reads.owner()
    if (!owner || !reads.agent(OPS_AGENT)) return
    const h = await store(OPS_AGENT, owner.did)
    const wanted = maintainerMachines({ provider: INKLING.slice(0, INKLING.indexOf('/')), id: INKLING.slice(INKLING.indexOf('/') + 1) })
    const existing = await withLock(OPS_AGENT, () => migrated(h))
    if (existing.some((m) => wanted.some((w) => w.name === m.value.name))) {
      // Made before Error triage was batched and on (Cameron, 2026-11-26): bring it up to date once.
      // Later changes (switching it off, a new goal) are left alone, since the trigger is batched then.
      const triage = existing.find((m) => m.value.name === 'Error triage' && m.value.trigger?.type === 'recordWritten' && !m.value.trigger.quietMinutes)
      if (!triage) return
      const errorTriage = wanted.find((w) => w.name === 'Error triage')!
      await updateMachine(h, triage.rkey, { goal: errorTriage.goal, permissions: errorTriage.permissions, trigger: ERROR_TRIAGE_TRIGGER, dailyRuns: ERROR_TRIAGE_DAILY_RUNS, enabled: true }, owner.did)
      log('ops agent: Error triage now runs once per burst of errors and may notify; switched on')
      return
    }
    // Inkling 2 Small when the owner can run it; otherwise the agent's own model.
    const make = (input: any) => createMachine(h, input, owner.did).catch(() => createMachine(h, { ...input, model: undefined }, owner.did))
    for (const w of wanted) await make(w).catch((e: any) => log(`ops agent: routine "${w.name}" not made: ${e?.message ?? e}`))
    log('ops agent: made Triage (off) and Error triage (on)')
  }
  function telemetryOf(agent: string): Promise<AgentTelemetry> {
    let t = telemetries.get(agent)
    if (!t) {
      t = (async () => {
        const entry = reads.requireAgent(agent)
        // An agent on an owner's own account keeps its reports on its own PDS when its sign-in granted the space type
        // (TELEMETRY_SPACE_SCOPE, asked for since 2026-12-02). An older grant can't make it there, so Languid's ops
        // account keeps them in a space of its own on Languid's PDS, one per agent; the owner reads it, and the
        // maintainer's views still go by the owner's sharing answer (sharedWith).
        if (entry.self) {
          const grant = await protocol?.granted?.(entry.agent.did).catch(() => undefined)
          if (grant && grantsTelemetry(grant.scope)) {
            const own = new AgentTelemetry(await agentSession(reads.view(), entry), entry.owner ?? reads.installOwner())
            try {
              await own.open()
              return own
            } catch (e) {
              // The host turned the space down (an error status, not a network failure): use the ops account's instead.
              if (!(e instanceof XrpcError) || e.status >= 500) throw e
              log(`${agent}: error reports space on its own PDS refused (${e.message}); Languid's ops account keeps them`)
            }
          }
          if (!reads.ops()) await opsAuthority(readState)
          const ops = reads.ops()
          if (!ops) throw new XrpcHttpError(500, 'NotAvailable', 'Languid’s ops account is missing, so error reports and feedback can’t be kept')
          const session = await Session.login(reads.pds(), ops.did, ops.password)
          return new AgentTelemetry(session, entry.owner ?? reads.installOwner(), entry.agent.did)
        }
        return new AgentTelemetry(await agentSession(reads.view(), entry), entry.owner ?? reads.installOwner())
      })()
      telemetries.set(agent, t)
      t.catch(() => telemetries.delete(agent))
    }
    return t
  }
  /** Record an error for an agent, in the background. A report that can't be written is only logged. */
  function reportError(agent: unknown, source: Source, error: unknown, extra: { method?: string; provider?: string; model?: string } = {}) {
    // Languid's own bugs always reach the ops log (no content, just the agent's name and the error).
    if (source === 'service') ops.event(errorEvent('error', 'bug', error, { subject: typeof agent === 'string' ? agent : undefined, method: extra.method }))
    if (opts.telemetry === false || typeof agent !== 'string' || !reads.agent(agent)) return
    void writeReport(agent, errorReport(source, error, extra))
  }
  async function writeReport(agent: string, report: ErrorReport) {
    try {
      const rkey = await (await telemetryOf(agent)).record(report)
      if (rkey) log(`error report ${rkey} for ${agent} (${report.source})`)
      return rkey
    } catch (e: any) {
      log(`error report for ${agent} not written: ${e?.message ?? e}`)
      return undefined
    }
  }
  /** The space each store was opened on. */
  const storeSpaces = new Map<string, string>()
  const locks = new Map<string, Promise<unknown>>()
  /** Live runs: kept runs, each thread's active run, and their controls (src/runs.ts). */
  const runs = new Runs<Run, ApprovalMode>()
  /** When this process started: a call made before then with no result was cut off by the restart. */
  const bootedAt = Date.now()
  /** In-memory chat state per thread: queued messages and the work being done on each right now (src/thread-state.ts). */
  const threadState = new ThreadState<Queued>()
  const { queues, sending, pickingUp, drivingTasks, deliveringTasks, answering, approvalWaiters, externalToolCalls } = threadState
  /**
   * Keep only stubs of threads nobody used for STUB_IDLE_MS (src/store.ts stubIdle): their bodies are
   * read back from the PDS when something needs them (hydrate). Never a thread a run, a pickup, a queue
   * or a question to the owner is holding.
   */
  const stubIdleThreads = (h: Harness) => {
    const name = h.entry.name
    // A thread admitted for chat recovery is checked against its records' proofs, which need whole values.
    const admitted = reads.view().chatAdmissions ?? {}
    // parked() sorts the thread's messages and scans every call: for each of an agent's threads on
    // every sweep that held the event loop for most of a minute (2026-12-02, an agent with a long
    // history). Only a thread with an unanswered approval request can be parked, so ask only those.
    const asking = askingThreads(h)
    const view = parkedView(h, asking)
    const memo = new Map<string, boolean>()
    const busy = (t: string) => {
      let b = memo.get(t)
      if (b === undefined) {
        b = runs.busy(name, t) || pickingUp.has(runKey(name, t)) || queues.list(runKey(name, t)).length > 0 || h.turnRunning(t) || (asking.has(t) && parked(view, t)) || !!admitted[chatAdmissionKey(h.entry.space, t)]
        memo.set(t, b)
      }
      return b
    }
    // A Machine run reads the conversation it reviews on every step: that stays whole while the run does.
    const held = new Set<string>()
    for (const t of h.threads) if (busy(t.rkey)) for (const r of h.reviewedThreads(t.rkey)) held.add(r)
    const n = h.stubIdle(opts.stubIdleMs ?? STUB_IDLE_MS, (t) => held.has(t) || busy(t))
    if (n) log(`${name}: ${n} quiet thread(s) kept as stubs (${h.stubbedThreads().length} in all)`)
  }
  let chatRecoveryTimer: ReturnType<typeof setTimeout> | undefined
  const hub = new RunnerHub(() => peekState().runners)
  const wakeupAbort = new AbortController()
  let wakeupTimer: ReturnType<typeof setInterval> | undefined
  let approvalTimer: ReturnType<typeof setInterval> | undefined
  let ticking: Promise<void> | undefined
  const wakeupRetry = new Map<string, { after: number; failures: number }>()
  /** Hold the agent's wakeups back after a failure: 1, 2, 4… minutes, at most an hour. Returns the failure count. */
  const backOffWakeups = (name: string) => {
    const failures = (wakeupRetry.get(name)?.failures ?? 0) + 1
    wakeupRetry.set(name, { failures, after: Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(failures, 7)) })
    return failures
  }
  // One bounded item per agent per sweep. The wakeup's thread is the claim: it can't have another
  // run while this one goes, and the agent's other threads carry on. The agent lock covers only the
  // scan (it writes wakeup records), not the model call. A crash loses the claim; only tool-free
  // inference can be retried.
  /** When the last sweep for deleted agents past their grace period ran. */
  let lastPurge = 0
  /** Machine runs going on in the background (src/machines.ts). */
  const machineRuns = new Set<Promise<void>>()
  /** Machine runs started by the sweep, by run id (a hand-ticked sweep waits for them). */
  const machineRunIds = new Set<string>()
  /** Resolves once the run has ended or is waiting on the owner's answer. */
  const settledRun = (id: string) =>
    new Promise<void>((resolve) => {
      const check = () => {
        const r = runs.get(id)
        // Waiting: its question is asked (the approval event follows the request's write).
        if (!r || r.status !== 'running' || (runs.approvalsWaiting(id) > 0 && r.events.at(-1)?.type === 'approval')) {
          if (!r || r.status !== 'running') machineRunIds.delete(id)
          return resolve()
        }
        setTimeout(check, 20).unref?.()
      }
      check()
    })
  async function tickWakeups() {
    if (ticking) return ticking
    // A stop is waiting for the runs going to finish: the next process starts what's due.
    if (threadState.draining) return
    // Parked MCP tasks are polled beside the sweep, never holding it up.
    void mcpTaskWatch.tick()
    void sleepNightly()
    // Notice registrations for groups' spaces and agents' inboxes run out: renew the ones that are about to (no reads from any group).
    if (groupsEnabled().on) void groups.renew().catch((e: unknown) => log(`groups: renewing failed: ${e instanceof Error ? e.message : e}`))
    ticking = (async () => {
      if (Date.now() - lastPurge > 3600000) {
        lastPurge = Date.now()
        try {
          for (const name of await purgeDeletedAgents(readState())) {
            log(`deleted agent ${name}'s account for good: its grace period is over`)
            ops.event({ level: 'info', kind: 'purge', message: `deleted agent ${name}'s account for good`, subject: name })
          }
          // The work index keeps only current agents' spaces: deleted or moved ones go.
          const live = new Set(Object.values(reads.view().agents).map((a) => a.space))
          for (const space of workIndex.spaces()) if (!live.has(space)) workIndex.purge(space)
        } catch (e: any) {
          log(`purging deleted agents failed: ${e?.message ?? e}`)
          ops.event(errorEvent('warn', 'purge', e, { message: 'purging deleted agents failed' }))
        }
      }
      for (const name of Object.keys(reads.view().agents)) {
        if (wakeupAbort.signal.aborted) return
        // An agent not in memory is loaded only when the index says it may have something to start
        // (src/work-index.ts sweepDue): unfinished work, a Machine coming due, or no verdict yet. Idle
        // summaries are for threads still in the provider's cache, so only for agents already loaded.
        if (!stores.has(name)) {
          if (!(await unloadedSweepDue(name))) continue
        } else await idleCompaction(name)
        if ((wakeupRetry.get(name)?.after ?? 0) > Date.now()) continue
        try {
          // Reading the space is slow; do it before taking the lock chat turns wait on.
          const before = await store(name, null)
          const opLog = opLogFor(name)
          const listing = await listWakeupInputs(before, undefined, opLog)
          const claimed = await withLock(name, async () => {
            const h = await store(name, null)
            // After a restart, calls still waiting on the owner's answer get a run that waits with them.
            adoptAllParked(h)
            const pending = await reconcileWakeups(h, Date.now(), h === before ? listing : undefined, opLog)
            indexAgent(workIndex, h)
            workIndex.setSweep(
              h.entry.space,
              nextSweepAt({ owner: h.entry.owner, machines: h.recordsOf<Machine>(NSID.machine), wakeups: h.recordsOf<Wakeup>(NSID.wakeup), messages: h.messages, threads: h.threads, legacySchedules: listing.schedules.length, wakeOnJobEnd: h.config.wakeOnJobEnd }, Date.now()),
            )
            stubIdleThreads(h)
            // A Machine turned off starts none of the runs it had waiting (a failing one's retries included).
            const off = new Set(h.recordsOf<Machine>(NSID.machine).filter((m) => m.value.enabled !== true).map((m) => m.uri))
            // The first one that can go: not running already, not waiting on the owner's answer, and its Machine on.
            const w = pending.find((p) => !runs.busy(name, p.value.thread) && !(p.value.kind === 'machine' && (parked(h, p.value.thread) || off.has(p.value.source.uri))))
            // Reserve only a real step, with no await between the check and the reservation.
            if (!w) return undefined
            // A Machine run is a run like any conversation's (launchMachine): it reserves its thread itself.
            if (w.value.kind === 'machine') return { h, w, id: undefined }
            const id = `wakeup:${crypto.randomUUID()}`
            runs.start({ id, agent: name, owner: h.entry.owner, thread: w.value.thread, status: 'running', events: [], startedAt: new Date().toISOString() })
            return { h, w, id }
          })
          if (!claimed) continue
          const { h, w, id } = claimed
          if (!id) {
            try {
              const run = await launchMachine(h, w)
              // The backoff clears when the run finishes (launchRun), not here: a run that fails every
              // time (a provider out of credit) would otherwise start again on every 30-second tick.
              if (run) machineRunIds.add(run.id)
            } catch (e) {
              const failures = backOffWakeups(name)
              log(`wakeup for ${name} remains pending: ${e instanceof Error ? e.message : String(e)}`)
              if (failures === 1) reportError(name, 'wakeup', e)
            }
            continue
          }
          const failed = (e: any) => {
            const failures = (wakeupRetry.get(name)?.failures ?? 0) + 1
            wakeupRetry.set(name, { failures, after: Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(failures, 7)) })
            log(`wakeup for ${name} remains pending: ${e?.message ?? e}`)
            if (failures === 1) reportError(name, 'wakeup', e)
          }
          // An old schedule's wakeup (not yet a Machine): one tool-free reply (performWakeup).
          try {
            if (limit('model', h.entry.owner)) throw new Error('owner model rate limit reached')
            const end = limiter ? limiter.startStream(h.entry.owner) : () => undefined
            if (!end) throw new Error('owner model concurrency limit reached')
            const tally = new RunTally()
            const startedAt = new Date().toISOString()
            let failure: unknown
            try {
              await withRunTally(tally, () => performWakeup(h, w, wakeupAbort.signal), { source: 'schedule' })
            } catch (e) {
              failure = e
              throw e
            } finally {
              end()
              let model = ''
              try {
                const m = h.model(w.value.thread)
                model = `${m.provider}/${m.id}`
              } catch {
                // No model to name: the record says so by leaving it empty.
              }
              writeRunRecord(h, runRecord(tally, {
                kind: 'wakeup',
                thread: w.value.thread,
                model,
                status: failure !== undefined ? (wakeupAbort.signal.aborted ? 'stopped' : 'error') : 'done',
                ...(failure !== undefined ? { error: failure } : {}),
                startedAt,
              }), tally)
            }
            wakeupRetry.delete(name)
            log(`wakeup ${w.rkey} completed for ${name}`)
          } catch (e) {
            failed(e)
          } finally {
            runs.remove(id)
            runs.release(name, w.value.thread)
          }
        } catch (e: any) {
          if (e instanceof XrpcError && (e.error === 'SpaceDeleted' || e.error === 'SpaceNotFound')) workIndex.purge(reads.agent(name)?.space ?? '')
          const failures = (wakeupRetry.get(name)?.failures ?? 0) + 1
          wakeupRetry.set(name, { failures, after: Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(failures, 7)) })
          log(`wakeup for ${name} remains pending: ${e?.message ?? e}`)
          if (failures === 1) reportError(name, 'wakeup', e)
        }
      }
      // Ticked by hand (tests): let this sweep's Machine runs finish, or reach a question for the owner
      // (which waits as long as it takes), and finish idle compactions, before returning.
      if (opts.wakeups === false) await Promise.all([...machineRuns, ...idleRuns, ...[...machineRunIds].map(settledRun)])
    })().finally(() => { ticking = undefined })
    return ticking
  }
  // Idle compaction (src/compaction.ts): a long thread that has gone quiet is summarized while the
  // provider still has it cached. At most one per agent at a time, in the background; one try per
  // quiet stretch (the latest message it was tried after), so a failure or a thread with nothing
  // old enough isn't asked again until someone writes in it.
  const idleTried = new Map<string, string>()
  const idleRetry = new Map<string, { after: number; failures: number }>()
  const idleBusy = new Set<string>()
  const idleRuns = new Set<Promise<void>>()
  /** Whether a thread's model runs on Languid's keys and credit (not the owner's own connection). */
  const hostedModel = (owner: string, model: { provider: string; id: string }) => !ownerFunded(owner, model) && onLanguidKeys(model)
  async function idleCompaction(name: string) {
    if (idleBusy.has(name) || (idleRetry.get(name)?.after ?? 0) > Date.now()) return
    // The owner turned summaries of quiet chats off (Settings → Models): don't even look.
    const owns = reads.agent(name)?.owner ?? reads.installOwner()
    if (owns && reads.preferences(owns)?.idleSummaries === false) return
    let found: { h: Harness; thread: string } | undefined
    try {
      found = await withLock(name, async () => {
        const h = await store(name, null)
        // Each thread's latest message, in one pass (liveMessages per thread would sort them all each time).
        const lastOf = new Map<string, (typeof h.messages)[number]>()
        for (const m of h.messages) {
          if (m.value.stopReason === 'error' || m.value.stopReason === 'aborted') continue
          const prev = lastOf.get(m.value.thread)
          if (!prev || transcriptKey(m) > transcriptKey(prev)) lastOf.set(m.value.thread, m)
        }
        for (const t of h.threads) {
          const thread = t.rkey
          // Stubbed: quiet past any provider cache, so not worth summarizing now.
          if (h.isStubbed(thread)) continue
          let model: Model<any>
          try {
            model = h.model(thread)
          } catch {
            continue
          }
          const settings = idleSettings(h.config, hostedModel(h.entry.owner, model), h.compactionSettings(undefined, thread)?.threshold)
          if (!settings.enabled) continue
          const last = lastOf.get(thread)
          let parked: boolean | undefined
          const candidate = {
            // A finished task is read, not continued: no idle summaries for it either.
            ephemeral: t.value.ephemeral || !!t.value.parent,
            idleCompaction: t.value.idleCompaction,
            automated: !!h.wakeupOf(thread),
            running: runs.busy(name, thread) || h.turnRunning(thread),
            // Asked only for a thread that passes the cheap checks: finding parked calls sorts the thread's
            // messages, and this runs for every thread of every agent each sweep (stall profiles, 2026-11-30).
            parked: () => (parked ??= h.parkedCalls(thread).length > 0),
            ...(last ? { last: { rkey: last.rkey, role: last.value.role, stopReason: last.value.stopReason, createdAt: last.value.createdAt } } : {}),
            requestAt: h.lastRequestAt(thread),
            summarizedAt: h.latestSummary(thread)?.value.createdAt,
            contextTokens: 0,
          }
          // Cheap checks first; counting the context compiles the whole thread.
          if (!idleCompactionDue({ ...candidate, contextTokens: Infinity }, settings, Date.now(), idleTried.get(runKey(name, thread)))) continue
          // Too short counts as tried too: the thread doesn't grow until someone writes in it.
          idleTried.set(runKey(name, thread), last!.rkey)
          if (!idleCompactionDue({ ...candidate, contextTokens: h.contextTokens(thread) }, settings)) continue
          return { h, thread }
        }
        return undefined
      })
    } catch (e: any) {
      log(`idle compaction scan for ${name} failed: ${e?.message ?? e}`)
      return
    }
    if (!found) return
    const { h, thread } = found
    const owner = h.entry.owner
    idleBusy.add(name)
    const p = (async () => {
      const model = h.model(thread)
      // Turned off, no credit or no credentials: skip quietly; the next turn compacts at the threshold as usual.
      if (reads.preferences(owner)?.idleSummaries === false) return
      if (budgetRefusal(reads.view(), owner, model, ownerFunded(owner, model)) || pausedRefusal(h.entry)) return
      if (!(await h.models.getAuth(model.provider as any).catch(() => undefined))) return
      const end = limiter ? limiter.startStream(owner) : () => {}
      // Busy right now: try again next sweep.
      if (!end) return void idleTried.delete(runKey(name, thread))
      try {
        const r = await withSource('idle', () => h.compact(thread, { trigger: 'idle', signal: wakeupAbort.signal }))
        idleRetry.delete(name)
        log(r.compacted ? `idle compaction of ${name}'s thread ${thread}: ${r.tokensBefore} -> ${r.tokensAfter} tokens (${r.via})` : `idle compaction of ${name}'s thread ${thread} skipped: ${r.reason}`)
      } catch (e: any) {
        if (e instanceof BudgetError || wakeupAbort.signal.aborted) return
        const failures = (idleRetry.get(name)?.failures ?? 0) + 1
        idleRetry.set(name, { failures, after: Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(failures, 7)) })
        log(`idle compaction of ${name}'s thread ${thread} failed: ${e?.message ?? e}`)
        if (failures === 1) ops.event(errorEvent('warn', 'compaction', e, { subject: name, message: 'idle compaction failed' }))
      } finally {
        end()
      }
    })().finally(() => {
      idleBusy.delete(name)
      idleRuns.delete(p)
    })
    idleRuns.add(p)
  }
  /** The header a proxy in front of the service puts the client's address in, if there is one. */
  const clientIpHeader = ((opts.limits && opts.limits.clientIpHeader) || process.env.LANGUID_CLIENT_IP_HEADER || '').toLowerCase() || undefined
  const limiter =
    opts.limits === false || (opts.limits === undefined && process.env.LANGUID_RATE_LIMITS === 'off')
      ? undefined
      : new RateLimiter({ ...opts.limits, clientIpHeader })
  /** Seconds until `key` may make a request of this kind, or 0 (and the request is counted). */
  const limit = (name: Parameters<RateLimiter['take']>[0], key: string) => limiter?.take(name, key) ?? 0
  /**
   * A page or form from a browser: a signed-in one counts against its owner, anyone else against
   * their address. A room on one Wi-Fi address shares that address, so its signed-in people mustn't.
   */
  const pageLimit = (ip: string, who: { did: string } | undefined) => (who ? limit('owner', who.did) : limit('pages', ip))

  /** A client that got through after tries the service didn't answer (src/client-retry.ts): counted, never its content. */
  function noteClientRetry(req: http.IncomingMessage, nsid: string, did: string) {
    const retried = parseRetried(req.headers[RETRIED_HEADER])
    if (!retried || retried.attempts < 2) return
    const c = parseClient(req.headers[CLIENT_HEADER])
    const client = c ? `${c.kind}${c.platform ? ` (${c.platform})` : ''}${c.version ? ` ${c.version}` : ''}` : 'unknown client'
    health.clientRetry({ client, method: nsid, attempts: retried.attempts, waitMs: retried.waitMs, ...(retried.route ? { route: retried.route } : {}), subject: did })
  }

  /** Run fn with exclusive write access to one agent. */
  function withLock<T>(agent: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(agent) ?? Promise.resolve()
    const asked = Date.now()
    const run = () => {
      health.lockWait(agent, Date.now() - asked)
      return fn()
    }
    const next = prev.then(run, run)
    const settled = next.catch(() => {})
    locks.set(agent, settled)
    void settled.finally(() => {
      if (locks.get(agent) === settled) locks.delete(agent)
    })
    return next
  }

  /** How much each approval mode lets run without asking (deny and ask: nothing; ask only asks the owner). */
  const APPROVAL_RANK: Record<ApprovalMode, number> = { deny: 0, ask: 0, auto: 1, allow: 2 }
  /** Recorded tool calls ai.languid.tool.execute is running (or just ran), by URI. */
  const executingCalls = new Set<string>()
  /** The owner of things recorded before sign-in existed. */
  const installOwner = (state: StateView) => state.owner?.did ?? ''
  /** The handle a browser just signed up as, so a spent sign-up link sends it back to signing in. */
  const SIGNED_UP_COOKIE = 'languid_signed_up'
  setAgentHandles((name) => reads.agent(name)?.agent.handle)
  const agentsOf = (state: StateView, did: string) => Object.values(state.agents).filter((a) => a.owner === did).map((a) => a.name)
  // Training runs (src/training.ts): spaces under the training account, signed in once and kept for 30 minutes.
  /** One write path for Training's state: its runs index and its jobs. */
  const editTrainingState = (fn: (st: State) => void) => updateState(readState(), fn)
  const editTrainingRuns = (owner: string, fn: (keys: string[]) => string[]) =>
    editTrainingState((st) => void ((st.trainingRuns ??= {})[owner] = fn(st.trainingRuns[owner] ?? [])))
  let trainingActor: { at: number; actor: Promise<import('./atproto/space.ts').Actor> } | undefined
  const training = new Training(
    () => {
      if (!trainingActor || Date.now() - trainingActor.at > 30 * 60_000) {
        const actor = trainingAuthority(readState)
        trainingActor = { at: Date.now(), actor }
        actor.catch(() => (trainingActor = undefined))
      }
      return trainingActor.actor
    },
    {
      keys: (owner) => [...(reads.view().trainingRuns?.[owner] ?? [])].reverse(),
      add: (owner, key) => editTrainingRuns(owner, (keys) => [...keys, key]),
      remove: (owner, key) => editTrainingRuns(owner, (keys) => keys.filter((k) => k !== key)),
    },
  )
  // Tuned checkpoints (custom-endpoints.ts tunedFor) by the agent each was trained for: from the owner's training runs, kept 5 minutes.
  const tunedRuns = new Map<string, { at: number; map: Promise<Map<string, string>> }>()
  const tunedRunsOf = (did: string) => {
    const had = tunedRuns.get(did)
    if (had && Date.now() - had.at < 5 * 60_000) return had.map
    const map = (async () => {
      const out = new Map<string, string>()
      if (!(reads.view().trainingRuns?.[did] ?? []).length) return out
      for (const { key, run } of await training.list(did)) {
        if (run.base.startsWith('tinker://')) out.set(run.base, run.agent)
        if (run.sampler) out.set(run.sampler, run.agent)
        for (const c of (await training.get(did, key))?.checkpoints ?? []) out.set(c.sampler, run.agent)
      }
      return out
    })().catch((e: unknown) => {
      log(`couldn't read ${did}'s training runs for the model menu: ${e instanceof Error ? e.message : e}`)
      tunedRuns.delete(did)
      return new Map<string, string>()
    })
    tunedRuns.set(did, { at: Date.now(), map })
    return map
  }
  /** The models an agent's menus offer: a tuned checkpoint only to the agent it was trained for. */
  const offeredTo = async <M extends { provider: string; id: string }>(did: string, agent: string, models: readonly M[]): Promise<readonly M[]> => {
    if (!models.some((m) => isCustomProvider(m.provider) && isTuned(m.id))) return models
    const runs = await tunedRunsOf(did)
    const agents = agentsOf(reads.view(), did)
    return models.filter((m) => {
      if (!isCustomProvider(m.provider) || !isTuned(m.id)) return true
      const forAgent = tunedFor(m.id, agents, runs)
      return !forAgent || forAgent === agent
    })
  }
  /**
   * Who may use Training: the one gate the rail, the pages and the XRPC methods all ask. For now TRAINING_HANDLES
   * (Cameron, 2026-12-09); later the $100+ support plans open it too (an owner entitlement, "training").
   */
  // The three accounts only. Supporters of SUPPORT_TRAINING_FROM or more get it once it's ready (Cameron, 2026-12-09: "close until ready"):
  // add `|| supportTierOf(reads.view(), did) >= SUPPORT_TRAINING_FROM` then.
  const canTrain = (did: string, handle?: string) => trainingAllowed(handle ?? reads.view().owners?.[did]?.handle)
  const trainingCaller = (caller: { did: string; handle?: string }) => {
    if (!canTrain(caller.did, caller.handle)) throw new XrpcHttpError(404, 'MethodNotImplemented', 'no such method')
  }
  /**
   * The agent a URL's /agents/<segment> means: its full handle (scout.languid.ai, the form links use) or, from older
   * links, its name. Undefined when it means neither.
   */
  const agentNameOf = (state: StateView, segment: string): string | undefined => {
    if (state.agents[segment]) return segment
    const h = segment.replace(/^@/, '').toLowerCase()
    return Object.values(state.agents).find((a) => a.agent.handle.toLowerCase() === h)?.name
  }
  /** Whose a runner is, by its key in state.runners. */
  const runnerOwner = (state: StateView, key: string) => state.runners[key]?.owner ?? installOwner(state)
  /** The key of an owner's computer by name. Names are unique per owner; another owner can use the same one. */
  const runnerKey = (state: StateView, owner: string, name: string) =>
    Object.entries(state.runners).find(([key, r]) => r.name === name && runnerOwner(state, key) === owner)?.[0]

  /**
   * An agent's store. `owner` is the caller's DID: someone else's agent is reported as not found,
   * the same as one that doesn't exist. Pass null only for the service's own work.
   */
  /**
   * Always-allow rules this service kept in state.json before they were computer permissions
   * records (Nov 14), or that a local pi saved there when it shares the service's state: moved into
   * the agent's space, for computers it still has, then dropped from state.
   */
  async function importSavedRules(st: Harness) {
    const allow = async (computer: string, tool: string) => (st.computers.has(computer) ? (await st.allowAlways(computer, tool), 'saved' as const) : 'dropped' as const)
    const saved = await moveRules(st.entry.name, allow, { load: readState, save: saveState })
    if (saved) log(`moved ${saved} saved approvals for ${st.entry.name} into its computer permissions records`)
  }

  function store(agent: unknown, owner: string | null): Promise<Harness> {
    if (typeof agent !== 'string' || !agent) throw invalid('agent is required')
    const agents = reads.view().agents
    const known = Object.hasOwn(agents, agent) ? agents[agent] : undefined
    if (owner !== null && (!known || known.owner !== owner)) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${agent}"`)
    let s = stores.get(agent)
    // The agent's space can move (admin migrate-authority): drop a store opened on the old one.
    if (s && known && storeSpaces.get(agent) !== known.space) {
      stores.delete(agent)
      loadedStores.delete(agent)
      s = undefined
    }
    if (!s) {
      if (known) storeSpaces.set(agent, known.space)
      s = (async () => {
        const state = readState()
        let entry
        try {
          entry = getAgent(state, agent)
        } catch {
          throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${agent}"`)
        }
        // Model calls are metered against the agent's owner (their budget, if they have one).
        const models = meteredModels(await ownerModels(entry.owner ?? installOwner(state)), entry.owner ?? installOwner(state), readState, saveState, log, (m) => ownerFunded(entry.owner ?? installOwner(state), m), entry.name, reads.view)
        const st = new Harness(state, entry, await agentSession(state, entry), models)
        st.chatProof = chatProof(recoverySecret, entry.space, entry.agent.did)
        // Approvals are the owner's records, in their own repo of the space: read and written as them.
        st.approverActor = approverActor
        // Notes from Languid every agent carries, synced into the agent's space on load (records.ts).
        await systemNote.load()
        st.system = systemBlock()
        st.chatAdmission = (thread, { message, approval }, op) => {
          const state = readState()
          const key = chatAdmissionKey(entry.space, thread)
          const prior = state.chatAdmissions?.[key]
          if (op === 'check') return prior?.message === message
          if (op === 'admit') (state.chatAdmissions ??= {})[key] = { ...(prior?.message === message ? prior : undefined), message, approval }
          else if (prior?.message === message) delete state.chatAdmissions![key]
          saveState(state)
          return true
        }
        st.chatApprovalMode = (thread, message) => {
          const admission = reads.view().chatAdmissions?.[chatAdmissionKey(entry.space, thread)]
          return admission?.message === message ? admission.approval : undefined
        }
        st.chatApprovalReleased = (thread, call, op) => {
          const state = readState()
          const admission = state.chatAdmissions?.[chatAdmissionKey(entry.space, thread)]
          if (op === 'check') return admission?.released?.includes(call) === true
          if (!admission || admission.released?.includes(call)) return false
          ;(admission.released ??= []).push(call)
          saveState(state)
          return true
        }
        st.chatBatches = (thread, batch) => {
          const state = readState()
          const admission = state.chatAdmissions?.[chatAdmissionKey(entry.space, thread)]
          if (!batch) return admission?.batches ?? []
          if (!admission) throw new Error('chat recovery admission is missing')
          const batches = (admission.batches ??= [])
          batches.push(batch)
          saveState(state)
          return batches
        }
        st.onCompacted = (e) => {
          const message = `${e.trigger} compaction of thread ${e.thread} on ${e.provider}/${e.model} (${e.via === 'context' ? 'cached request' : 'transcript fallback'}): ${e.tokensBefore} -> ${e.tokensAfter} tokens, ${e.messages} messages summarized; input ${e.usage.input}, cache read ${e.usage.cacheRead}, cache write ${e.usage.cacheWrite}, output ${e.usage.output}`
          log(`${entry.name}: ${message}`)
          ops.event({ level: 'info', kind: 'compaction', subject: entry.name, message })
        }
        // Failed tool calls: tool, kind and rejected argument names only, never arguments or results.
        st.onToolFailed = (e) => {
          const fields = e.fields?.length ? ` (${e.fields.join(', ')})` : ''
          ops.event({ level: 'info', kind: 'tool', subject: entry.name, message: `${e.tool} failed: ${e.kind}${e.cause ? ` (${e.cause})` : ''}${fields}${e.repeat > 1 ? `, ${e.repeat} in a row` : ''} on ${e.provider ?? '?'}/${e.model ?? '?'}` })
        }
        st.onToolLoop = (e) => {
          const message = `run stopped: ${e.tool} failed ${e.count} times in a row the same way on ${e.provider ?? '?'}/${e.model ?? '?'}`
          log(`${entry.name}: ${message} (thread ${e.thread})`)
          ops.event({ level: 'warn', kind: 'tool', subject: entry.name, message })
          toolLoopAlert(entry, e)
        }
        st.webHost = {
          search: async (agent, query, count, signal) => {
            const r = await searchFor(entry.owner ?? reads.installOwner(), agent, query, count, signal)
            st.noteSearched(r.results.map((x) => x.url))
            return r
          },
          fetch: (_agent, url, maxChars, signal) => fetchFor(url, maxChars, signal),
        }
        st.notifyHost = { send: (agent, title, text) => notifyOwner(agent, title, text) }
        st.scopeHost = {
          check: async (input) => {
            const change = await checkScopeChange(input, (nsid) => lexiconPublished(nsid, reads.view().pds))
            for (const r of change.requests) if (r.kind === 'mcp-server') checkNewMcpServer(st, r.url)
            return change
          },
          addMcp: async (_agent, url, name) => {
            const r = await addMcpServer(st, entry.owner ?? reads.installOwner(), url, name)
            if (!r.slug || !r.note) throw new Error(r.text)
            return { slug: r.slug, note: r.note }
          },
          // Access the account holds already: nothing to sign in for, so the agent tries again now.
          allow: async (agent, change, o) => ((await scopesToSignIn(st, change)).length ? allowScopeChange(agent, change, o) : { link: scopeSignInUrl(agent), held: true }),
        }
        // Every agent account carries the bot self-label (once a process, in the background); a self agent's profile is its owner's.
        if (!entry.self && !botLabelled.has(entry.agent.did)) {
          botLabelled.add(entry.agent.did)
          void ensureBotLabel(st.session).then((wrote) => wrote && log(`${entry.name}: added the bot label to the profile`), (e: unknown) => log(`${entry.name}: bot label not added: ${e instanceof Error ? e.message : e}`))
        }
        if (groupsEnabled().on) st.groups = { joined: (did) => groups.joined(did), run: (tool, h, thread, call, params) => groups.run(tool, h as Harness, thread, call, params) }
        st.mcp = new AgentMcp({
          owner: entry.owner ?? installOwner(state),
          agentDid: entry.agent.did,
          secret: recoverySecret,
          host: mcpHost(),
          runners: () => st.runners,
          record: () => st.mcpRecord(),
          write: (rec) => st.writeMcpRecord(rec as unknown as Record<string, unknown>),
          subject: entry.name,
          allowedComputer: (c) => st.computers.has(c),
          settingsUrl: () => `${serviceOrigin()}${agentBase(entry.name)}/settings?tab=tools#mcp`,
          park: (from, p) => {
            const run = runs.activeFor(entry.name, from.thread)
            const approval: ApprovalMode = (run ? runs.controls(run.id)?.mode?.() : undefined) ?? 'deny'
            return mcpTaskWatch.park({ agent: entry.name, owner: entry.owner ?? installOwner(state), thread: from.thread, call: from.call, approval, via: run?.via ?? 'agent' }, p)
          },
        })
        st.messenger = {
          // Telegram when `to` names it or the thread talks there, else Discord (see telegram/bots.ts).
          send: (agent, thread, text, to, attachments) => {
            const tg = telegram.reach(agent, thread)
            if (to ? TelegramBots.names(to) || (/^dm$/i.test(to) && tg.bot && !discord.reach(agent, '').bot) : tg.thread) return telegram.deliver(agent, thread, text, to && /^dm$/i.test(to) ? 'telegram' : to, attachments)
            return discord.deliver(agent, thread, text, to, attachments)
          },
          destinations: async (agent) => {
            const d = discord.reach(agent, '').bot ? await discord.destinations(agent) : ''
            const t = telegram.reach(agent, '').bot ? await telegram.destinations(agent) : ''
            return [d, t].filter(Boolean).join('\n') || 'You have no Discord or Telegram bot.'
          },
          reach: (agent, thread) => {
            const d = discord.reach(agent, thread)
            const t = telegram.reach(agent, thread)
            return { bot: d.bot || t.bot, discordThread: d.discordThread || t.thread }
          },
        }
        if (opts.telemetry !== false) {
          st.feedback = {
            submit: (agent, kind, text, model) => submitFeedback(agent, kind, text, model),
            // Runs only once the owner approved the call (feedback_share always asks).
            share: async (agent) => {
              const owner = reads.agent(agent)?.owner ?? reads.installOwner()
              const sharing = await shareFeedback(agent, owner)
              log(`${agent}'s owner approved sharing its error reports and feedback`)
              return `Shared: ${sharing.recipientHandle ?? sharing.recipient}, the Languid maintainer, can now read your error reports and feedback. Your owner can stop this on your settings page.`
            },
            // The maintainer's replies, told once on the agent's next turn.
            replies: async (agent) => (await telemetryOf(agent)).takeReplies(),
            // The owner's product analytics, read-only, while they have a project.
            analytics: {
              available: () => projects.known(entry.owner ?? reads.installOwner() ?? ''),
              report: (input) => analyticsReport(projects, entry.owner ?? reads.installOwner() ?? '', input),
            },
            // The maintainer's own agents read what everyone shared.
            ...((entry.owner ?? installOwner(state)) === installOwner(state) && installOwner(state) ? { inbox: feedbackInboxText, opsLog: opsLogFor, issues: async (input: any) => issueAction(await opsSpace.open(), entry.agent.did, input), triage: async (input) => { await triageFeedback(input, entry.agent.did); return 'Triage saved. Internal notes were not sent; to answer the agent, use: languid feedback reply' } } : {}),
          }
        }
        st.agents = agentLink()
        st.runners = hub.forOwner(entry.owner ?? installOwner(state), (r) => r.owner ?? installOwner(peekState()))
        // The agent's own evals: trials run on scratch copies the owner makes, in the background.
        const evalOwner = () => reads.agent(agent)?.owner ?? entry.owner ?? reads.installOwner()
        const runEvidenceFor = async (runKey: string) => {
          const evals = await import('./evals.ts')
          const owner = await ownerActor(evalOwner())
          const runRec = await evals.findRun({ owner, agent: st.session }, st.entry, runKey)
          if (!runRec) throw new Error(`no eval run ${runKey}`)
          const machineNames = new Map(st.recordsOf<Machine>(NSID.machine).map((m) => [m.rkey, m.value.name]))
          return evals.evalRunEvidence(runRec, `${st.config.provider}/${st.config.model}`, st.configRecord()?.cid, machineNames)
        }
        st.evalHost = {
          authority: () => ownerActor(evalOwner()),
          models,
          background: (task) =>
            void task()
              .catch((e) => log(`eval run for ${agent} failed: ${e?.message ?? e}`))
              .finally(() => invalidateWatch(agent, NSID.evalRun)),
          availableModels: async () => (await (await ownerModels(evalOwner())).getAvailable()).map((m) => `${m.provider}/${m.id}`),
          runEvidence: runEvidenceFor,
          applyChange: async (runKey: string) => {
            const ownerDid = evalOwner()
            return withLock(st.entry.name, async () => {
              const ev = await runEvidenceFor(runKey)
              const { splitModel } = await import('./evals.ts')
              if (ev.changes.model) {
                const available = await (await ownerModels(ownerDid)).getAvailable()
                if (!available.some((m) => `${m.provider}/${m.id}` === ev.changes.model)) throw new Error(`model ${ev.changes.model} is not available for this owner`)
                const { provider, model } = splitModel(ev.changes.model)
                await st.setModel(provider, model)
              }
              if (ev.changes.systemPrompt !== undefined && ev.changes.systemPrompt !== st.config.systemPrompt) {
                // Kept for Undo, like every instructions change (setInstructions); written here inside the lock.
                await new SpaceRepo(await ownerActor(ownerDid), st.entry.space).put('ai.languid.agent.instructions', tid(), { $type: 'ai.languid.agent.instructions', text: ev.changes.systemPrompt, previous: st.config.systemPrompt ?? '', by: ownerDid, via: 'evals', createdAt: new Date().toISOString() })
                await st.updateConfig({ systemPrompt: ev.changes.systemPrompt })
              }
              if (ev.changes.reasoning !== undefined) await st.setReasoning(ev.changes.reasoning)
              for (const b of ev.changes.blocks ?? []) {
                if (st.blocks.has(b.label)) {
                  await st.rewriteBlock(b.label, b.value)
                  if (b.pinned !== undefined) await st.pinBlock(b.label, b.pinned)
                } else {
                  await st.createBlock(b.label, b.description ?? b.label, b.value, b.pinned ?? false)
                }
              }
              for (const m of ev.changes.machines ?? []) {
                await updateMachine(
                  st,
                  m.rkey,
                  {
                    ...(m.goal !== undefined ? { goal: m.goal } : {}),
                    ...(m.permissions !== undefined ? { permissions: m.permissions } : {}),
                    ...(m.model !== undefined ? { model: m.model } : {}),
                  },
                  ownerDid,
                )
              }
              log(`applied eval-verified changes for ${agent} from run ${ev.runKey}: ${ev.changeLabels.join(', ')}`)
              return { applied: ev.changeLabels, run: ev.runKey }
            })
          },
        }
        // What recordWritten routines watch: the agent's own space, and for the maintainer's agents the
        // ops space and the feedback shared with Languid.
        const maintainer = (entry.owner ?? installOwner(state)) === installOwner(state) && !!installOwner(state)
        Object.assign(st, {
          watchRecords: (collection: string) => watchedRecords(st, collection, maintainer),
        } satisfies RecordWatch)
        // The agent's own Machines (ai.languid.machine.* in scripts): the owner's checks, once they approved.
        const machineOwner = () => reads.agent(agent)?.owner ?? entry.owner ?? reads.installOwner()
        st.spaceAccess = { request: (args, origin) => requestSpaceAccess(st, args, origin) }
        st.machineHost = {
          list: async () => (await machinesOf(st)).map(({ runs: _r, last, ...m }) => ({ uri: m.uri, rkey: m.rkey, value: m.value, runsToday: m.runsToday, ...(last ? { lastRun: { thread: last.wakeup.value.thread, createdAt: last.wakeup.value.createdAt, status: last.status } } : {}) })),
          create: (input, origin) => createMachine(st, input, machineOwner(), 'agent', origin),
          update: (rkey, input) => updateMachine(st, rkey, input, machineOwner()),
          delete: (rkey) => deleteMachine(st, rkey),
        }
        // Computer records from before they carried the service's proof are proven once (store.ts).
        st.adoptUnsignedControl = !reads.agent(agent)?.controlSigned
        // So are its config, Machines and approval answers (adopted on a later pass, so separately).
        st.adoptUnsignedRecords = !reads.agent(agent)?.recordsSigned
        // Quiet threads load as stubs, page by page (src/store.ts loadBodies): never a whole history at once.
        st.stubQuietOnLoad = opts.stubIdleMs ?? STUB_IDLE_MS
        await st.load()
        if (st.adoptUnsignedControl || st.adoptUnsignedRecords) {
          const fresh = readState()
          if (fresh.agents[agent]) {
            fresh.agents[agent].controlSigned = true
            fresh.agents[agent].recordsSigned = true
            saveState(fresh)
          }
        }
        await importSavedRules(st)
        // Routines that inherited from other Machines get what they inherited written into them, once (src/machines.ts).
        await flattenInherited(st)
          .then((names) => names.length && log(`${agent}: flattened inherited routines: ${names.join(', ')}`))
          .catch((e: any) => log(`${agent}: flattening inherited routines failed: ${e?.message ?? e}`))
        // Threads quiet for a while keep only stubs from the start (a deploy loads every record once).
        stubIdleThreads(st)
        st.onHydrated = (e) => {
          if (e.ms >= 1000) log(`${agent}: read back thread ${e.thread} (${e.records} records${e.paged ? ', paged' : ''}) in ${(e.ms / 1000).toFixed(1)}s`)
          if (e.ms >= 5000) health.request('hydrate', e.ms)
        }
        // Older threads from before auto-titling worked get names once, a little after the load.
        if (!reads.agent(agent)?.titlesBackfilled) setTimeout(() => void backfillTitles(st).catch((e: any) => log(`title backfill ${agent} failed: ${e?.message ?? e}`)), 15_000).unref()
        return st
      })()
      stores.set(agent, s)
      s.then((st) => (stores.get(agent) === s ? loadedStores.set(agent, st) : undefined), () => stores.delete(agent))
    }
    return s
  }

  /** Computers can be added or removed by other requests; re-read them before placing calls. */
  async function refreshRunners(s: Harness) {
    await s.refreshComputers()
  }

  /** A reasoning level from a request: pi's thinking levels; '' or absent is none given. */
  const reasoningOf = (v: unknown): string | undefined => {
    if (v === undefined || v === '') return undefined
    if (typeof v !== 'string' || !REASONING_LEVELS.includes(v)) throw invalid(`reasoning is one of ${REASONING_LEVELS.join(', ')}`)
    return v
  }
  /** Delete an archived thread and everything in it, unless a run is going or picking up there. */
  const deleteArchivedThread = (h: Harness, rkey: string) =>
    withLock(h.entry.name, async () => {
      if (runs.busy(h.entry.name, rkey) || pickingUp.has(runKey(h.entry.name, rkey))) throw new XrpcHttpError(409, 'ThreadBusy', 'stop the run in this thread first')
      await h.deleteThread(rkey)
      await h.retireChatIntent(rkey)
    })
  const requireThread = (s: Harness, thread: unknown) => {
    if (typeof thread !== 'string' || !s.threads.some((t) => t.rkey === thread)) throw invalid(`unknown thread ${thread}`)
    return thread
  }
  const requireComputer = (s: Harness, computer: unknown) => {
    if (computer === undefined || computer === '') return undefined
    try {
      return s.requireComputer(String(computer))
    } catch (e: any) {
      throw new XrpcHttpError(400, 'UnknownComputer', e.message)
    }
  }
  /** A client's session: its computer, and its working directory there (only meaningful with a computer). */
  const sessionOf = (s: Harness, input: { computer?: unknown; cwd?: unknown; contextWindow?: unknown }): SessionOptions => {
    const computer = requireComputer(s, input.computer)
    const cwd = computer && typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : undefined
    const contextWindow = windowOf(input.contextWindow)
    return { computer, ...(cwd ? { cwd } : {}), ...(contextWindow ? { contextWindow } : {}) }
  }
  /** A client's model window (local inference), from a query string or a body. */
  const windowOf = (v: unknown): number | undefined => {
    const n = typeof v === 'string' ? Number(v) : v
    return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : undefined
  }
  /** Who sent a user turn: always the authenticated caller. `via` is the client's own label. */
  const senderOf = (caller: { did: string }, via: unknown): Sender => {
    if (via === undefined || via === null || via === '') return { did: caller.did, via: 'api' }
    if (!isVia(via)) throw invalid('via must be a short lowercase label (letters, digits, ".", "_" or "-"), such as "discord"')
    return { did: caller.did, via }
  }
  const busyThread = (s: Harness, thread: string) => {
    const id = runs.activeId(s.entry.name, thread)
    if (id) throw new XrpcHttpError(409, 'ThreadBusy', `a service-side run (${id}) is active on thread ${thread}`)
    if (s.chatIntent(thread)) throw recoveringThread(thread)
  }

  /** The OAuth client, when sign-in is on. Also how the service acts as a signed-in owner (creating their agents' spaces). */
  let protocol: OAuthProtocol | undefined
  // A self agent acts through its owner's OAuth sign-in (manager.ts agentSession).
  setSelfAgentSessions(async (did) => {
    if (!protocol?.agent) throw new XrpcHttpError(403, 'OwnerUnavailable', "this service can't act as that account without its sign-in")
    try {
      return await protocol.agent(did)
    } catch (e) {
      if (e instanceof LoginError) throw new XrpcHttpError(401, 'OwnerSignInRequired', `${e.message}. The agent that runs as this account can't work until then.`)
      throw e
    }
  })
  /**
   * Whether to offer an owner Run this account as an agent: they signed in with OAuth (the installation
   * owner's account is one this service holds a password for, and runs no self agent).
   */
  const selfAgentOffer = (who: { did: string }) => !!protocol?.agent && who.did !== installOwner(reads.view())
  /** Whether an account runs itself as an agent: its OAuth grant is what the agent works through. */
  const runsAsAgent = (did: string) => Object.values(reads.view().agents).some((a) => a.self && a.agent.did === did)
  // ---- more OAuth access for an agent on its owner's account (src/scope-change.ts) ----

  /** Whether a requestScopes call asks for OAuth access on the owner's account, which the owner grants by signing in again. */
  const asksSignIn = (h: Harness, argumentsJson: string | undefined) => {
    if (!h.entry.self) return false
    try {
      return needsSignIn(requestsOf(JSON.parse(argumentsJson || '{}')))
    } catch {
      return false
    }
  }
  /** Hosts cache the client metadata this long (Bluesky's: 10 minutes), so a newly declared scope works after it. */
  const METADATA_CACHE_MS = 11 * 60_000
  /** Scopes the client metadata declares beyond CLIENT_SCOPE: the ones owners approved. */
  const declaredScopes = () => Object.keys(reads.view().oauthScopes?.declared ?? {})
  /** The scopes besides SELF_AGENT_SCOPE a sign-in as this account asks for: the declared ones it holds, and the ones its owner allowed. */
  async function extraScopesOf(did: string): Promise<string[]> {
    const grant = await protocol?.granted?.(did).catch(() => undefined)
    const known = new Set([...CLIENT_SCOPE.split(' '), ...declaredScopes()])
    const held = grant ? grant.scope.split(' ').filter((x) => known.has(x)) : []
    return [...new Set([...held, ...(reads.view().oauthScopes?.allowed?.[did] ?? [])])]
  }
  /** What a scope change's scopes are (each request of kind oauth-scope). */
  const scopesIn = (change: ScopeChange) => change.requests.filter((r) => r.kind === 'oauth-scope').map((r) => r.scope)

  /**
   * Declare scopes in the client metadata (those it doesn't list yet) and keep them for the account's next sign-in.
   * Returns when the latest of them was first declared (ms), or 0 when none needed declaring.
   */
  /** One change to state.oauthScopes, on disk. */
  const changeOauthScopes = (change: (o: NonNullable<State['oauthScopes']>) => void) => updateState(readState(), (st) => change((st.oauthScopes ??= {})))
  // A deploy that changes what the client metadata lists: its new scopes wait out hosts' cache like runtime ones.
  {
    const o = reads.view().oauthScopes ?? {}
    const copy = { ...(o.client ? { client: [...o.client] } : {}), ...(o.clientAt ? { clientAt: { ...o.clientAt } } : {}) }
    try {
      if (stampClientScopes(copy, CLIENT_SCOPE)) changeOauthScopes((x) => void stampClientScopes(x, CLIENT_SCOPE))
    } catch (e) {
      // A state this process can't write (tests, a read-only start): sign-ins just don't wait for these.
      log(`client scopes not recorded: ${e instanceof Error ? e.message : e}`)
    }
  }

  function keepScopes(did: string, scopes: string[]): number {
    const at = new Date().toISOString()
    let latest = 0
    changeOauthScopes((o) => {
      const declared = (o.declared ??= {})
      for (const x of scopes) {
        if (CLIENT_SCOPE.split(' ').includes(x)) continue
        declared[x] ??= at
        latest = Math.max(latest, Date.parse(declared[x]))
      }
      const allowed = (o.allowed ??= {})
      allowed[did] = [...new Set([...(allowed[did] ?? []), ...scopes])]
    })
    return latest
  }

  /**
   * The owner said yes to a scope change for an agent on their account: declare its scopes in the client metadata and keep
   * them for the account's next sign-in. Returns the Settings link where the owner signs in again, and when that works
   * (hosts cache the metadata, so a scope declared just now waits a few minutes).
   */
  function allowScopeChange(agent: string, change: ScopeChange, o: { thread?: string } = {}): { link: string; readyAt?: string } {
    const entry = reads.requireAgent(agent)
    if (!entry.self) throw invalid(`${entry.agent.handle} signs in with its own password and has every permission`)
    const scopes = scopesIn(change)
    const latest = keepScopes(entry.agent.did, scopes)
    resumeAfterSignIn(entry.agent.did, { agent, scopes, ...(o.thread ? { thread: o.thread } : {}), what: change.requests.map(describeRequest).join(', ') })
    log(`${agent}: owner allowed ${scopes.join(' ')} (${change.reason})`)
    const readyAt = latest && latest + METADATA_CACHE_MS > Date.now() ? new Date(latest + METADATA_CACHE_MS).toISOString() : undefined
    return { link: scopeSignInUrl(agent), ...(readyAt ? { readyAt } : {}) }
  }

  /** Access the owner allowed for agents on their account that no sign-in has granted yet, in words: one Inbox card per agent. */
  async function pendingSignIns(owner: string): Promise<PendingSignIn[]> {
    const out: PendingSignIn[] = []
    for (const a of Object.values(reads.view().agents)) {
      if (a.owner !== owner || !a.self) continue
      const allowed = reads.view().oauthScopes?.allowed?.[a.agent.did] ?? []
      if (!allowed.length) continue
      const grant = await protocol?.granted?.(a.agent.did).catch(() => undefined)
      if (!grant) continue
      const missing = expandScopes(allowed).filter((x) => !grantCovers(grant.scope, x, a.agent.did))
      if (missing.length) out.push({ agent: a.name, askName: a.agent.handle, permissions: permissionLabels(missing, (x) => extraScope(x)?.says) })
    }
    return out
  }

  /**
   * After the owner approved a scope change (an agent's requestScopes call, or one server code raised): the sign-in page
   * that grants it, when the agent's account lacks some of it. Undefined for anything else.
   */
  async function signInAfter(h: Harness, requestUri: string): Promise<string | undefined> {
    if (!h.entry.self) return undefined
    const asked = h.approvalRequest(requestUri.slice(requestUri.lastIndexOf('/') + 1))
    if (!asked || asked.uri !== requestUri || (asked.value.tool !== REQUEST_SCOPES && !asked.value.scopeChange)) return undefined
    const change = asked.value.scopeChange ?? (await checkScopeChange(JSON.parse(asked.value.arguments || '{}'), (nsid) => lexiconPublished(nsid, reads.view().pds)).catch(() => undefined))
    if (!change || !(await scopesToSignIn(h, change)).length) return undefined
    return `${agentBase(h.entry.name)}/access/sign-in?request=${encodeURIComponent(requestUri)}`
  }

  /** Where the owner signs in again as the agent's account to grant what they allowed (scopeSignInRoute). */
  const scopeSignInUrl = (agent: string, request?: string) => `${serviceOrigin()}${agentBase(agent)}/access/sign-in${request ? `?request=${encodeURIComponent(request)}` : ''}`

  /** Remember what to do once a sign-in as `did` grants `scopes`: one entry per thread or Space request. */
  function resumeAfterSignIn(did: string, e: { agent: string; scopes: string[]; thread?: string; space?: string; what: string }) {
    changeOauthScopes((o) => {
      const r = (o.resume ??= {})
      const list = (r[did] ?? []).filter((x) => !(x.agent === e.agent && x.thread === e.thread && x.space === e.space))
      r[did] = [...list, e].slice(-20)
    })
  }

  /** Whether a grant covers a scope: the same string, or the same service's whole-service scope (EXTRA_SCOPES). */
  /**
   * Whether a grant holds one scope: the same string, or for a service's rpc scope, the host's own form of it. Each of a
   * service's scopes counts on its own (Colibri's AppView scope doesn't cover posting into its channels). `did` is the
   * account the grant is for: hosts write a space: scope's `self` authority out as it.
   */
  const grantCovers = (granted: string, scope: string, did: string) => {
    const held = granted.split(' ')
    // A space: scope by what it allows: the host may grant it in another form (src/scope-cover.ts).
    if (grantCoversScope(granted, scope, did)) return true
    const e = extraScope(scope)
    return !!e && scope === e.scope && held.some((x) => x.startsWith('rpc:*?') && extraScope(x)?.id === e.id)
  }
  /** Scopes with each declared service's scope (by any of its scopes, or a method of it) expanded to all of that service's. */
  const expandScopes = (xs: readonly string[]) => [...new Set(xs.flatMap((x) => {
    const e = extraScope(x)
    return e ? scopesOfExtra(e) : [x]
  }))]

  /**
   * The scopes approving a scope change asks the agent's account to grant, beyond what its sign-in holds: its oauth-scope
   * requests, and Colibri's when it asks to join a Colibri Space. Empty for an agent with a password, or when nothing is missing.
   */
  async function scopesToSignIn(h: Harness, change: ScopeChange): Promise<string[]> {
    if (!h.entry.self) return []
    const want = expandScopes([...scopesIn(change), ...(change.requests.some((r) => r.kind === 'space' && spaceHostOf(r.space) === 'colibri') ? [COLIBRI_APPVIEW_SCOPE] : [])])
    const granted = (await protocol?.granted?.(h.entry.agent.did).catch(() => undefined))?.scope ?? ''
    return want.filter((x) => !grantCovers(granted, x, h.entry.agent.did))
  }

  /**
   * A sign-in as an account came back with `scope`: tell each thread waiting on it, and try again each Colibri join that
   * waited, once what it needed is granted (resumeAfterSignIn).
   */
  async function resumeGranted(did: string, scope: string | undefined) {
    if (scope === undefined) return
    const waiting = reads.view().oauthScopes?.resume?.[did] ?? []
    const ready = waiting.filter((e) => expandScopes(e.scopes).every((x) => grantCovers(scope, x, did)))
    if (!ready.length) return
    changeOauthScopes((o) => {
      const r = o.resume
      if (r?.[did]) r[did] = r[did].filter((e) => !ready.includes(e) && !ready.some((x) => x.agent === e.agent && x.thread === e.thread && x.space === e.space))
    })
    for (const e of ready) {
      if (!reads.agent(e.agent)) continue
      const h = await store(e.agent, null)
      if (e.space) {
        void retryColibriJoin(h, e.space).catch((err: unknown) => log(`${e.agent}: Colibri join not tried again: ${err instanceof Error ? err.message : String(err)}`))
        continue
      }
      log(`${e.agent}: sign-in granted ${e.what}${e.thread ? `; telling ${e.thread}` : ''}`)
      if (e.thread) void tellRequester(h, { thread: e.thread }, `Your owner signed in again and allowed it: ${e.what}. Try again what needed it.`)
    }
  }

  /**
   * Ask the owner for more OAuth access for an agent on their account, from server code (the agent's own way is its
   * ai.languid.auth.requestScopes method): an Inbox question with no run waiting. Allowing it does what the method's
   * approval does (allowScopeChange). `call` is the record it's about (a tool call, a Space invite); the agent's config
   * record otherwise. Returns the request's URI. Throws on a change a sign-in couldn't ask for (scope-check.ts).
   */
  async function raiseScopeChange(h: Harness, input: unknown, o: { thread?: string; call?: { uri: string; cid: string } } = {}): Promise<string> {
    const change = await checkScopeChange(input, (nsid) => lexiconPublished(nsid, reads.view().pds))
    if (change.requests.some((r) => r.kind === 'mcp-server')) throw invalid('an MCP server is one the agent asks for')
    if (!h.entry.self && !onlySpaces(change.requests)) throw invalid(`${h.entry.agent.handle} signs in with its own password and has every OAuth permission`)
    const config = h.configRecord()
    const call = o.call ?? (config ? { uri: config.uri, cid: config.cid } : undefined)
    if (!call) throw invalid('nothing to tie the request to')
    const request = await h.writeApprovalRequest({
      thread: o.thread ?? '',
      call,
      tool: REQUEST_SCOPES,
      arguments: JSON.stringify({ ...change, summary: change.requests.map(describeRequest) }),
      intention: onlySpaces(change.requests) ? 'ask to join a Space' : `ask for more access on ${h.entry.agent.handle}`,
      scopeChange: change,
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      createdAt: new Date().toISOString(),
    })
    log(`${h.entry.name}: asked the owner for ${change.requests.map(requestText).join(' ')} (${request.uri})`)
    return request.uri
  }

  /** Whether an account lives on another PDS than Languid's (cameron.stream on Bluesky's), by its DID document; kept an hour. */
  const outsideSeen = new Map<string, { outside: boolean; at: number }>()
  async function onOtherPds(did: string): Promise<boolean> {
    const seen = outsideSeen.get(did)
    if (seen && Date.now() - seen.at < 3_600_000) return seen.outside
    const pds = reads.view().pds
    const outside = (await resolveRepo(did, pds, AbortSignal.timeout(5000))).pds !== new URL(pds).origin
    if (outsideSeen.size > 5000) outsideSeen.clear()
    outsideSeen.set(did, { outside, at: Date.now() })
    return outside
  }

  /** Where new owners stop (src/funnel.ts): kept in the ops space. */
  const funnel = new Funnel(() => opsSpace.open(), log, (e) => {
    const a = funnelAnalytics(e)
    if (a) analytics.track(a.type, e.owner, a.props)
  })
  /** Record that an invited owner reached a step. Only owners who signed up with an invite are counted. */
  function funnelStep(step: FunnelStep, did: string | undefined, extra: { detail?: string; at?: string; when?: (mine: FunnelEvent[]) => boolean } = {}) {
    const state = reads.view()
    const o = did ? state.owners?.[did] : undefined
    if (!o || o.test || !state.owner) return
    void funnel.record(step, did!, { handle: o.handle, ...extra, ...(extra.detail ? { detail: scrub(extra.detail, 300) } : {}) })
  }
  /** A failure's reason for the funnel: its error code and message, scrubbed and short. */
  const failureText = (e: unknown) => {
    const err = e as any
    const message = String(err?.message ?? err ?? 'failed')
    return scrub(err instanceof XrpcHttpError ? `${err.error}: ${message}` : message, 300)
  }
  /** Only until the owner has reached `step`: failures on the way to it. */
  const until = (step: FunnelStep) => (mine: FunnelEvent[]) => !mine.some((e) => e.step === step)

  /**
   * Sign-ins from before the funnel recorded them: an owner with no `signed-in` step whose earliest
   * kept web or CLI session says when, gets one, backdated, marked `backfill`. Once per boot; a
   * second pass finds nothing to write.
   */
  async function backfillSignIns() {
    const events = await funnel.list()
    const state = reads.view()
    for (const [did, o] of Object.entries(state.owners ?? {})) {
      if (events.some((e) => e.owner === did && e.step === 'signed-in')) continue
      const first = firstSessionOf(state, did)
      if (first) await funnel.record('signed-in', did, { handle: o.handle, detail: 'backfill', at: first })
    }
  }

  /** Owners who turned on Share usage with Languid: their visits and browser errors are kept. Off unless they do. */
  const sharesUsage = (did: string) => reads.preferences(did)?.telemetry === true
  /** Daily visits (src/visits.ts), written with the ops events. */
  const visits = new Visits(log)
  ops.alsoFlush((repo) => visits.flush(repo))
  /** Browser error reports per session in the last minute, for the limit of ten. */
  const clientErrorTimes = new Map<string, number[]>()

  /** When an owner last used the service: written to state at most every five minutes each. */
  const lastSeenWritten = new Map<string, number>()
  function sawOwner(did: string) {
    // Their pages read their agents' records from memory (the sidebar's Inbox count and threads, Home):
    // start loading any that the sweep left out of memory, so the pages after this one have them.
    for (const name of reads.agentNamesOf(did)) if (!stores.has(name)) void store(name, null).catch(() => undefined)
    const t = Date.now()
    if (t - (lastSeenWritten.get(did) ?? 0) < LAST_SEEN_EVERY_MS) return
    lastSeenWritten.set(did, t)
    try {
      const st = readState()
      const o = st.owners?.[did]
      if (!o) return
      o.lastSeenAt = new Date(t).toISOString()
      saveState(st)
    } catch (e: any) {
      log(`last seen for ${did} not saved: ${e?.message ?? e}`)
    }
  }
  /** An invited owner by handle (as typed at sign-in) or DID. */
  const ownerByHandle = (handle: string) => {
    const h = handle.trim().replace(/^@/, '').toLowerCase()
    if (!h) return undefined
    const owners = reads.view().owners ?? {}
    return owners[h] ? h : Object.keys(owners).find((did) => owners[did].handle.toLowerCase() === h)
  }

  /**
   * An owner, to write as: the installation owner with the password this installation holds, anyone
   * else through their OAuth session. Evals are written this way, as is the authority over scratch spaces.
   */
  /**
   * One-time cleanup of the trial scratch spaces an agent's earlier evals left on its owner's PDS (2026-12-10: no sign-in
   * could delete one before db2f1ca). Lists what it finds, deletes it with the owner's own in-process sign-in, then
   * checks each is gone. Does nothing until the owner's sign-in allows manage=delete, and runs once per agent.
   */
  async function cleanupTrialSpaces(name: string) {
    const entry = reads.view().agents[name]
    if (!entry || reads.view().trialCleanupDone?.[name]) return
    const evals = await import('./evals.ts')
    // v771-v794 kept `space:…?manage=delete` for the next sign-in, which also means every default action ("read"
    // included), so no grant covered it and its Inbox card would never go: the narrow TRIAL_DELETE_SCOPE replaces it.
    const stale = `space:${NSID.spaceAgent}?manage=delete`
    if (reads.view().oauthScopes?.allowed?.[entry.owner]?.includes(stale)) changeOauthScopes((o) => {
      if (o.allowed?.[entry.owner]) o.allowed[entry.owner] = o.allowed[entry.owner].filter((x) => x !== stale)
    })
    const granted = (
      await protocol?.granted?.(entry.owner).catch((e) => {
        log(`trial cleanup: ${name}: couldn't read the owner's sign-in: ${e?.message ?? e}`)
        return undefined
      })
    )?.scope
    if (entry.owner !== reads.view().owner?.did && !(granted && grantCovers(granted, evals.TRIAL_DELETE_SCOPE, entry.owner))) {
      keepScopes(entry.owner, [evals.TRIAL_DELETE_SCOPE])
      log(`trial cleanup: ${name}: the owner's sign-in doesn't allow deleting spaces yet; waiting for a sign-in (granted agent-space scopes: ${granted === undefined ? 'no sign-in found' : granted.split(' ').filter((x) => x.startsWith(`space:${NSID.spaceAgent}`)).join(' ') || 'none'})`)
      return
    }
    const owner = await ownerActor(entry.owner)
    const h = await store(name, entry.owner)
    const cases = await evals.gateCases({ owner, agent: h.session }, h.entry).catch(() => [])
    const state = readState()
    const agentCall = { did: entry.agent.did, call: h.session.call.bind(h.session) }
    // What an earlier, cut-off scan found goes first.
    const earlier = state.leftoverTrials?.[entry.owner] ?? []
    if (earlier.length) {
      const gone = await evals.removeLeftoverTrials(state, owner, agentCall)
      log(`trial cleanup: ${name}: deleted ${gone.length} of ${earlier.length} found by an earlier scan${gone.length ? `: ${gone.map((x) => x.split('/').pop()).join(', ')}` : ''}`)
    }
    const found = await evals.findLeftoverTrials(owner, h.entry, cases, {
      log: (x) => log(`trial cleanup: ${name}: ${x}`),
      // Kept as found, so a restart part-way keeps what was found.
      onFound: (space) => evals.keepLeftovers(state, entry.owner, [space]),
    })
    log(`trial cleanup: ${name}: ${found.length} leftover trial space(s)${found.length ? `: ${found.map((x) => x.split('/').pop()).join(', ')}` : ''}`)
    if (found.length) {
      evals.keepLeftovers(state, entry.owner, found)
      const gone = await evals.removeLeftoverTrials(state, owner, agentCall)
      const still: string[] = []
      for (const space of found) {
        const there = await owner.call('com.atproto.space.getSpace', { params: { space } }).then(() => true, () => false)
        if (there) still.push(space)
      }
      log(`trial cleanup: ${name}: deleted ${gone.length}, confirmed gone ${found.length - still.length}${still.length ? `, still there: ${still.map((x) => x.split('/').pop()).join(', ')}` : ''}`)
      if (still.length) return
    }
    updateState(state, (s) => void ((s.trialCleanupDone ??= {})[name] = new Date().toISOString()))
  }

  async function ownerActor(did: string): Promise<Actor> {
    const state = reads.view()
    if (state.owner && did === state.owner.did) return installationAuthority(state)
    if (!protocol) throw new XrpcHttpError(403, 'OwnerUnavailable', "this service can't act for that owner without sign-in")
    return { did, call: await protocol.act(did) }
  }

  /**
   * Send a message into a thread and see it answered inside the service: the agent works on its own
   * (model calls, tools, records) while the caller polls getRun. The message is a record before this
   * returns. Each thread has one run at a time, and an agent's threads run at the same time: if the
   * thread already has a run, that run answers the message too, and the caller follows it from
   * `since` (accepted: "queued"). A message sent again with the same clientMessageId isn't recorded
   * twice (accepted: "duplicate"). `approval` says what happens to computer tool calls that change
   * things in a new run; a queued message goes by the run it joins. See ApprovalMode.
   */
  function validateImages(images: unknown) {
    if (!Array.isArray(images)) throw invalid('images must be a list')
    if (images.length > MAX_IMAGES) throw invalid(`at most ${MAX_IMAGES} images a message`)
    for (const i of images) {
      if (!i || typeof i.data !== 'string' || typeof i.mimeType !== 'string') throw invalid('each image is { data, mimeType }')
      if (!IMAGE_TYPES.has(i.mimeType)) throw invalid(`images must be PNG, JPEG, GIF or WebP, not ${i.mimeType}`)
      if (Buffer.byteLength(i.data, 'base64') > MAX_IMAGE_BYTES) throw invalid(`an image is at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB`)
    }
  }

  /** startRunNow, noting a failure in the funnel when an owner's first message doesn't go through. */
  /** Whether a run in `th` follows someone outside (src/thread-origin.ts): a turn already in it, or the one starting it. */
  function outsideTurns(h: AgentStore, th: string, from?: Sender): boolean {
    const o = { owner: h.entry.owner, self: h.entry.agent.did }
    const next = from ? [{ value: { thread: th, role: 'user', author: from.did, via: from.via, guest: from.guest } }] : []
    return outsideThread([...h.messages, ...next], th, o)
  }

  async function startRun(...args: Parameters<typeof startRunNow>): ReturnType<typeof startRunNow> {
    try {
      return await startRunNow(...args)
    } catch (e) {
      if (!args[1].from) funnelStep('first-chat-failed', args[0].did, { detail: failureText(e), when: until('first-chat') })
      throw e
    }
  }

  async function startRunNow(
    caller: Caller,
    input: { agent: unknown; prompt: unknown; thread?: unknown; continue?: unknown; computer?: unknown; cwd?: unknown; via?: unknown; place?: string; guest?: string; clientMessageId?: unknown; images?: { data: string; mimeType: string }[]; model?: { provider: string; id: string; reasoning?: string }; from?: Sender; stream?: () => void; queue?: boolean; task?: string },
    approval: ApprovalMode,
  ): Promise<{ run: string; thread: string; accepted: 'started' | 'queued' | 'duplicate'; since: number; message: string; queued?: string }> {
    const { agent, prompt, thread, continue: latest, computer, cwd, via, clientMessageId, images = [], model: picked } = input
    validateImages(images)
    const h = await store(agent, caller.did)
    const name = h.entry.name
    if (typeof prompt !== 'string' || (!prompt.trim() && !images.length)) throw invalid('prompt is required')
    if (thread !== undefined && latest) throw invalid('pass thread or continue, not both')
    if (clientMessageId !== undefined && (typeof clientMessageId !== 'string' || !clientMessageId || clientMessageId.length > 128)) {
      throw invalid('clientMessageId must be a string of 1 to 128 characters')
    }
    const text = prompt.trim()
    await refreshRunners(h)
    // A message from an agent (a task's job, a task's result, another agent's message) names its own author; the caller is the owner who pays.
    const runSession = { ...sessionOf(h, { computer, cwd }), from: input.from ?? { ...senderOf(caller, via), ...(input.place ? { place: input.place } : {}), ...(input.guest ? { guest: input.guest } : {}) } }
    let th: string | undefined = latest ? h.latestThread()?.rkey : thread === undefined ? undefined : requireThread(h, thread)

    // The same message again (a retry, a redelivered event): point at it rather than record it twice.
    const keyed = clientMessageId ? `${name}\u0000${caller.did}\u0000${clientMessageId}` : undefined
    const duplicate = () => {
      if (!keyed) return
      const seen = h.findClientMessage(caller.did, clientMessageId as string)
      if (seen) {
        const same = seen.value.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n') === text && (th === undefined || seen.value.thread === th)
        if (!same) throw new XrpcHttpError(409, 'ClientMessageConflict', `clientMessageId ${clientMessageId} was already used for a different message`)
        const active = runs.activeFor(name, seen.value.thread)
        return { run: active?.id ?? '', thread: seen.value.thread, accepted: 'duplicate' as const, since: active?.events.length ?? 0, message: seen.uri }
      }
    }
    // A resent message is compared with the first one's text: its thread's records whole first.
    const prior = keyed ? h.findClientMessage(caller.did, clientMessageId as string) : undefined
    if (prior) await h.hydrate(prior.value.thread)
    const seen = duplicate()
    if (seen) return seen

    let model
    try {
      model = picked ? h.models.getModel(picked.provider as any, picked.id) ?? h.model(th) : h.model(th)
    } catch (e: any) {
      throw new XrpcHttpError(400, 'ModelUnavailable', e.message)
    }
    const auth = await h.models.getAuth(model.provider as any).catch(() => undefined)
    if (!auth) throw new XrpcHttpError(400, 'NoCredentials', `no credentials for ${model.provider} on the service host`)
    const refusal = budgetRefusal(reads.view(), caller.did, model, ownerFunded(caller.did, model))
    if (refusal) throw new XrpcHttpError(402, 'BudgetExhausted', refusal)
    const paused = pausedRefusal(h.entry)
    if (paused) throw new XrpcHttpError(402, 'FamiliarPaused', paused)

    if (keyed && !sending.claim(keyed)) throw new XrpcHttpError(409, 'ClientMessageConflict', `a message with clientMessageId ${clientMessageId} is being sent`)
    try {
      return await withLock(name, async () => {
        const seen = duplicate()
        if (seen) return seen
        if (threadState.stopping) throw new XrpcHttpError(503, 'ShuttingDown', 'the service is restarting')
        if (th) requireThread(h, th)
        const key = th ? runKey(name, th) : undefined
        const active = th ? runs.activeFor(name, th) : undefined
        if (th && ((!active && h.chatIntent(th)) || active?.stopped)) throw recoveringThread(th)
        // A message never joins a run that lets more run unasked than its sender may (an app's or an MCP
        // client's message into a chat on Allow all).
        const activeMode = active ? runs.controls(active.id)?.mode?.() : undefined
        if (activeMode && APPROVAL_RANK[activeMode] > APPROVAL_RANK[approval]) {
          throw new XrpcHttpError(409, 'ThreadBusy', 'this thread is running with more permissions than this request has; try again when it finishes')
        }
        if (th && key && input.queue && active) {
          const id = crypto.randomUUID()
          if (!queues.add(key, { id, text, images, from: runSession.from })) throw new XrpcHttpError(429, 'QueueFull', `at most ${queues.max} queued messages a thread`)
          return { run: active.id, thread: th, accepted: 'queued', since: active.events.length, message: '', queued: id }
        }

        // Reserve before writing. An existing run cannot give up the thread mid-acceptance:
        // the final check and intent retirement also hold this lock.
        const end = input.stream ?? (active ? undefined : limiter ? limiter.startStream(caller.did) : () => {})
        if (end === false) throw new XrpcHttpError(429, 'TooManyRuns', 'too many runs going at once for this owner; wait for one to finish')
        try {
          th ??= (await h.newThread(`${via === 'web' ? 'chat' : 'run'} ${new Date().toISOString().slice(0, 16)}`)).rkey
          const thread = h.threads.find((t) => t.rkey === th)!.value
          // A thread someone outside writes in (src/thread-origin.ts) never runs on Allow all: Auto instead.
          if (outsideTurns(h, th, runSession.from)) approval = outsideApproval(approval)
          const had = thread.model
          if (picked && (had?.id !== picked.id || had?.provider !== picked.provider || had?.reasoning !== picked.reasoning)) await h.setThreadModel(th, picked)
          const content = images.length ? [{ type: 'text' as const, text }, ...images.map((i) => ({ type: 'image' as const, data: i.data, mimeType: i.mimeType }))] : text
          const chat = !active && !input.task && !thread.ephemeral && threadDriver(h, th) === 'chat'
            ? { approval, from: runSession.from, ...(runSession.computer ? { computer: runSession.computer } : {}), ...(runSession.cwd ? { cwd: runSession.cwd } : {}) }
            : undefined
          const sent = await h.persistUser(th, { role: 'user', content, timestamp: Date.now() }, runSession.from, clientMessageId as string | undefined, { task: input.task, chat })
          if (active) {
            end?.()
            if (!input.from) funnelStep('first-chat', caller.did, { detail: typeof via === 'string' ? via : 'cli' })
            return { run: active.id, thread: th, accepted: 'queued', since: active.events.length, message: sent.uri }
          }
          const title = autoTitle(h, caller.did, th, text)
          const run = launchRun(h, caller, th, { model, auth, approval, via, runSession, release: end!, computer, durable: !!chat, ...(title ? { title } : {}) })
          if (!input.from) funnelStep('first-chat', caller.did, { detail: typeof via === 'string' ? via : 'cli' })
          return { run: run.id, thread: th, accepted: 'started', since: 0, message: sent.uri }
        } catch (e) {
          end?.()
          throw e
        }
      })
    } finally {
      if (keyed) sending.release(keyed)
    }
  }

  /**
   * Name a new thread while its first message is answered (src/auto-title.ts): undefined unless the
   * thread has no name, this is its first message, and the owner hasn't turned auto-titling off.
   * The name is written only if the thread still has none by then, so it never replaces one the
   * owner or the agent gave it. The promise never rejects.
   */
  function autoTitle(h: Harness, owner: string, th: string, text: string): Promise<void> | undefined {
    const thread = h.threads.find((t) => t.rkey === th)
    if (!thread || thread.value.named || thread.value.ephemeral || !text) return undefined
    if (reads.preferences(owner)?.autoTitle === false) return undefined
    if (h.messages.filter((m) => m.value.thread === th && m.value.role === 'user').length !== 1) return undefined
    const name = h.entry.name
    return withSource('title', () => suggestTitle(h.models, text, { onMiss: (why) => log(`auto-titling ${name}/${th} got nothing: ${why}`) }))
      .then(async (title) => {
        if (!title) return
        const rec = await withLock(name, () => h.exclusive(() => h.autoTitleThread(th, title)))
        if (rec) log(`auto-titled ${name}/${th}`)
      })
      .catch((e: any) => log(`auto-titling ${name}/${th} failed: ${e?.message ?? e}`))
  }

  /**
   * Name an agent's existing unnamed threads once (auto-title.ts backfillCandidates): one call at a
   * time, in the background, on the owner's credit like auto-titling. It stops at the first failure
   * (no credit or key) and tries again the next time the agent loads; once it gets through, the agent
   * is marked done and it never runs again.
   */
  async function backfillTitles(h: Harness) {
    const name = h.entry.name
    if (reads.agent(name)?.titlesBackfilled) return
    if (reads.preferences(h.entry.owner ?? reads.installOwner() ?? '')?.autoTitle === false) return
    const automated = new Set(h.recordsOf<Wakeup>(NSID.wakeup).map((r) => r.value.thread))
    const todo = backfillCandidates(h.threads, h.messages, automated)
    let titled = 0
    for (const c of todo) {
      if (stores.get(name) === undefined) return
      let why: string | undefined
      const title = await withSource('backfill', () => suggestTitle(h.models, c.message, { reply: c.reply, onMiss: (r) => (why = r) }))
      if (!title) {
        if (why) {
          log(`title backfill ${name} stopped at ${c.thread}: ${why}`)
          return
        }
        continue
      }
      const rec = await withLock(name, () => h.exclusive(() => h.autoTitleThread(c.thread, title)))
      if (rec) titled++
    }
    const fresh = readState()
    if (fresh.agents[name]) {
      fresh.agents[name].titlesBackfilled = true
      saveState(fresh)
    }
    log(`title backfill ${name}: ${titled} of ${todo.length} threads titled`)
  }

  /** Write a run's record in the background; one that can't be written is logged and dropped. */
  // Grading replies against evals (src/grading.ts): with the agent's evals.grade on, each reply a run finishes is
  // read after the run by a decision-model judge, one at a time in the background, never in the run's path. Each waits
  // for CPU room (cpu-room.ts); the judge is an outside API, so the host only sends the request. Capped per agent per
  // UTC day, skipped when the owner has no credit.
  // The queue is kept in a file (grade-queue.json) as it changes, so a restart grades what was waiting instead of
  // dropping it (Cameron, 2026-12-10: everything robust to any restart). A reply is taken off only once graded.
  const GRADE_QUEUE_FILE = path.join(home(), 'grade-queue.json')
  const gradeQueue: { name: string; owner: string; thread: string; via?: string; startedAt: string; finishedAt: string }[] = (() => {
    try {
      const had = JSON.parse(fs.readFileSync(GRADE_QUEUE_FILE, 'utf8'))
      return Array.isArray(had) ? had.slice(0, 100) : []
    } catch {
      return []
    }
  })()
  const keepGradeQueue = () => void writeFileAtomicQuiet(GRADE_QUEUE_FILE, JSON.stringify(gradeQueue))
  const gradeSpent = new Map<string, { day: string; usd: number }>()
  const gradeQuestionsCache = new Map<string, { at: number; questions: import('./episode-checks.ts').Criterion[] }>()
  let grading = false
  const queueGrade = (h: Harness, rec: RunRecord) => {
    if (!h.config.evals?.grade || rec.status !== 'done' || rec.kind === 'helper') return
    if (gradeQueue.length >= 100) return log(`grading: queue full; ${h.entry.name}'s reply in ${rec.thread} isn't graded`)
    gradeQueue.push({ name: h.entry.name, owner: h.entry.owner, thread: rec.thread, ...(rec.via ? { via: rec.via } : {}), startedAt: rec.startedAt, finishedAt: rec.finishedAt })
    keepGradeQueue()
    if (!grading) void drainGrades()
  }
  const drainGrades = async () => {
    grading = true
    try {
      for (let job = gradeQueue[0]; job; job = gradeQueue[0]) {
        try {
          await gradeOne(job)
        } catch (e) {
          log(`grading: ${job.name}'s reply in ${job.thread} not graded: ${e instanceof Error ? e.message : e}`)
        }
        gradeQueue.shift()
        keepGradeQueue()
      }
    } finally {
      grading = false
    }
  }
  /** The evals an agent's replies are graded on (its owner's and held-out judge checks), kept 10 minutes. */
  const gradeQuestionsOf = async (h: Harness) => {
    const had = gradeQuestionsCache.get(h.entry.name)
    if (had && Date.now() - had.at < 10 * 60_000) return had.questions
    const [g, evals] = await Promise.all([import('./grading.ts'), import('./evals.ts')])
    const cases = await evals.gateCases({ owner: await ownerActor(h.entry.owner), agent: h.session }, h.entry)
    const questions = g.gradeQuestions(cases.flatMap((c) => c.value.steps.flatMap((st) => (st.checks ?? []).flatMap((k) => (k.grader?.$type?.endsWith('#judgeCheck') && typeof k.grader.rubric === 'string' ? [{ id: k.id, ...(k.description ? { description: k.description } : {}), rubric: k.grader.rubric as string }] : [])))))
    gradeQuestionsCache.set(h.entry.name, { at: Date.now(), questions })
    return questions
  }
  /** Turn grading on or off for an agent; either answer means the owner was asked. */
  const setGrading = async (h: Harness, on: boolean) => {
    const { grade: _g, gradeAsked: _a, ...rest } = h.config.evals ?? {}
    await withLock(h.entry.name, () => h.updateConfig({ evals: { ...rest, ...(on ? { grade: true } : {}), gradeAsked: true } }))
    gradeQuestionsCache.delete(h.entry.name)
  }
  /** The Evals page's grading: the switch, the one-time question once there are evals, and the summary. */
  const gradingView = async (h: Harness, cases: import('./evals.ts').CaseRef[]): Promise<import('./eval-page.ts').GradingView> => {
    const g = await import('./grading.ts')
    const on = !!h.config.evals?.grade
    const cap = h.config.evals?.gradeDailyCents !== undefined ? h.config.evals.gradeDailyCents / 100 : g.GRADE_DAILY_USD
    const rubrics = cases.filter((c) => c.author !== 'agent').flatMap((c) => c.value.steps.flatMap((st) => (st.checks ?? []).flatMap((k) => (k.grader?.$type?.endsWith('#judgeCheck') && typeof k.grader.rubric === 'string' ? [{ id: k.id, rubric: k.grader.rubric as string }] : []))))
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
    const replies = h.messages.filter((m) => m.value.role === 'assistant' && m.value.createdAt >= weekAgo).length
    const ask = !on && !h.config.evals?.gradeAsked && rubrics.length > 0
    const grades = on ? await gradesOf(h).catch((e: unknown) => (log(`grading: ${h.entry.name}'s grades: ${e instanceof Error ? e.message : e}`), [])) : []
    return {
      on,
      capPerDay: cap,
      ...(ask ? { ask: { costPerDay: g.costPerDay(replies, g.gradeQuestions(rubrics), cap) } } : {}),
      ...(grades.length ? { summary: g.summarize(grades) } : {}),
      threadHref: (thread) => `${agentBase(h.entry.name)}?thread=${encodeURIComponent(thread)}`,
    }
  }
  /** Read an agent's grades from the last 30 days, newest last. */
  const gradesOf = async (h: Harness) => {
    const g = await import('./grading.ts')
    const recs = await new SpaceRepo(h.session, h.entry.space).listFrom<import('./grading.ts').Grade>(NSID.evalGrade, g.tidAt(Date.now() - 30 * 86_400_000)).catch((e: unknown) => {
      if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.error === 'SpaceNotFound')) return []
      throw e
    })
    return recs.map((r) => r.value)
  }
  const gradeOne = async (job: (typeof gradeQueue)[number]) => {
    const { cpuRoom } = await import('./cpu-room.ts')
    await cpuRoom()
    const h = loadedStores.get(job.name) ?? (await store(job.name, job.owner))
    if (!h.config.evals?.grade) return
    const { decisionJudge, decisionUsable } = await import('./decision-judge.ts')
    const { AUTO_MODEL } = await import('./auto-approve.ts')
    // Decision models only (Cameron, 2026-12-10): pennies per thousand replies. No credit, no grading.
    if (!decisionUsable(reads.view(), job.owner)) return
    const judge = decisionJudge(job.owner, job.name)
    if (!judge) return
    const g = await import('./grading.ts')
    const questions = await gradeQuestionsOf(h)
    if (!questions.length) return
    const turn = g.turnText(h, job.thread, job)
    if (!turn.reply) return
    const day = new Date().toISOString().slice(0, 10)
    const spent = gradeSpent.get(job.name)?.day === day ? gradeSpent.get(job.name)!.usd : 0
    const cost = g.gradeCost(turn.text, questions)
    const cap = h.config.evals?.gradeDailyCents !== undefined ? h.config.evals.gradeDailyCents / 100 : g.GRADE_DAILY_USD
    if (spent + cost > cap) return log(`grading: ${job.name} reached its daily cap ($${spent.toFixed(4)})`)
    gradeSpent.set(job.name, { day, usd: spent + cost })
    const answers = await judge.askAll(questions.map((q) => q.question), turn.text)
    const results = questions.flatMap((q, i) => (answers[i] === 'yes' || answers[i] === 'no' ? [{ check: q.name, title: q.title ?? q.name, passed: answers[i] === 'yes' }] : []))
    if (!results.length) return
    const failed = results.filter((r) => !r.passed).length
    const grade: import('./grading.ts').Grade = {
      message: turn.reply.uri,
      thread: job.thread,
      ...(job.via ? { via: job.via } : {}),
      results,
      passed: results.length - failed,
      failed,
      judge: AUTO_MODEL,
      ...(failed ? { source: 'graded-reply' as const } : {}),
      createdAt: new Date().toISOString(),
    }
    // Keyed by the reply's finish time: a reply graded again after a restart replaces its grade, never adds a second.
    const { tidAt } = await import('./grading.ts')
    await new SpaceRepo(h.session, h.entry.space).put(NSID.evalGrade, tidAt(Date.parse(job.finishedAt) || Date.now()), { $type: NSID.evalGrade, ...grade } as unknown as Record<string, unknown>)
    log(`grading: ${job.name}'s reply in ${job.thread}: ${grade.passed} of ${results.length} evals`)
  }

  function writeRunRecord(h: Harness, rec: RunRecord, tally?: RunTally) {
    void h.writeRun(rec).catch((e: any) => log(`${h.entry.name}: run record for ${rec.thread} not written: ${e?.message ?? e}`))
    meterRunEnd(h, rec, tally)
    queueGrade(h, rec)
    // A run that says a lot outside Languid may be looping: visible in the ops log, never stopped for it.
    if ((rec.sends ?? 0) > MANY_SENDS) ops.event({ level: 'warn', kind: 'sends', subject: h.entry.name, message: `${h.entry.name} sent ${rec.sends} times in one ${rec.kind} run (thread ${rec.thread}, ${rec.toolCalls} tool calls, ${rec.model})` })
  }

  /** Count a run that ended to its agent's runtime (meter.ts), and sample what the agent stores once a day while it's loaded. */
  function meterRunEnd(h: Harness, rec: RunRecord, tally?: RunTally) {
    try {
      const owner = h.entry.owner
      const agent = h.entry.name
      const state = readState()
      meterRun(state, owner, agent, { kind: rec.kind, durationMs: rec.durationMs, tools: tally?.tools ?? { service: rec.toolCalls } })
      if (storageDue(state, owner, agent)) {
        meterStorage(state, owner, agent, { location: storageLocation(h.entry.pds, state.pds), ...measureRecords(h.allRecords()), ...(h.stubbedThreads().length ? { partial: true } : {}) })
      }
      saveState(state)
    } catch (e) {
      log(`${h.entry.name}: metering run ${rec.thread} failed: ${e instanceof Error ? e.message : e}`)
    }
  }

  /** Whether someone other than the owner wrote the turn a run starts from: a chat-app guest, or a Bluesky, Colibri or group sender. */
  function strangerTurn(caller: Caller, from: Sender | undefined, members: readonly string[] = []): boolean {
    if (!from) return false
    if (from.guest) return true
    // A member (AgentConfig.members) the owner named isn't a stranger: Cameron writes to Void, its own account, as cameron.stream.
    return from.did !== caller.did && !members.includes(from.did) && STRANGER_VIAS.has(from.via)
  }

  /**
   * Auto mode's check of one call (src/auto-approve.ts), for a run and for pi alike: hard rules,
   * then the classifier, given the owner's latest message in the thread (a task's parent thread).
   * Bills the check to the owner and logs the verdict to ops. `label` prefixes the log line.
   */
  async function autoCheck(h: AgentStore, owner: string, th: string, call: { tool: string; argumentsJson: string }, label: string): Promise<AutoVerdict> {
    const name = h.entry.name
    let v: AutoVerdict
    if (autoRefusal(reads.view(), owner)) v = { decision: 'inbox', reason: 'no_credit', latencyMs: 0 }
    else {
      // A task does what the thread that started it asked: what the owner said there is the request.
      const asked = h.threads.find((t) => t.rkey === th)?.value.parent?.thread ?? th
      // The owner's latest message may be older than the latest summary: read all of it.
      await h.hydrate(asked)
      // The owner's, or a member's (AgentConfig.members): never a guest's, so what others wrote can't widen the request.
      const trusted = new Set([owner, ...h.members()])
      const latest = h.messages.findLast((m) => m.value.thread === asked && m.value.role === 'user' && trusted.has(m.value.author) && !m.value.guest)
      const request = latest ? latest.value.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n') : ''
      v = await autoApprove({ tool: call.tool, argumentsJson: call.argumentsJson, request })
    }
    let charged = 0
    if (v.usage && (v.usage.input || v.usage.output)) {
      try {
        const state = readState()
        charged = chargeCheck(state, owner, name, v.usage).charged
        saveState(state)
      } catch (e: any) {
        log(`${label}: auto check not billed: ${e?.message ?? e}`)
      }
    }
    ops.event({ level: v.reason === 'error' ? 'warn' : 'info', kind: 'auto_approval', subject: h.entry.agent.did, message: autoOpsMessage(call.tool, v, charged) })
    log(`${label}: auto ${v.decision} ${call.tool} (${v.reason}${v.rule ? `:${v.rule}` : ''}${v.error ? `: ${v.error}` : ''}, ${v.latencyMs}ms)`)
    return v
  }

  /**
   * Start a run on a thread that has none: the agent answers it on its own while clients poll getRun.
   * The caller has reserved the owner's model stream (`release` gives it back) and made sure no run
   * is active on the thread. With `resume`, the run goes on from a reply whose calls all have
   * results, as after a restart cut the last run off.
   */
  function launchRun(
    h: Harness,
    caller: Caller,
    th: string,
    o: { model: ReturnType<Harness['model']>; auth: { source?: string }; approval: ApprovalMode; via: unknown; runSession: SessionOptions; release: () => void; resume?: boolean; run?: Run; title?: Promise<void>; computer?: unknown; durable?: boolean; machine?: { run: MachineRun; key: string; record?: SpaceRecord<Machine> } },
  ): Run {
    const { model, auth, via, runSession } = o
    // Runs an app or an MCP client started don't get the owner's standing allow rules (approve, below), and
    // neither do runs someone else started through the owner's bot or account (a chat-app guest, a Bluesky
    // mention, a Colibri or group member): their text drives the turn, so every call that asks goes to the owner.
    const stranger = strangerTurn(caller, runSession.from, h.members())
    const standingRules = caller.via !== 'app' && via !== 'mcp' && !stranger
    /** The run's model stream, given back when it ends. */
    let stream: (() => void) | undefined = o.release
    let approval: ApprovalMode = stranger && (o.approval === 'allow' || o.approval === 'auto') ? 'ask' : o.approval
    const name = h.entry.name
    const key = runKey(name, th)
    // A parked run (adoptParked) goes on as itself, so whoever follows it sees the rest.
    const run: Run = o.run ?? { id: crypto.randomUUID(), agent: name, owner: caller.did, thread: th, status: 'running', events: [], startedAt: new Date().toISOString() }
    run.status = 'running'
    if (o.resume) run.resumed = true
    run.via = typeof via === 'string' && via ? via : 'api'
    runs.start(run)
    runs.prune(MAX_RUNS_KEPT)
    for (const r of runs.list()) {
      if (r.trimmed || r.status === 'running' || !r.finishedAt || Date.now() - Date.parse(r.finishedAt) < RUN_TRIM_AFTER_MS) continue
      trimRunEvents(r.events)
      r.trimmed = true
    }
    const push = (e: NewRunEvent) => run.events.push({ seq: run.events.length, ...e } as RunEvent)
    /** What this go of the run uses, for its ai.languid.run record (src/runs.ts). */
    const tally = new RunTally()
    run.usd = () => tally.cost
    const startedAt = new Date().toISOString()

    const turn = h.turn(th)
    const approvals = new Map<string, (approved: boolean, reason?: string) => void>()
    let stopped = false
    runs.setControls(run.id, {
      approvals,
      mode: () => approval,
      stop: async (lockHeld) => {
        stopped = true
        run.stopped = true
        tally.note('stopped')
        for (const answer of [...approvals.values()]) answer(false, 'the run was stopped')
        turn.abort()
        if (o.durable) await (lockHeld ? h.retireChatIntent(th) : withLock(name, () => h.retireChatIntent(th)))
      },
      // The chat's permission control, changed while the run goes: the calls still to come follow it.
      setMode: (m: ApprovalMode) => withLock(name, async () => {
        if (!runs.isCurrent(run) || stopped) return
        if (outsideTurns(h, th)) m = outsideApproval(m)
        if (o.durable) await h.setChatApproval(th, m)
        approval = m
      }),
    })
    /**
     * Ask the owner about one call, and wait for their answer (or the timeout). The question is an
     * ai.languid.approval.request record; the answer comes as an ai.languid.tool.approval
     * (answerApproval), and this waiter is only how the run hears of it.
     */
    /** A script's method call (`<callId>.<n>` of a recorded xrpc call), not a tool call of its own. */
    const scriptAsk = (callId: string) => !h.getCall(callId) && callId.lastIndexOf('.') > 0 && !!h.getCall(callId.slice(0, callId.lastIndexOf('.')))
    /**
     * A Machine run's script call that asks: leave one question in the Inbox (one per Machine and
     * service, or method and arguments, however many runs ask) and fail the call now, saying so. The
     * owner's Always allow saves the service, so later runs make the call (answerApproval).
     */
    const askLater = async (call: { callId: string; tool: string; argumentsJson: string; assignedComputer?: string }): Promise<boolean | string> => {
      const prior = priorRequest(h, call.callId)
      const priorAnswer = prior && h.approvalOf(prior.rkey)
      if (priorAnswer) return priorAnswer.value.approved ? true : 'your owner said no'
      const always = alwaysRuleFor(call.tool, call.argumentsJson, call.assignedComputer)
      const machineUri = o.machine?.record?.uri
      const same = (r: SpaceRecord<ApprovalRequest>) =>
        r.value.machine?.uri === machineUri && (r.value.method ?? r.value.tool) === call.tool &&
        (always?.xrpc ? r.value.always?.xrpc === always.xrpc : always?.service ? r.value.always?.service === always.service : always?.domain ? r.value.always?.domain === always.domain : r.value.arguments === call.argumentsJson)
      const open = machineUri ? h.approvalRequests().find((r) => same(r) && h.requestOpen(r)) : undefined
      if (!open) {
        await writeRequest(h, call, always, approvalExpiry(), o.machine?.record).catch((e: unknown) => log(`run ${run.id}: approval request for ${call.callId} not written: ${e instanceof Error ? e.message : String(e)}`))
        tally.note('asked', call.tool)
      }
      const service = always?.xrpc
        ? ` Always allow there saves ${always.xrpc}, and later runs make this call without asking.`
        : always?.service
        ? ` Always allow there saves ${always.service.replace(/^did:web:/, '')}, and later runs make this call without asking.`
        : always?.domain ? ` Always allow there saves ${always.domain}, and later runs read it without asking.` : ''
      return `${open ? 'your owner was already asked' : 'your owner was asked'} in their Inbox, and a routine run can't wait inside a script, so this call didn't run.${service} Don't retry it in this run.`
    }
    const ask = (call: { callId: string; tool: string; argumentsJson: string; assignedComputer?: string }, signal?: AbortSignal) =>
      new Promise<boolean | string>((resolve) => {
        if (stopped || signal?.aborted) return resolve(false)
        // Asked already (before a restart, or by the run that came before): the owner's answer stands,
        // and an open question is waited on, not asked twice.
        const prior = priorRequest(h, call.callId)
        const priorAnswer = prior && h.approvalOf(prior.rkey)
        if (priorAnswer) return resolve(priorAnswer.value.approved ? true : false)
        let request: string | undefined
        const answer = (approved: boolean, reason?: string) => {
          if (!approvals.has(call.callId)) return
          const recorded = approved && o.durable && h.getCall(call.callId)
          if (recorded && !releaseChatApproval(h, th, recorded.rkey)) {
            approved = false
            reason = 'the approval could not be saved safely'
          }
          approvals.delete(call.callId)
          clearTimeout(timer)
          signal?.removeEventListener('abort', withdraw)
          if (request) approvalWaiters.dropRun(request)
          tally.note(approved ? 'approved' : reason === 'no answer in time' || reason === SCRIPT_STOPPED ? 'no_answer' : 'denied', call.tool)
          push({ type: 'decision', id: call.callId, approved, ...(reason ? { reason } : {}) })
          const outcome = approved ? true : reason === 'no answer in time' ? NO_ANSWER : reason === NOT_NOW ? NOT_NOW_ANSWER : false
          // Take a model stream again before going on (queued behind the owner's other runs).
          if (stream || stopped || !limiter) return resolve(outcome)
          void limiter.waitStream(run.owner).then((end) => {
            if (end && stopped) end()
            else if (end) stream = end
            resolve(outcome)
          })
        }
        // A question can wait for hours: give the owner's model stream back meanwhile, so their other
        // chats and Machines aren't held up by one waiting on them.
        stream?.()
        stream = undefined
        // Unref'd: a process on its way out (a restart) doesn't wait on a question; its record outlives it.
        const expires = approvalExpiry()
        const timer = expiryTimer(expires, () => answer(false, 'no answer in time'))
        // A script that stops waiting (its time limit) can't make the call any more: withdraw the
        // question, so the Inbox doesn't offer an Allow that would do nothing.
        const withdraw = () => answer(false, SCRIPT_STOPPED)
        signal?.addEventListener('abort', withdraw, { once: true })
        approvals.set(call.callId, answer)
        tally.note('asked', call.tool)
        const always = alwaysRuleFor(call.tool, call.argumentsJson, call.assignedComputer)
        void (prior && h.requestOpen(prior) ? Promise.resolve(prior) : writeRequest(h, call, always, expires, o.machine?.record))
          .catch((e: any) => {
            log(`run ${run.id}: approval request for ${call.callId} not written: ${e?.message ?? e}`)
            return undefined
          })
          .then((rec) => {
            if (!approvals.has(call.callId)) return
            if (rec) {
              request = rec.uri
              approvalWaiters.addRun(rec.uri, { run: run.id, callId: call.callId })
            }
            const mcp = h.mcp?.decide(call.tool, call.argumentsJson)?.mcp
            push({ type: 'approval', id: call.callId, tool: call.tool, arguments: call.argumentsJson, computer: call.assignedComputer, machine: call.assignedComputer, ...(always ? { always } : {}), ...(request ? { request } : {}), ...(mcp ? { mcp } : {}) })
          })
      })

    /**
     * Auto mode (src/auto-approve.ts): true when the classifier approved the call, false when the
     * owner should be asked. Bills the check to the owner and logs the verdict to ops.
     */
    const autoReview = async (call: { callId: string; tool: string; argumentsJson: string }): Promise<boolean> => {
      const v = await autoCheck(h, run.owner, th, call, `run ${run.id}`)
      h.noteDecision(call.callId, { by: 'auto', approved: v.decision === 'approved', reason: v.reason, auto: { decision: v.decision, reason: v.reason } })
      if (v.decision !== 'approved') return false
      tally.note('auto', call.tool)
      push({ type: 'decision', id: call.callId, approved: true, reason: 'approved by Auto' })
      return true
    }

    /** Write the thread's queued messages, oldest first, unless the run was stopped. One that fails stays queued (with those after it), and the run fails. */
    const deliverQueued = async () => {
      // Stopped: what's queued goes back to the owner (run.unsent), not into the thread.
      await withLock(name, async () => {
        for (let m = queues.first(key); m && !stopped; m = queues.first(key)) {
          const content = m.images.length ? [{ type: 'text' as const, text: m.text }, ...m.images.map((i) => ({ type: 'image' as const, data: i.data, mimeType: i.mimeType }))] : m.text
          const sent = await h.persistUser(th, { role: 'user', content, timestamp: Date.now() }, m.from)
          // Edited while it was written: the record has the text it had, which is what the run sees.
          // Removed while it was written: it's in the thread already, and nothing else leaves the queue.
          queues.remove(key, m)
          push({ type: 'queued_sent', id: m.id, text: m.text, images: m.images.length, message: sent.rkey })
        }
      })
    }

    turn.hooks = {
      beforeRequest: deliverQueued,
      onTextDelta: (d: string) => (run.partial = (run.partial ?? '') + d),
      onAssistantDone: (msg?: { content?: { type: string; text?: string }[] }) => {
        // The saved reply's text, not what streamed: a tool call written as text (text-tool-call.ts) is no reply.
        const text = (msg?.content ? msg.content.map((c) => (c.type === 'text' ? c.text ?? '' : '')).join('') : run.partial ?? '').trim()
        if (text) push({ type: 'text', text })
        run.partial = undefined
      },
      // Only the web chat offers 👍/👎; other clients see the events they always have.
      onAssistantSaved: (rkey: string, hasText: boolean) => via === 'web' && hasText && push({ type: 'saved', message: rkey }),
      onToolCall: (call: any) => {
        tally.tool(call.assignedComputer)
        tally.sends += sendsOf(call.tool, call.argumentsJson)
        push({ type: 'tool_call', id: call.callId, tool: call.tool, arguments: call.argumentsJson, computer: call.assignedComputer, machine: call.assignedComputer })
      },
      onToolResult: (r: any) => push({ type: 'tool_result', id: r.callId, tool: r.tool, output: r.output, isError: r.isError }),
      onRetry: (attempt: number, error: string, waitMs: number) => {
        tally.note('retry')
        log(`run ${run.id}: model call failed (${error}); try ${attempt + 1} in ${Math.round(waitMs / 1000)}s`)
      },
      // The owner's rules for the computer decide first, even in a run with no one to ask: a deny
      // rule refuses the call whatever the run's mode, an allow rule runs it. The rest go by the
      // mode: asked about, all allowed (the chat's "allow all"), or denied.
      approve: async (call: { callId: string; tool: string; argumentsJson: string; assignedComputer?: string }, signal?: AbortSignal) => {
        // Who decided, kept on the call's result (src/trace.ts): the owner, the Auto judge, a rule or the mode.
        const decided = async (by: 'owner' | 'rule' | 'mode', r: boolean | string | Promise<boolean | string>): Promise<boolean | string> => {
          const v = await r
          h.noteDecision(call.callId, { by, approved: v === true, ...(typeof v === 'string' ? { reason: v.slice(0, 300) } : {}) })
          return v
        }
        const owner = (r: Promise<boolean | string>) => decided('owner', r)
        // Sharing is only ever the owner's own yes to this question: never "allow all", Auto or a rule.
        // Asked in every run that can ask (the chat's "allow all" included), refused only where no one can be.
        if (call.tool === 'feedback_share') {
          // A web chat picked up after a restart has no mode saved ('deny'), but its owner is the one to ask.
          if (approval === 'deny' && run.via !== 'web') return decided('mode', 'only your owner can agree to share, and this run cannot prompt for approval; they can share from your settings page')
          return o.machine && scriptAsk(call.callId) ? askLater(call) : owner(ask(call, signal))
        }
        // More OAuth access on the owner's account is the owner's own yes, since their Allow goes straight on to signing in:
        // never "allow all", Auto or a rule (2026-12-08: an Allow-all run took Void's ask by itself, and Cameron got a bare link
        // in the chat and nothing in his Inbox).
        if (call.tool === REQUEST_SCOPES && asksSignIn(h, call.argumentsJson)) {
          if (approval === 'deny' && run.via !== 'web') return decided('mode', NO_ONE_ASKED)
          return o.machine && scriptAsk(call.callId) ? askLater(call) : owner(ask(call, signal))
        }
        // An MCP tool that asks (its mode decided before this, in the store): Auto never approves it.
        if (h.mcp?.has(call.tool)) return approval === 'allow' ? decided('mode', true) : approval === 'deny' ? decided('mode', NO_ONE_ASKED) : owner(ask(call, signal))
        // A post into a group the thread doesn't work for is out of its scope: only the owner says yes, whatever the mode.
        if (GROUP_POSTS.has(call.tool) && !groups.inScope(h.entry.agent.did, th, call.argumentsJson)) return approval === 'deny' ? decided('mode', NO_ONE_ASKED) : owner(ask(call, signal))
        const rule = h.decideCall(call)
        if (rule.effect === 'deny') return decided('rule', `not allowed: ${rule.reason} (the owner's rules)`)
        // The owner's standing allow rules are for their own chats: a run an app or an MCP client
        // started goes by its mode (asking, or refusing when there's no one to ask).
        if (rule.effect === 'allow' && standingRules) return decided('rule', true)
        if (approval === 'allow') return decided('mode', true)
        if (approval === 'auto') return (await autoReview(call)) ? true : o.machine && scriptAsk(call.callId) ? askLater(call) : owner(ask(call, signal))
        // A Machine's script can't wait on the owner: its sandbox has a time limit and they may be away for hours.
        if (approval === 'ask' && o.machine && scriptAsk(call.callId)) return askLater(call)
        // Nobody said no: the client started the run with nobody to ask. Say so, rather than "the owner denied it".
        return approval === 'ask' ? owner(ask(call, signal)) : decided('mode', NO_ONE_ASKED)
      },
    }
    const releaseThread = () => {
      runs.release(name, th)
      const left = queues.drain(key)
      if (left.length) run.unsent = left.map((m) => ({ id: m.id, text: m.text }))
      turn.hooks = {}
    }
    log(`run ${run.id} started for ${name} on thread ${th} (${model.provider}/${model.id}, ${auth.source}, writes: ${approval}${o.machine ? `, Machine ${o.machine.key}` : ''})`)
    withRunTally(tally, () => void (async () => {
      try {
        let resume = !!o.resume
        let title = o.title
        for (;;) {
          // A Machine run works its wakeup until a reply names it; messages after that are a conversation.
          const machine = o.machine && pendingWakeups([o.machine.run.wakeup], h.liveMessages(th)).length ? o.machine.run : undefined
          const answered = await turn.run({ ...runSession, durableChat: o.durable, approval }, { resume, machine })
          resume = false
          if (answered && !stopped && title && !h.pending(th) && !queues.count(key)) {
            await Promise.race([title, new Promise((r) => setTimeout(r, TITLE_WAIT_MS).unref?.())])
            title = undefined
          }
          const finished = await withLock(name, async () => {
            if (answered && !stopped && (h.pending(th) || queues.count(key))) return false
            if (o.durable && !threadState.stopping) await h.retireChatIntent(th)
            releaseThread()
            run.status = 'done'
            if (o.machine) wakeupRetry.delete(name)
            return true
          })
          if (finished) break
        }
      } catch (e: any) {
        await withLock(name, async () => {
          // A terminal run error is visible to the caller. A shutdown is not a terminal outcome.
          if (o.durable && !threadState.stopping) await h.retireChatIntent(th).catch((err) => log(`run ${run.id}: could not retire chat intent: ${err?.message ?? err}`))
          releaseThread()
          run.status = stopped ? 'done' : 'error'
        })
        if (!stopped) {
          run.error = e?.message ?? String(e)
          // Its wakeup is still open, so the sweep would start it again on the next tick: back off,
          // and report only the first failure of a streak.
          const failures = o.machine ? backOffWakeups(name) : 1
          if (failures === 1) reportError(name, 'run', e, { method: 'ai.languid.agent.run', provider: model.provider, model: model.id })
          funnelStep('first-chat-failed', caller.did, { detail: `run: ${failureText(e)}`, when: (mine) => mine.some((m) => m.step === 'first-chat' && Date.now() - Date.parse(m.createdAt) < FIRST_CHAT_WINDOW_MS) })
        }
      } finally {
        stream?.()
        stream = undefined
        run.finishedAt = new Date().toISOString()
        run.partial = undefined
        runs.dropControls(run.id)
        log(`run ${run.id} ${stopped ? 'stopped' : run.status}${run.error ? `: ${run.error}` : ''}`)
        const outcome: RunOutcome = stopped ? 'stopped' : run.status === 'error' ? 'error' : tally.unanswered ? 'waiting' : 'done'
        // The share of failed runs, across every source: one ops event when it spikes (src/health.ts).
        health.run(o.machine ? 'machine' : typeof via === 'string' && via ? via : chatKind(via), outcome === 'error')
        writeRunRecord(h, runRecord(tally, { kind: o.machine ? 'machine' : chatKind(via), ...(o.machine ? { machine: o.machine.key } : typeof via === 'string' && via ? { via } : {}), thread: th, model: `${model.provider}/${model.id}`, status: outcome, error: run.error, startedAt, finishedAt: run.finishedAt }), tally)
        // A task's run ended: its result wakes the thread that started it (deliverTask).
        if (taskEntry(name, th)) void deliverTask(name, th)
      }
    })(), o.machine ? { machine: o.machine.key, source: 'machine' } : { source: runSource(chatKind(via), via) })
    return run
  }

  /**
   * Start a Machine run (src/machines.ts) as a run like any conversation's, in the turn loop every
   * run uses (ThreadTurn): its own tools under its narrowed policy, asking the owner exactly as a chat
   * does (an approval card in the thread and the Inbox, waiting until answered). Undefined when its
   * thread already has a run. Throws when it can't start (no credentials, budget, limits).
   */
  async function launchMachine(h: Harness, w: SpaceRecord<Wakeup>): Promise<Run | undefined> {
    const name = h.entry.name
    const th = w.value.thread
    const own = h.recordsOf<Machine>(NSID.machine).find((m) => m.uri === w.value.source.uri)
    // Read now: rules changed since the firing apply to this run.
    const machine = own
    const key = w.value.source.uri.slice(w.value.source.uri.lastIndexOf('/') + 1)
    if (limit('model', h.entry.owner)) throw new Error('owner model rate limit reached')
    // As a chat turn: the model must have credentials, and Languid's credit pays only for its picks.
    const model = h.model(th)
    const auth = await h.models.getAuth(model).catch(() => undefined)
    if (!auth) throw new Error(`no credentials for ${model.provider}`)
    const refusal = budgetRefusal(reads.view(), h.entry.owner, model, ownerFunded(h.entry.owner, model)) ?? pausedRefusal(h.entry)
    if (refusal) throw new Error(refusal)
    const end = limiter ? limiter.startStream(h.entry.owner) : () => undefined
    if (!end) throw new Error('owner model concurrency limit reached')
    const release = once(end)
    let launched = false
    try {
      return await withLock(name, async () => {
        if (runs.busy(name, th) || threadState.stopping) return undefined
        const policy = machinePolicy(h.policy(), machine?.value)
        const run = launchRun(h, { did: h.entry.owner, via: 'session' }, th, { model, auth, approval: permissionsOf(h), via: 'machine', runSession: {}, release, machine: { run: { wakeup: w, policy, maxSteps: MAX_STEPS }, key, ...(own ? { record: own } : {}) } })
        launched = true
        return run
      })
    } finally {
      if (!launched) release()
    }
  }

  /**
   * Pick a thread up where a restart cut its run off: each call that never got a result gets one
   * saying it was interrupted, and a new run goes on from there, so the agent tries again (and asks
   * again, for a call that needs the owner's yes). Refused while the thread has a run, or when it
   * has nothing to pick up.
   */
  async function resumeRun(caller: Caller, agent: unknown, thread: unknown, approval: ApprovalMode, via: string, computer?: unknown) {
    const h = await store(agent, caller.did)
    const name = h.entry.name
    const th = requireThread(h, thread)
    const active = runs.activeFor(name, th)
    if (active) return { run: active.id, thread: th, accepted: 'queued' as const, since: active.events.length }
    const intent = h.chatIntent(th)
    if (intent) {
      const recovered = await recoverChat(h, intent)
      const live = recovered ?? runs.activeFor(name, th)
      if (!live) {
        if (!h.chatIntent(th)) throw new XrpcHttpError(409, 'NothingToResume', 'this thread has nothing to pick up')
        throw new XrpcHttpError(503, 'RecoveryPending', 'the previous run is still waiting to resume')
      }
      return { run: live.id, thread: th, accepted: 'started' as const, since: 0 }
    }
    if (threadDriver(h, th) !== 'chat') throw recoveringThread(th)
    const resumable = () => h.interruptedCalls(th, bootedAt).length
    if (!resumable()) throw new XrpcHttpError(409, 'NothingToResume', 'this thread has nothing to pick up')
    const { model, auth, end } = await reserveModel(caller, h, th)
    const release = once(end)
    let launched = false
    try {
      return await withLock(name, async () => {
        const raced = runs.activeFor(name, th)
        if (raced) return { run: raced.id, thread: th, accepted: 'queued' as const, since: raced.events.length }
        if (h.chatIntent(th)) throw recoveringThread(th)
        if (!resumable()) throw new XrpcHttpError(409, 'NothingToResume', 'this thread has nothing to pick up')
        const runSession = { ...sessionOf(h, { computer }), from: senderOf(caller, via) }
        const closed = await h.closeInterrupted(th, bootedAt)
        if (closed) log(`${name}/${th}: ${closed} interrupted call(s) closed to pick the thread up`)
        const run = launchRun(h, caller, th, { model, auth, approval, via, runSession, release, resume: true, computer })
        launched = true
        return { run: run.id, thread: th, accepted: 'started' as const, since: 0 }
      })
    } finally {
      if (!launched) release()
    }
  }

  /**
   * Resume the runs the last shutdown cut off (interruptRuns noted them), so the owner doesn't have
   * to. Waits a moment first, for computers to reconnect. A thread that can't be picked up (no
   * credit, nothing left to do) stays as it is, and the chat offers to continue it.
   */
  /**
   * Who carries a thread's unfinished work on, after a restart too. One answer, from the thread's
   * records and the task list, used everywhere a run starts, is noted for pick-up or is resumed:
   * - `machine`: a Machine or schedule run whose wakeup hasn't finished; the wakeup tick resumes it.
   * - `task`: a task not yet delivered; driveTask resumes it and delivers its result.
   * - `subagent`: a subagent's thread; its task drives it.
   * - `chat`: anything else, the owner's conversation; its chat intent (or pick-up) resumes it.
   * It goes by what is unfinished, not by what kind of thread it is: once a Machine's run has finished,
   * its thread is the owner's to chat in and is resumed like any chat (2026-11-26: a deploy cut off a
   * chat turn in a finished Machine thread and nothing picked it up).
   */
  function threadDriver(h: Harness, thread: string): 'machine' | 'task' | 'subagent' | 'chat' {
    const wakeups = h.recordsOf<Wakeup>(NSID.wakeup).filter((w) => w.value.thread === thread)
    if (wakeups.length && pendingWakeups(wakeups, h.messages.filter((m) => m.value.thread === thread)).length) return 'machine'
    if (taskEntry(h.entry.name, thread)) return 'task'
    if (h.threads.find((t) => t.rkey === thread)?.value.parent) return 'subagent'
    return 'chat'
  }

  const recoveringThread = (thread: string) => new XrpcHttpError(409, 'ThreadBusy', `a previous run is waiting to resume on thread ${thread}`)

  /** Startup discovery reads only the private intent collection; only affected agents load history. */
  async function discoverChats() {
    const state = readState()
    const activeSpaces = new Set(Object.keys(state.chatAdmissions ?? {}).map((key) => key.slice(0, key.lastIndexOf('/'))))
    const undiscovered = new Map(Object.values(state.agents).filter((e) => activeSpaces.has(e.space)).map((e) => [e.name, e.space]))
    const affected = new Map<string, Harness>()
    const sweep = async () => {
      for (const [name, space] of undiscovered) {
        if (threadState.stopping) return
        const state = reads.view()
        const entry = state.agents[name]
        if (!entry || entry.space !== space) {
          undiscovered.delete(name)
          continue
        }
        try {
          // If something else already opened the agent, its store is already current.
          const existing = stores.get(name)
          if (existing) {
            const h = await existing
            if (h.recordsOf<ChatIntent>(NSID.chatIntent).some((r) => h.isChatAdmitted(r))) affected.set(name, h)
          } else {
            const repo = new SpaceRepo(await agentSession(state, entry), entry.space)
            const proof = chatProof(recoverySecret, entry.space, entry.agent.did)
            if ((await repo.list<ChatIntent>(NSID.chatIntent)).some((r) => {
              const adm = state.chatAdmissions?.[chatAdmissionKey(space, r.rkey)]
              return !!adm && adm.message === r.value?.message && validChatProof(proof, r.collection, r.rkey, r.value)
            })) {
              affected.set(name, await store(name, entry.owner))
            }
          }
          undiscovered.delete(name)
        } catch (e: any) {
          log(`${name}: listing chat intents after restart failed: ${e?.message ?? e}`)
        }
      }
      for (const [name, h] of affected) {
        if (threadState.stopping) return
        const intents = h.recordsOf<ChatIntent>(NSID.chatIntent).filter((r) => h.isChatAdmitted(r))
        if (!intents.length || reads.agent(name)?.space !== h.entry.space) {
          affected.delete(name)
          continue
        }
        // Do not wait on one owner's stream limit before trying another thread/owner.
        for (const intent of intents) void recoverChat(h, intent).catch((e: any) => {
          log(`${name}/${intent.rkey}: chat recovery deferred: ${e?.message ?? e}`)
        })
      }
      if (!threadState.stopping && (undiscovered.size || affected.size)) chatRecoveryTimer = setTimeout(() => void sweep(), 30_000).unref()
    }
    await sweep()
  }

  async function recoverChat(h: Harness, intent: SpaceRecord<ChatIntent>) {
    const name = h.entry.name
    const th = intent.rkey
    const key = runKey(name, th)
    if (runs.busy(name, th) || threadState.stopping || !pickingUp.claim(key)) return
    let release: (() => void) | undefined
    try {
      // The checkpoint checks its records' proofs, over their whole values.
      await h.hydrate(th)
      const checkpoint = h.chatCheckpoint(intent)
      if (!checkpoint || (!checkpoint.pending && !checkpoint.toolReply)) {
        await withLock(name, () => h.retireChatIntent(th))
        return
      }
      if (checkpoint.toolReply) {
        if (h.chatParkedCalls(th, checkpoint.toolReply).some((c) => c.value.assignedComputer)) await refreshRunners(h)
        if (threadState.stopping) return
        const parked = adoptParked(h, th, intent, checkpoint.toolReply)
        if (parked) return parked
      }
      const caller: Caller = { did: h.entry.owner, via: 'session' }
      const value = h.chatIntent(th)!.value
      const { model, auth, end } = await reserveModel(caller, h, th)
      release = end
      const runSession = { ...sessionOf(h, value), from: value.from }
      return await withLock(name, async () => {
        if (threadState.stopping || runs.busy(name, th) || !h.chatIntent(th)) return
        const current = h.chatCheckpoint(intent)
        if (!current) { await h.retireChatIntent(th); return }
        if (current.toolReply) await h.closeUnknownChatCalls(th, current.toolReply)
        if (!h.pending(th) && !h.canContinue(th)) throw new Error('chat tool checkpoint is incomplete')
        const run = launchRun(h, caller, th, { model, auth, approval: h.recoveredChatApproval(th) ?? 'deny', via: value.from.via, runSession, release: end, resume: !h.pending(th), durable: true })
        release = undefined
        log(`picked up ${name}/${th} after the restart (run ${run.id})`)
        return run
      })
    } finally {
      release?.()
      pickingUp.release(key)
    }
  }

  /** The thread's model and its credentials, and one of the owner's model streams (`end` gives it back). */
  async function reserveModel(caller: Caller, h: Harness, th: string) {
    await refreshRunners(h)
    let model
    try {
      model = h.model(th)
    } catch (e: any) {
      throw new XrpcHttpError(400, 'ModelUnavailable', e.message)
    }
    const auth = await h.models.getAuth(model.provider as any).catch(() => undefined)
    if (!auth) throw new XrpcHttpError(400, 'NoCredentials', `no credentials for ${model.provider} on the service host`)
    const refusal = budgetRefusal(reads.view(), caller.did, model, ownerFunded(caller.did, model))
    if (refusal) throw new XrpcHttpError(402, 'BudgetExhausted', refusal)
    const paused = pausedRefusal(h.entry)
    if (paused) throw new XrpcHttpError(402, 'FamiliarPaused', paused)
    const end = limiter ? limiter.startStream(caller.did) : () => {}
    if (!end) throw new XrpcHttpError(429, 'TooManyRuns', 'too many runs going at once for this owner; wait for one to finish')
    return { model, auth, end }
  }

  /**
   * Write the ai.languid.approval.request for a call that asks. A script's method call comes as
   * `<callId>.<n>`: its request points at the script's own tool.call, with `n` and `method`.
   */
  /** The request already written for a call (or a script's nth ask, `<callId>.<n>`). */
  function priorRequest(h: Harness, callId: string) {
    const rec = h.getCall(callId)
    if (rec) return h.requestFor(rec.rkey)
    const dot = callId.lastIndexOf('.')
    const parent = dot > 0 ? h.getCall(callId.slice(0, dot)) : undefined
    return parent ? h.requestFor(parent.rkey, Number(callId.slice(dot + 1))) : undefined
  }

  async function writeRequest(h: Harness, call: { callId: string; tool: string; argumentsJson: string; assignedComputer?: string }, always: AlwaysRule | undefined, expires: number, machine?: SpaceRecord<Machine>) {
    let rec = h.getCall(call.callId)
    let n: number | undefined
    const dot = call.callId.lastIndexOf('.')
    if (!rec && dot > 0) {
      rec = h.getCall(call.callId.slice(0, dot))
      n = Number(call.callId.slice(dot + 1))
    }
    if (!rec) return undefined
    // A script's ask is attested too: after a restart, the owner's yes to it runs its method call (adoptParked).
    return writeCallRequest(h, rec, call, always, expires, n, n !== undefined || needsApproval(rec.value.tool), machine)
  }

  function writeCallRequest(h: Harness, rec: SpaceRecord<ToolCall>, call: { tool: string; argumentsJson: string; assignedComputer?: string }, always: AlwaysRule | undefined, expires: number, n?: number, attest = false, machine?: SpaceRecord<Machine>) {
    let intention: unknown
    try {
      intention = JSON.parse(call.argumentsJson)?.call_intention
    } catch {}
    const value: ApprovalRequest = {
      thread: rec.value.thread,
      call: { uri: rec.uri, cid: rec.cid },
      ...(n !== undefined && Number.isInteger(n) ? { n, method: call.tool } : {}),
      tool: call.tool,
      arguments: call.argumentsJson,
      ...(typeof intention === 'string' ? { intention } : {}),
      ...(call.assignedComputer ? { computer: call.assignedComputer } : {}),
      ...(always ? { always } : {}),
      ...(machine ? { machine: { uri: machine.uri, cid: machine.cid } } : {}),
      ...((() => {
        const mcp = h.mcp?.decide(call.tool, call.argumentsJson)?.mcp
        return mcp ? { mcp } : {}
      })()),
      expiresAt: new Date(expires).toISOString(),
      createdAt: now(),
    }
    // A group task waiting on its owner: its card in the group says so (src/groups-service.ts).
    void groups.threadWaiting(h.entry.name, h.entry.agent.did, rec.value.thread)
    return h.writeApprovalRequest(value, attest)
  }

  /**
   * Who the service acts as to read and write an agent's approvals: its owner (ownerActor), kept for
   * a few minutes so polling for answers doesn't sign in again each time.
   */
  const approverActors = new Map<string, { actor: Promise<Actor>; at: number }>()
  function approverActor(did: string): Promise<Actor> {
    const hit = approverActors.get(did)
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.actor
    const actor = ownerActor(did)
    approverActors.set(did, { actor, at: Date.now() })
    actor.catch(() => approverActors.delete(did))
    return actor
  }

  /**
   * Write the owner's answer as the owner, into their repo of the agent's space. There's no other way
   * to answer: when the service can't write as them (a lapsed sign-in, or one from before Languid asked
   * to write approvals), answering fails and says to sign in again.
   */
  async function writeAnswer(h: Harness, req: SpaceRecord<ApprovalRequest>, value: ToolApproval) {
    const owner = h.approvers()[0]
    if (!owner) throw new XrpcHttpError(403, 'SignInAgain', 'Sign in again to answer. This agent has no owner to answer as.')
    let actor: Actor
    try {
      actor = await approverActor(owner)
    } catch (e: unknown) {
      throw new XrpcHttpError(403, 'SignInAgain', `Sign in again to answer. ${sentence(e instanceof Error ? e.message : String(e))}`)
    }
    try {
      return await h.writeApproval(req, value, actor)
    } catch (e: unknown) {
      if (e instanceof XrpcError && (e.status === 401 || e.status === 403)) {
        approverActors.delete(owner)
        throw new XrpcHttpError(403, 'SignInAgain', 'Sign in again to answer. Languid now saves your answers in your own account, and your sign-in is from before it asked to.')
      }
      throw e
    }
  }

  /**
   * An answer the owner wrote outside Languid (another app of theirs, their own script): wake whatever
   * waits on its request, as answerApproval does after writing one. A yes with `always` also saves the
   * rule the request offers, as Always allow does.
   */
  async function deliverRecorded(h: Harness, rec: SpaceRecord<ToolApproval>) {
    const req = h.approvalRequest(rec.rkey)
    if (!req || rec.value.request?.uri !== req.uri || answering.has(req.uri)) return
    const approved = rec.value.approved === true
    const always = approved && rec.value.always === true
    const by = { by: typeof rec.value.by === 'string' ? rec.value.by : h.approvers()[0] ?? '', via: typeof rec.value.via === 'string' ? rec.value.via : 'record' }
    log(`${h.entry.name}: ${approved ? 'approved' : 'denied'} ${req.uri} by a record written outside Languid (${by.via})`)
    if (req.value.elicitation) return mcpTaskWatch.wake(h.entry.name)
    const service = always ? req.value.always?.service : undefined
    const xrpc = always ? req.value.always?.xrpc : undefined
    const domain = always ? req.value.always?.domain : undefined
    if (req.value.machine && !approvalWaiters.run(req.uri)) {
      if (service) await allowService(h, service)
      if (xrpc) await allowXrpc(h, xrpc)
      if (domain) await allowDomain(h, domain)
      wakeupRetry.delete(h.entry.name)
      setTimeout(() => void tickWakeups(), 0).unref?.()
      return
    }
    const externalWake = approvalWaiters.stream(req.uri)
    if (externalWake) {
      if (service) await allowService(h, service)
      if (xrpc) await allowXrpc(h, xrpc)
      if (domain) await allowDomain(h, domain)
      return externalWake(approved)
    }
    const waiter = approvalWaiters.run(req.uri)
    const r = waiter && runs.get(waiter.run)
    const wake = waiter && runs.controls(waiter.run)?.approvals.get(waiter.callId)
    if (!waiter || !r || !wake) return
    if (always && req.value.always && (req.value.computer || req.value.always.service || req.value.always.xrpc || req.value.always.domain || req.value.always.mcp)) {
      await saveAlways(h, r, waiter.callId, by)
      return
    }
    wake(approved)
  }

  /**
   * Answers written outside Languid reach the run waiting on them: the owner's repo is read every few
   * seconds for agents with a run or stream waiting on an answer, and every 30 seconds for agents with
   * only open requests (a Machine's, in the Inbox). Agents with nothing open aren't read.
   */
  let approvalPolls = 0
  let approvalPolling = false
  async function pollApprovals() {
    if (approvalPolling) return
    approvalPolling = true
    approvalPolls++
    try {
      for (const h of loadedStores.values()) {
        const open = h.approvalRequests().filter((r) => h.requestOpen(r))
        if (!open.length) continue
        const live = open.some((r) => approvalWaiters.run(r.uri) || approvalWaiters.stream(r.uri))
        if (!live && approvalPolls % 10 !== 0) continue
        let fresh: SpaceRecord<ToolApproval>[]
        try {
          fresh = await h.refreshApprovals()
        } catch (e: unknown) {
          log(`${h.entry.name}: approvals not read: ${e instanceof Error ? e.message : String(e)}`)
          continue
        }
        for (const rec of fresh) await deliverRecorded(h, rec).catch((e: unknown) => log(`${h.entry.name}: answer ${rec.uri} not delivered: ${e instanceof Error ? e.message : String(e)}`))
      }
    } finally {
      approvalPolling = false
    }
  }

  /**
   * The owner answers an approval request (the web chat, Discord, ai.languid.approval.answer): write
   * their ai.languid.tool.approval, then wake the run waiting on it. Refused (409 NotWaiting) when the
   * request is unknown, already answered, past its expiry, or nothing waits on it any more. `always`
   * also saves the request's always-allow rule, which can answer the run's other waiting calls too.
   */
  async function answerApproval(h: Harness, requestUri: unknown, approved: boolean, o: { always?: boolean; by: string; via: string; edits?: Record<string, unknown>; notNow?: boolean; elicit?: { action: ElicitAction; content?: Record<string, unknown> } }) {
    if (typeof requestUri !== 'string' || !requestUri) throw invalid('request is required')
    adoptAllParked(h)
    const rkey = requestUri.slice(requestUri.lastIndexOf('/') + 1)
    const req = h.approvalRequest(rkey)
    if (!req || req.uri !== requestUri) throw notWaiting(`no approval request ${requestUri}`)
    if (h.approvalOf(rkey) || answering.has(requestUri)) throw notWaiting('it was already answered')
    if (Date.parse(req.value.expiresAt) <= Date.now()) throw notWaiting('it expired with no answer')
    if (req.value.tool === MESSAGE_METHOD) {
      // Someone the owner's list doesn't let in asked to talk to the agent (src/messaging.ts). Allow lets this message
      // in, Always adds them to the list as well, and Deny is Never: they're turned away from now on.
      return answering.during(requestUri, async (): Promise<{ rule?: undefined }> => {
        let asked: { from?: unknown; via?: unknown; text?: unknown; clientMessageId?: unknown } = {}
        try {
          asked = JSON.parse(req.value.arguments)
        } catch {
          // Not JSON: nothing to deliver; the answer is still recorded.
        }
        const from = typeof asked.from === 'string' ? asked.from : ''
        await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, ...(o.always && approved ? { always: true } : {}), by: o.by, via: o.via, createdAt: now() })
        if (!from) return {}
        if (o.always || !approved) {
          const m = h.messaging()
          const allow = (m.allow ?? []).filter((d) => d !== from)
          const deny = (m.deny ?? []).filter((d) => d !== from)
          if (approved) allow.push(from)
          else deny.push(from)
          await withLock(h.entry.name, () => h.updateConfig({ messaging: { who: m.who === 'me' ? 'chosen' : m.who, ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } }))
        }
        if (approved) {
          void deliverMessage({ did: from, via: typeof asked.via === 'string' ? asked.via : 'message' }, { agent: h.entry.agent.did, text: asked.text, clientMessageId: asked.clientMessageId }, true).catch((e: unknown) =>
            log(`${h.entry.name}: message from ${from} not delivered after Allow: ${e instanceof Error ? e.message : String(e)}`),
          )
        }
        log(`${h.entry.name}: owner ${approved ? (o.always ? 'always allowed' : 'allowed') : 'turned away'} messages from ${from}`)
        return {}
      })
    }
    if (req.value.scopeChange) {
      // More access, raised by server code (raiseScopeChange): no run waits; yes keeps the scopes for the next sign-in.
      if (o.always) throw invalid("there's no rule to save for more access")
      const change = req.value.scopeChange
      return answering.during(requestUri, async (): Promise<{ rule?: undefined; scopeChange?: { link: string; readyAt?: string } }> => {
        await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, by: o.by, via: o.via, createdAt: now() })
        if (!approved) return {}
        // Spaces: the request goes ahead now, and what came of it reaches the agent's thread (no call waits for a result).
        for (const r of change.requests) {
          if (r.kind !== 'space') continue
          const thread = req.value.thread || undefined
          void requestSpaceAccess(h, { space: r.space, access: r.access, reason: change.reason, ...(r.invite ? { invite: r.invite } : {}) }, thread ? { thread } : {})
            .then((out) => tellRequester(h, { thread }, out.link ? `${out.note} Link: ${out.link}` : out.note))
            .catch((e: unknown) => log(`${h.entry.name}: asking to join ${r.space} failed: ${e instanceof Error ? e.message : String(e)}`))
        }
        return change.requests.some((r) => r.kind === 'oauth-scope') ? { scopeChange: allowScopeChange(h.entry.name, { ...change, requests: change.requests.filter((r) => r.kind === 'oauth-scope') }, req.value.thread ? { thread: req.value.thread } : {}) } : {}
      })
    }
    if (req.value.fix) {
      // A fix's proposal (fixAgent): no run waits; the answer applies it or declines it.
      if (o.always) throw invalid("there's no rule to save for a fix")
      return answering.during(requestUri, () => answerFix(h, req, approved, o.by, o.via))
    }
    if (req.value.elicitation) {
      // An MCP server's question (src/mcp-tasks.ts): the answer is the record, and the watcher sends it back.
      if (o.always) throw invalid("there's no rule to save for a question")
      const action = o.elicit?.action ?? (approved ? 'accept' : 'decline')
      const form = req.value.elicitation.mode === 'form'
      if (action === 'accept' && form && !o.elicit?.content) throw invalid('answer the form in the Inbox')
      const content = action === 'accept' && form ? JSON.stringify(o.elicit!.content) : undefined
      if (content && content.length > 40_000) throw invalid('those answers are too long')
      await answering.during(requestUri, () =>
        writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved: action === 'accept', by: o.by, via: o.via, elicitation: { action, ...(content ? { content } : {}) }, createdAt: now() }),
      )
      mcpTaskWatch.wake(h.entry.name)
      return {}
    }
    // A live run waits on it (a Machine's or a chat's, the same): answered below, like any run's.
    // With no live run (a restart stopped the Machine run that asked), the answer is the record, and
    // the next sweep goes on from it.
    if (req.value.machine && !approvalWaiters.run(requestUri)) {
      // "Always allow" on a script's call to a service also saves the service for later runs.
      const service = o.always ? req.value.always?.service : undefined
      const xrpc = o.always ? req.value.always?.xrpc : undefined
      // "Always allow <site>" on a fetch: the owner's own answer adds the site to the agent's list.
      const domain = o.always ? req.value.always?.domain : undefined
      if (o.always && !approved) throw invalid('always goes with approved: true')
      if (o.always && !service && !xrpc && !domain) throw invalid("there's no rule to save for this call")
      await answering.during(requestUri, async () => {
        if (service) await allowService(h, service)
        if (xrpc) await allowXrpc(h, xrpc)
        if (domain) await allowDomain(h, domain)
        await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, ...(service || xrpc || domain ? { always: true } : {}), by: o.by, via: o.via, createdAt: now() })
      })
      if (service || xrpc || domain) {
        wakeupRetry.delete(h.entry.name)
        setTimeout(() => void tickWakeups(), 0).unref?.()
        return { rule: { tool: req.value.method ?? req.value.tool, ...(service ? { service } : {}), ...(xrpc ? { xrpc } : {}), ...(domain ? { domain } : {}) } }
      }
      wakeupRetry.delete(h.entry.name)
      setTimeout(() => void tickWakeups(), 0).unref?.()
      return {}
    }
    const externalWake = approvalWaiters.stream(requestUri)
    if (externalWake) {
      if (o.always && !approved) throw invalid('always goes with approved: true')
      if (o.always && !req.value.always?.service && !req.value.always?.xrpc && !req.value.always?.domain) throw invalid("there's no rule to save for this call")
      await answering.during(requestUri, () => writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, ...(o.always ? { always: true } : {}), by: o.by, via: o.via, createdAt: now() }))
      if (o.always && req.value.always?.service) {
        const service = req.value.always.service
        await allowService(h, service)
        externalWake(approved)
        return { rule: { tool: req.value.method ?? req.value.tool, service } }
      }
      if (o.always && req.value.always?.xrpc) {
        const xrpc = req.value.always.xrpc
        await allowXrpc(h, xrpc)
        externalWake(approved)
        return { rule: { tool: req.value.method ?? req.value.tool, xrpc } }
      }
      if (o.always && req.value.always?.domain) {
        const domain = req.value.always.domain
        await allowDomain(h, domain)
        externalWake(approved)
        return { rule: { tool: req.value.method ?? req.value.tool, domain } }
      }
      externalWake(approved)
      return {}
    }
    const waiter = approvalWaiters.run(requestUri)
    const r = waiter && runs.get(waiter.run)
    const wake = waiter && runs.controls(waiter.run)?.approvals.get(waiter.callId)
    if (!waiter || !r || !wake) throw notWaiting('nothing waits on it any more (its run ended, or a restart stopped the script that asked)')
    if (o.always && !approved) throw invalid('always goes with approved: true')
    if (o.always && !(req.value.always && (req.value.computer || req.value.always.service || req.value.always.xrpc || req.value.always.domain || req.value.always.mcp))) throw invalid("there's no rule to save for this call")
    await answering.during(requestUri, () => writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, ...(o.always ? { always: true } : {}), by: o.by, via: o.via, createdAt: now() }))
    if (o.always) return { rule: await saveAlways(h, r, waiter.callId, o) }
    if (approved && o.edits) h.approvalEdits.set(waiter.callId, o.edits)
    wake(approved, !approved && o.notNow ? NOT_NOW : undefined)
    return {}
  }

  /**
   * Answer a run's waiting call by its call id (the web chat, Discord): through its request record
   * (answerApproval), or, for an ask whose request couldn't be written, in memory as before.
   */
  async function answerCall(h: Harness, r: Run, id: unknown, approved: boolean, always: boolean, by: { by: string; via: string }, card: { edits?: unknown; notNow?: boolean } = {}) {
    const waiting = runs.controls(r.id)?.approvals
    const wake = typeof id === 'string' ? waiting?.get(id) : undefined
    if (!wake) throw new XrpcHttpError(409, 'NotWaiting', 'that call is not waiting for an answer (it was answered, timed out, or the run ended)')
    const asked = r.events.findLast((e) => e.type === 'approval' && e.id === id) as Extract<RunEvent, { type: 'approval' }> | undefined
    const edits = approved && card.edits !== undefined ? cardEdits(asked, card.edits, by.by) : undefined
    const notNow = !approved && card.notNow === true
    if (asked?.request) return answerApproval(h, asked.request, approved, { always, ...by, ...(edits ? { edits } : {}), ...(notNow ? { notNow } : {}) })
    if (always) {
      if (!approved) throw invalid('always goes with approved: true')
      return { rule: await saveAlways(h, r, id as string, by) }
    }
    if (edits) h.approvalEdits.set(id as string, edits)
    wake(approved, notNow ? NOT_NOW : undefined)
    return {}
  }

  /**
   * The owner's changes from a Machine suggestion card (src/machine-card.ts), as arguments that
   * override the agent's: only for a Machine create or update, and only a Machine the service would take.
   */
  function cardEdits(asked: { tool: string; arguments: string } | undefined, raw: unknown, owner: string): Record<string, unknown> {
    if (!asked || !MACHINE_CARD_TOOLS.has(asked.tool)) throw invalid('only a routine suggestion can be edited')
    let edits: Record<string, unknown>
    let fields: MachineCardFields | undefined
    try {
      edits = machineEdits(raw)
      fields = JSON.parse(asked.arguments)?.fields
    } catch (e: any) {
      throw invalid(sentence(e?.message ?? 'those changes are not valid'))
    }
    try {
      validateMachine({ name: fields?.name, goal: fields?.goal, trigger: fields?.trigger, ...edits }, owner)
    } catch (e: any) {
      throw invalid(sentence(e.message))
    }
    return edits
  }

  /** Fence an approved dispatch before its effects can happen, even if its PDS records are rolled back. */
  function releaseChatApproval(h: Harness, thread: string, call: string): boolean {
    try {
      return h.chatApprovalReleased?.(thread, call, 'release') === true
    } catch (e: any) {
      log(`${h.entry.name}/${thread}: approval dispatch could not be saved: ${e?.message ?? e}`)
      return false
    }
  }

  /** Threads of the agent with calls parked on an open request and no run: give each a parked run. */
  function adoptAllParked(h: Harness) {
    // A Machine run's asks aren't a chat run's: its worker picks the thread up once they're answered.
    const threads = new Set(h.approvalRequests().filter((r) => !r.value.machine && !r.value.elicitation && h.requestOpen(r)).map((r) => r.value.thread))
    for (const th of threads) {
      if (runs.busy(h.entry.name, th) || pickingUp.has(runKey(h.entry.name, th))) continue
      const intent = h.chatIntent(th)
      if (intent && !threadState.stopping) {
        const checkpoint = h.chatCheckpoint(intent)
        if (checkpoint?.toolReply) adoptParked(h, th, intent, checkpoint.toolReply)
      }
    }
  }

  /**
   * A thread whose latest reply still waits on the owner's answer to calls that asked before a
   * restart: give it a run holding those questions, as a live run would, so the chat, Discord and
   * ai.languid.approval.answer can answer them. Once every one is answered (or expires), the
   * allowed calls run, the rest get their denial, and the run goes on from there.
   */
  function adoptParked(h: Harness, th: string, intent?: SpaceRecord<ChatIntent>, toolReply?: string): Run | undefined {
    const name = h.entry.name
    if (runs.busy(name, th)) return undefined
    const parked = h.chatParkedCalls(th, toolReply)
    if (!parked.length) return undefined
    const run: Run = { id: crypto.randomUUID(), agent: name, owner: h.entry.owner, thread: th, status: 'running', events: [], startedAt: new Date().toISOString() }
    runs.start(run)
    const push = (e: NewRunEvent) => run.events.push({ seq: run.events.length, ...e } as RunEvent)
    const approvals = new Map<string, (approved: boolean, reason?: string) => void>()
    const outcomes = new Map<string, true | string>()
    const approvedCalls = new Map(parked.map((call) => [call.value.callId, call]))
    /** A script's asks the restart cut its wait on, by the script's call: answered, each asked method call runs alone. */
    const scriptAsks = new Map<string, ScriptAsk[]>()
    const timers: ReturnType<typeof setTimeout>[] = []
    let stopped = false
    for (const c of parked) {
      const callId = c.value.callId
      const direct = h.chatRequestFor(c)
      const asks = direct && h.requestOpen(direct) ? [direct] : h.chatScriptRequestsFor(c)
      // The request keeps its own copy of the arguments: the call record may be a stub (stubIdle).
      push({ type: 'tool_call', id: callId, tool: c.value.tool, arguments: c.value.argumentsJson || asks[0]!.value.arguments, computer: c.value.assignedComputer, machine: c.value.assignedComputer })
      if (asks[0]!.value.n !== undefined) scriptAsks.set(callId, asks.map((r) => ({ id: `${callId}.${r.value.n}`, method: r.value.method!, arguments: r.value.arguments })))
      for (const req of asks) {
        // A script's ask is answered by its own id (`<callId>.<n>`), as while the script waited.
        const id = req.value.n === undefined ? callId : `${callId}.${req.value.n}`
        approvals.set(id, (approved, reason) => {
          if (!approvals.has(id)) return
          // One release per call: a script's first allowed ask takes it, and the others ride on it.
          if (approved && !scriptOutcomes(scriptAsks.get(callId), outcomes).some((o) => o === true) && !releaseChatApproval(h, th, c.rkey)) {
            approved = false
            reason = 'the approval could not be saved safely'
          }
          approvals.delete(id)
          approvalWaiters.dropRun(req.uri)
          push({ type: 'decision', id, approved, ...(reason ? { reason } : {}) })
          outcomes.set(id, approved ? true : reason === 'no answer in time' ? NO_ANSWER : reason === 'the run was stopped' ? reason : 'the owner denied this tool call')
          if (approvals.size) return
          for (const t of timers) clearTimeout(t)
          void continueParked(h, run, outcomes, approvedCalls, stopped, toolReply, scriptAsks)
        })
        approvalWaiters.addRun(req.uri, { run: run.id, callId: id })
        const timer = expiryTimer(Date.parse(req.value.expiresAt), () => approvals.get(id)?.(false, 'no answer in time'))
        if (timer) timers.push(timer)
        const tool = req.value.n === undefined ? c.value.tool : req.value.method!
        const args = req.value.n === undefined ? c.value.argumentsJson || req.value.arguments : req.value.arguments
        push({ type: 'approval', id, tool, arguments: args, computer: c.value.assignedComputer, machine: c.value.assignedComputer, ...(req.value.always ? { always: req.value.always } : {}), request: req.uri })
      }
    }
    runs.setControls(run.id, {
      approvals,
      stop: async (lockHeld) => {
        if (intent) await (lockHeld ? h.retireChatIntent(th) : withLock(name, () => h.retireChatIntent(th)))
        stopped = true
        run.stopped = true
        for (const answer of [...approvals.values()]) answer(false, 'the run was stopped')
      },
      ...(intent ? { setMode: (approval: ApprovalMode) => withLock(name, async () => {
        if (runs.isCurrent(run) && !run.stopped) await h.setChatApproval(th, approval)
      }) } : {}),
    })
    log(`run ${run.id}: ${name}/${th} waits on the owner for ${parked.length} call(s) asked before a restart`)
    // colibri_send no longer asks (its settings decide, src/colibri.ts colibriCheck): one asked before that goes on.
    for (const c of parked) {
      if (c.value.tool !== 'colibri_send' || !approvals.has(c.value.callId)) continue
      log(`run ${run.id}: a Colibri call asked before settings replaced approvals goes on; its settings decide`)
      approvals.get(c.value.callId)!(true)
    }
    return run
  }

  /** The owner's answers to a script's parked asks, in order (undefined: not answered). */
  function scriptOutcomes(asks: ScriptAsk[] | undefined, outcomes: Map<string, true | string>) {
    return (asks ?? []).map((a) => outcomes.get(a.id))
  }

  /**
   * The result of a script whose wait on the owner a restart cut: the script itself is gone, so each
   * method call the owner allowed runs on its own, with the arguments they saw, and the agent hears
   * what each did. Nothing the script was to do after them ran.
   */
  async function runScriptAsks(h: Harness, callId: string, asks: ScriptAsk[], outcomes: Map<string, true | string>, stopped: boolean) {
    const lines = ['The service restarted while this script waited on your owner, so the script stopped there: nothing after the calls below ran.']
    let failed = true
    for (const a of asks) {
      const outcome = outcomes.get(a.id)
      if (outcome !== true) {
        lines.push(`${a.method}: not run (${outcome ?? 'no answer'}).`)
        continue
      }
      if (stopped) {
        lines.push(`${a.method}: not run (the run was stopped).`)
        continue
      }
      let args: Record<string, unknown> = {}
      try {
        const { call_intention: _i, ...rest } = JSON.parse(a.arguments) as Record<string, unknown>
        args = rest
      } catch {
        // The request's arguments are the service's own JSON; unreadable, the method's own checks refuse it.
      }
      // The owner allowed this exact call: it runs once, through the policy's other checks as ever.
      const r = await callMethod(h, a.method, args, a.id, undefined, undefined, async () => true)
      if (r.error) lines.push(`${a.method}: your owner allowed it, and it failed: ${r.error}`)
      else {
        failed = false
        lines.push(`${a.method}: your owner allowed it, and it ran. Result: ${clipResult(JSON.stringify(r.value) ?? 'undefined')}`)
      }
    }
    return { output: lines.join('\n'), isError: failed }
  }

  /** Settle a parked run's calls by the owner's answers, then go on as the same run (unless stopped). */
  async function continueParked(h: Harness, run: Run, outcomes: Map<string, true | string>, approvedCalls: Map<string, SpaceRecord<ToolCall>>, stopped: boolean, toolReply?: string, scriptAsks = new Map<string, ScriptAsk[]>()) {
    const name = h.entry.name
    const th = run.thread
    const push = (e: NewRunEvent) => run.events.push({ seq: run.events.length, ...e } as RunEvent)
    let launched = false
    try {
      await h.hydrateTail(th)
      for (const [callId, call] of approvedCalls) {
        if (toolReply && threadState.stopping) return
        const asks = scriptAsks.get(callId)
        const outcome = asks ? true : outcomes.get(callId)
        if (outcome === undefined || h.getCall(callId) !== call || h.results.some((r) => r.value.call === call.rkey)) continue
        let output: string
        let content: ToolResultMessage['content'] | undefined
        let isError = true
        const rule = outcome === true && call.value.tool !== 'feedback_share' ? h.decideCall(call.value) : undefined
        if (asks) {
          if (rule?.effect === 'deny') output = `not allowed: ${rule.reason} (the owner's rules)`
          else ({ output, isError } = await runScriptAsks(h, callId, asks, outcomes, stopped || !!run.stopped))
        } else if (outcome !== true) output = outcome
        else if (run.stopped) output = 'the run was stopped'
        else if (rule?.effect === 'deny') output = `not allowed: ${rule.reason} (the owner's rules)`
        else {
          try {
            let args: unknown = {}
            try {
              args = JSON.parse(call.value.argumentsJson)
            } catch {}
            // The owner said yes to this call: an MCP tool that asks runs once (store.ts runMcpTool).
            if (isMcpName(call.value.tool)) {
              await h.prepareMcp()
              h.markMcpApproved(callId)
            }
            const r = await h.executeTool(call.value.tool, callId, args)
            output = r.text
            content = r.content?.length ? r.content as ToolResultMessage['content'] : undefined
            isError = r.isError
          } catch (e: any) {
            output = e?.message ?? String(e)
          }
        }
        push({ type: 'tool_result', id: callId, tool: call.value.tool, output, isError })
        await withLock(name, () => h.persistToolResult(th, { role: 'toolResult', toolCallId: callId, toolName: call.value.tool, content: content ?? [{ type: 'text', text: output }], isError, timestamp: Date.now() }))
      }
      if (stopped || run.stopped || threadState.stopping) return
      const caller: Caller = { did: run.owner, via: 'session' }
      const intent = toolReply ? h.chatIntent(th)?.value : undefined
      const runSession = intent ? { ...sessionOf(h, intent), from: intent.from } : { ...sessionOf(h, {}), from: senderOf(caller, 'web') }
      const { model, auth, end } = await reserveModel(caller, h, th)
      try {
        // Its other calls (none, usually: a reply's calls run side by side) were cut off by the restart.
        await withLock(name, async () => {
          if (toolReply) await h.closeUnknownChatCalls(th, toolReply)
          else await h.closeInterrupted(th)
        })
      } catch (e) {
        end()
        throw e
      }
      if (run.stopped || threadState.stopping) { end(); return }
      runs.release(name, th)
      runs.dropControls(run.id)
      launchRun(h, caller, th, { model, auth, approval: intent ? (h.recoveredChatApproval(th) ?? 'deny') : 'ask', via: intent?.from.via ?? 'web', runSession, release: end, resume: true, run, durable: !!intent })
      launched = true
    } catch (e: any) {
      run.status = 'error'
      run.error = e?.message ?? String(e)
      log(`run ${run.id} (parked) failed: ${run.error}`)
    } finally {
      if (!launched) {
        if (run.status === 'running') run.status = 'done'
        run.finishedAt = new Date().toISOString()
        if (runs.isCurrent(run)) runs.release(name, th)
        runs.dropControls(run.id)
      }
    }
  }

  /** The agent's open requests something still waits on (in one thread, if given), newest first. */
  function pendingRequests(h: Harness, thread?: string) {
    adoptAllParked(h)
    return h
      .approvalRequests()
      // A Machine's asks wait with no run: its thread is the run, parked until they're answered.
      .filter((r) => (thread === undefined || r.value.thread === thread) && h.requestOpen(r) && (approvalWaiters.waiting(r.uri) || !!r.value.machine || !!r.value.elicitation || !!r.value.fix || !!r.value.scopeChange || r.value.tool === MESSAGE_METHOD))
      .reverse()
  }

  /** A run of the caller's, by id; someone else's is not found. */
  /** The caller's live run of `agent` that waits on the call the approve body names (peeked, so the route reads it again). */
  async function runWaitingOn(req: http.IncomingMessage, agent: string, caller: { did: string }): Promise<Run> {
    const body = await readJson(req, MAX_BODY.register)
    ;(req as { languidBody?: unknown }).languidBody = body
    const id = typeof body?.id === 'string' ? body.id : ''
    const r = runs.list().find((x) => x.owner === caller.did && x.agent === agent && x.status === 'running' && runs.controls(x.id)?.approvals.has(id))
    if (!r) throw new XrpcHttpError(404, 'RunNotFound', 'that question is no longer waiting')
    return r
  }

  function ownRun(id: unknown, caller: { did: string }) {
    const r = typeof id === 'string' ? runs.get(id) : undefined
    if (!r || r.owner !== caller.did) throw new XrpcHttpError(404, 'RunNotFound', `no run ${id}`)
    return r
  }

  /** The events of a run from `since` on, and where to continue. */
  function runStatus(r: Run, since: unknown) {
    const from = Math.max(0, Number(since ?? 0) || 0)
    const { events, ...rest } = r
    // Messages waiting for the run's next model request, so every open chat shows them.
    const waiting = r.status === 'running' ? queues.list(runKey(r.agent, r.thread)).map((m) => ({ id: m.id, text: m.text, images: m.images.length })) : []
    return { ...rest, run: r.id, events: events.slice(from), next: events.length, ...(waiting.length ? { queued: waiting } : {}) }
  }

  /** Approve an ATProto service in the agent's policy so future GET and POST calls to it run without asking. */
  /** Add a site to the agent's fetchDomains: only ever from its owner's own answer or Settings, never from Auto. */
  async function allowDomain(h: Harness, domain: string) {
    await withLock(h.entry.name, async () => {
      const next = withDomain(h.fetchDomains(), domain, true)
      if (JSON.stringify(next) !== JSON.stringify(h.fetchDomains())) await h.updateConfig({ fetchDomains: next })
    })
  }

  /** Save an XRPC method rule (Always allow on an xrpc call): that NSID, on any service, runs without asking. */
  async function allowXrpc(h: Harness, nsid: string) {
    const rule = xrpcRule(nsid, 'allow')
    await withLock(h.entry.name, async () => {
      const rules = [...h.policy().rules]
      const same = rules.findIndex((r) => isXrpcRule(r) && r.xrpc === rule.xrpc)
      if (same >= 0) rules.splice(same, 1)
      rules.unshift(rule)
      if (rules.length > SETTINGS_LIMITS.policyRules) throw invalid(`at most ${SETTINGS_LIMITS.policyRules} script rules`)
      await h.updateConfig({ policy: { rules } })
    })
  }

  async function allowService(h: Harness, service: string) {
    const rule = serviceRule(service, 'allow')
    await withLock(h.entry.name, async () => {
      const rules = [...h.policy().rules]
      const same = rules.findIndex((r) => isServiceRule(r) && r.service === rule.service)
      if (same >= 0) rules.splice(same, 1)
      rules.unshift(rule)
      if (rules.length > SETTINGS_LIMITS.policyRules) throw invalid(`at most ${SETTINGS_LIMITS.policyRules} script rules`)
      const matchesDefault = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
      await h.updateConfig({ policy: matchesDefault ? undefined : { rules } })
    })
  }

  /**
   * Save the rule an approval's "Always allow" offers, then allow that call and every other call in
   * the run waiting on something the rules now allow. Returns the rule saved.
   */
  async function saveAlways(h: Harness, r: Run, id: string, by: { by: string; via: string }): Promise<{ computer?: string; tool: string; command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }> {
    const asked = r.events.find((e) => e.type === 'approval' && e.id === id) as Extract<RunEvent, { type: 'approval' }> | undefined
    if (!asked?.always || (!asked.computer && !asked.always.service && !asked.always.xrpc && !asked.always.domain && !asked.always.mcp)) throw invalid("there's no rule to save for this call")
    const waiting = runs.controls(r.id)?.approvals
    if (asked.always.domain) {
      // The site goes on the agent's list; this fetch runs, and so does every other in the run waiting on that site.
      const domain = asked.always.domain
      await allowDomain(h, domain)
      const reason = `from now on, ${domain} opens without asking`
      waiting?.get(id)?.(true, reason)
      for (const e of [...r.events]) {
        if (e.type !== 'approval' || e.id === id || !waiting?.has(e.id) || e.tool !== WEB_FETCH_METHOD) continue
        let host: string | undefined
        try {
          host = hostOf(String(JSON.parse(e.arguments)?.url ?? ''))
        } catch {
          host = undefined
        }
        if (!hostAllowed(host, h.fetchDomains())) continue
        const req = e.request ? h.approvalRequest(e.request.slice(e.request.lastIndexOf('/') + 1)) : undefined
        if (req && h.requestOpen(req) && !answering.has(req.uri)) {
          await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved: true, by: by.by, via: by.via, createdAt: now() }).catch((err: unknown) => log(`approval for ${req.uri} not written: ${err instanceof Error ? err.message : String(err)}`))
        }
        waiting.get(e.id)?.(true, reason)
      }
      return { tool: asked.tool, domain }
    }
    if (asked.always.mcp) {
      // Always for this one MCP tool, saved in the agent's signed record. The call runs either way: the owner said yes.
      const saved = await (h.mcp?.allowAlways(asked.tool) ?? Promise.resolve(false)).catch((e: any) => (log(`${h.entry.name}: MCP mode not saved: ${e?.message ?? e}`), false))
      waiting?.get(id)?.(true, saved ? `from now on, ${asked.tool} runs without asking` : undefined)
      return { tool: asked.tool, mcp: true }
    }
    if (asked.always.service || asked.always.xrpc) {
      const service = asked.always.service
      const xrpc = asked.always.xrpc
      if (xrpc) await allowXrpc(h, xrpc)
      else if (service) await allowService(h, service)
      const reason = xrpc ? `from now on, ${xrpc} calls run without asking` : `from now on, authenticated XRPC calls to ${serviceLabel(service!)} run without asking`
      waiting?.get(id)?.(true, reason)
      const policy = h.policy()
      for (const e of [...r.events]) {
        if (e.type !== 'approval' || !waiting?.has(e.id) || e.tool !== XRPC_CALL_METHOD) continue
        let allowedNow = false
        try {
          const parsed = JSON.parse(e.arguments)
          const target = parseServiceTarget(parsed?.service)
          const xrpc = typeof parsed?.nsid === 'string' ? parsed.nsid : undefined
          allowedNow = decide(policy, { method: XRPC_CALL_METHOD, repo: 'network', service: target.canonical, xrpc, write: parsed?.method === 'POST' || parsed?.body !== undefined }).effect === 'allow'
        } catch {}
        if (!allowedNow) continue
        const req = e.request ? h.approvalRequest(e.request.slice(e.request.lastIndexOf('/') + 1)) : undefined
        if (req && h.requestOpen(req) && !answering.has(req.uri)) {
          await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved: true, by: by.by, via: by.via, createdAt: now() }).catch((err: any) => log(`approval for ${req.uri} not written: ${err?.message ?? err}`))
        }
        waiting.get(e.id)?.(true, reason)
      }
      return { tool: asked.tool, ...(xrpc ? { xrpc } : { service }) }
    }
    const rule = { computer: asked.computer!, tool: asked.tool, ...(asked.always.command ? { command: asked.always.command } : {}) }
    if (rule.command) await h.allowCommand(rule.computer, rule.command)
    else await h.allowAlways(rule.computer, rule.tool)
    const reason = rule.command ? `from now on, \`${rule.command}\` runs on ${rule.computer} without asking` : `from now on, ${rule.tool} runs on ${rule.computer} without asking`
    waiting?.get(id)?.(true, reason)
    for (const e of [...r.events]) {
      if (e.type !== 'approval' || !waiting?.has(e.id)) continue
      if (h.decideCall({ tool: e.tool, argumentsJson: e.arguments, assignedComputer: e.computer }).effect !== 'allow') continue
      // The rule answers this one too: record that, as the owner's yes.
      const req = e.request ? h.approvalRequest(e.request.slice(e.request.lastIndexOf('/') + 1)) : undefined
      if (req && h.requestOpen(req) && !answering.has(req.uri)) {
        await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved: true, by: by.by, via: by.via, createdAt: now() }).catch((err: any) => log(`approval for ${req.uri} not written: ${err?.message ?? err}`))
      }
      waiting.get(e.id)?.(true, reason)
    }
    return rule
  }

  /** What the owner's rules say about a recorded call: allow, deny or ask. */
  function ruleForCall(s: Harness, callId: string) {
    const call = s.getCall(callId)?.value
    return call ? s.decideCall(call) : { effect: 'ask' as const, reason: 'unknown call' }
  }

  const queries: Record<string, Handler> = {
    // The reply to a message sent with ai.languid.agent.message (src/messaging.ts): the sender's own only.
    [MESSAGE_REPLY_METHOD]: async (input, caller) => messageReply(caller.did, { agent: input?.agent, message: input?.message }),
    // The agent's always-allow rules: which tools run on which of its computers without asking (pi's /approvals).
    'ai.languid.computer.listPermissions': async ({ agent }, caller) => ({ rules: (await store(agent, caller.did)).alwaysAllowed() }),
    // Every permission the owner set for the agent, for the CLI: each computer's rules (its own,
    // and any left for a name it no longer has), and its script rules.
    'ai.languid.agent.getPermissions': async ({ agent }, caller) => {
      const s = await store(agent, caller.did)
      await refreshRunners(s)
      const names = [...new Set([...s.computers.keys(), ...s.allRules().map((r) => r.computer)])].sort()
      return {
        computers: names.map((computer) => ({ computer, attached: s.computers.has(computer), rules: s.rulesFor(computer) })),
        policy: s.policy(),
        defaultPolicy: s.config.policy === undefined,
      }
    },
    'ai.languid.run.list': async ({ agent }, caller) => {
      const h = await store(agent, caller.did)
      const machines = await withLock(h.entry.name, () => migrated(h))
      const [wakeups, messages] = await Promise.all([h.repo.list(NSID.wakeup), h.repo.list(NSID.message)])
      return {
        schedules: machines.filter((m) => m.value.trigger?.type === 'schedule').map(asSchedule),
        machines,
        wakeups,
        pending: pendingWakeups(wakeups, messages).map(ref),
        wakeOnJobEnd: machines.some((m) => m.value.trigger?.type === 'jobEnd' && m.value.enabled),
      }
    },
    // The agent's runs, newest first (src/runs.ts): `cursor` is the last rkey of the page before.
    'ai.languid.run.listRuns': async ({ agent, limit, cursor }, caller) => {
      const h = await store(agent, caller.did)
      const n = Math.min(100, Math.max(1, Math.floor(Number(limit)) || 50))
      const all = h.runRecords().filter((r) => typeof cursor !== 'string' || !cursor || r.rkey < cursor)
      const runs = all.slice(0, n)
      return { runs, ...(all.length > n ? { cursor: runs.at(-1)!.rkey } : {}) }
    },
    // Not ai.languid.machine.list: that's the old name of ai.languid.computer.list (LEGACY_METHODS).
    'ai.languid.machine.listMachines': async ({ agent }, caller) => listWakeups(agent, caller.did),
    'ai.languid.routines.list': async ({ agent }, caller) => listWakeups(agent, caller.did),
    'ai.languid.wakeups.list': async ({ agent }, caller) => listWakeups(agent, caller.did),
    'ai.languid.agent.describe': async ({ agent }, caller) => {
      const s = await store(agent, caller.did)
      await refreshRunners(s)
      return {
        name: s.entry.name,
        did: s.entry.agent.did,
        handle: s.entry.agent.handle,
        space: s.entry.space,
        model: { provider: s.config.provider, id: s.config.model, reasoning: s.config.reasoning ?? DEFAULT_REASONING },
        // Memory is files now; `blocks` is the same files as blocks, for apps from before.
        blocks: [...s.blocks.values()].map((b) => b.value),
        files: s.fileEntries().sort((a, b) => (a.path < b.path ? -1 : 1)),
        usage: s.usageTotals(),
        computers: [...s.computers.keys()],
        machines: [...s.computers.keys()], // for clients from before the rename
        threads: s.threads.map((t) => ({ rkey: t.rkey, title: t.value.title })),
        // The permissions mode saved on the agent (the chat's Permissions menu, pi's /permissions).
        approval: permissionsOf(s),
      }
    },
    // The agent's memory files, for its owner (src/files.ts). Every rule (paths, limits, read-only, revisions) is the store's.
    'ai.languid.file.list': async ({ agent, path }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(() => {
        const dir = normalizePath(typeof path === 'string' ? path : FILE_ROOT, { folder: true })
        const files = s.fileEntries().filter((f) => !dir || f.path === dir || f.path.startsWith(`${dir}/`)).sort((a, b) => (a.path < b.path ? -1 : 1))
        return { files: files.map((f) => ({ ...f, path: shown(f.path) })) }
      })
    },
    'ai.languid.file.read': async ({ agent, path }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(() => {
        const p = normalizePath(path)
        const r = s.files.get(p)
        if (!r) throw new Error(`no file ${shown(p)}`)
        const v = r.value
        return { path: shown(p), text: v.blob ? '' : s.documentOf(v), body: v.text ?? '', description: v.description ?? '', pinned: v.pinned === true, readOnly: v.readOnly === true, chars: (v.text ?? '').length, limit: limitOf(v), ...(v.props ? { props: v.props } : {}), ...(v.subject ? { subject: v.subject } : {}), updatedAt: v.updatedAt, uri: r.uri, cid: r.cid }
      })
    },
    'ai.languid.file.write': async ({ agent, path, text }, caller) => {
      const s = await store(agent, caller.did)
      if (typeof text !== 'string') throw invalid('text is required (a string)')
      return fileCall(async () => {
        const { rec, created } = await withLock(s.entry.name, () => s.exclusive(() => s.writeFile(path, text, { by: caller.did, via: 'api' })))
        return { path: shown(rec.value.path), created, uri: rec.uri, cid: rec.cid }
      })
    },
    'ai.languid.file.edit': async ({ agent, path, oldText, newText, insertLine, text }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(async () => {
        const how = { by: caller.did, via: 'api' as const }
        const args = insertLine !== undefined ? { command: 'insert', path, insert_line: insertLine, insert_text: text } : { command: 'str_replace', path, old_str: oldText, new_str: typeof newText === 'string' ? newText : '' }
        await withLock(s.entry.name, () => s.exclusive(() => s.memoryTool(args, how)))
        const r = s.files.get(normalizePath(path))!
        return { path: shown(r.value.path), uri: r.uri, cid: r.cid }
      })
    },
    'ai.languid.file.move': async ({ agent, from, to }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(async () => ({ moved: await withLock(s.entry.name, () => s.exclusive(() => s.renameFiles(from, to, { by: caller.did, via: 'api' }))) }))
    },
    'ai.languid.file.delete': async ({ agent, path }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(async () => ({ deleted: await withLock(s.entry.name, () => s.exclusive(() => s.deleteFiles(path, { by: caller.did, via: 'api' }))) }))
    },
    'ai.languid.file.search': async ({ agent, query, path, limit }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(() => {
        const r = s.searchMemory(query, { path, limit: typeof limit === 'number' ? limit : undefined })
        return { hits: r.hits.map((h) => ({ ...h, path: shown(h.path) })), indexing: r.indexing }
      })
    },
    'ai.languid.file.grep': async ({ agent, pattern, path, ignoreCase, limit }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(() => ({ matches: s.grepMemory(pattern, { path, ignoreCase: ignoreCase === true, limit: typeof limit === 'number' ? limit : undefined }).map((m) => ({ ...m, path: shown(m.path) })) }))
    },
    'ai.languid.file.query': async ({ agent, path, where, sort, limit, cursor }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(() => {
        const key = typeof sort === 'string' ? sort : undefined
        const r = s.queryMemory(path, { ...(where !== undefined ? { where } : {}), ...(key ? { sort: key.replace(/^-/, ''), desc: key.startsWith('-') } : {}), ...(typeof limit === 'number' ? { limit } : {}), ...(typeof cursor === 'string' ? { cursor } : {}) })
        return { files: r.rows.map((f) => ({ ...f, path: shown(f.path) })), ...(r.cursor ? { cursor: r.cursor } : {}) }
      })
    },
    'ai.languid.file.listRevisions': async ({ agent, path }, caller) => {
      const s = await store(agent, caller.did)
      return fileCall(async () => ({ revisions: (await s.listRevisions(path)).map((r) => ({ ...r, path: shown(r.path) })) }))
    },
    'ai.languid.file.restoreRevision': async ({ agent, rkey }, caller) => {
      const s = await store(agent, caller.did)
      if (typeof rkey !== 'string' || !rkey) throw invalid('rkey is required')
      return fileCall(async () => {
        const r = await withLock(s.entry.name, () => s.exclusive(() => s.restoreRevision(rkey, { by: caller.did, via: 'api' })))
        return { path: shown(r.value.path), uri: r.uri, cid: r.cid }
      })
    },
    // A thread as apps draw it: the owner's messages, routine starts, task results, and replies with their steps.
    'ai.languid.thread.getItems': async ({ agent, thread }, caller) => {
      const h = await store(agent, caller.did)
      if (typeof thread !== 'string') throw invalid('thread must be a thread record key')
      requireThread(h, thread)
      return appItems(h, thread, caller.did)
    },
    // The agent's threads, most recently active first (pi's /threads).
    // Each with its state as the shell draws it (running, waiting on you, failed), for apps (thin clients).
    'ai.languid.thread.list': async ({ agent }, caller) => {
      const h = await store(agent, caller.did)
      return { threads: h.threadList({ runs: true }).map((t) => ({ ...t, ...threadShell(h.entry.name, t.rkey) })) }
    },
    // Home for apps: the greeting, the day's ideas for this agent, and every agent with its state (src/home-page.ts says it the same).
    'ai.languid.home.get': async ({ agent, zone }, caller) => {
      const h = await store(agent, caller.did)
      const tz = typeof zone === 'string' && zone ? zone : 'UTC'
      const now = Date.now()
      const names = agentsOf(reads.view(), caller.did)
      const states = agentStates(names)
      return {
        greeting: `${partOfDay(now, tz)}, ${ownerName(caller.handle ?? '')}`,
        ideas: homeSuggestions(h, caller.did, tz, now),
        agents: names.map((n) => ({ name: n, state: states[n].state, ...(states[n].thread ? { thread: states[n].thread } : {}) })),
      }
    },
    // A thread as an ATIF trajectory (src/atif.ts), its task threads embedded: the owner's only, like every private read.
    'ai.languid.conversation.exportTrajectory': async ({ agent, thread, format }, caller) => {
      if (format !== undefined && format !== 'atif') throw invalid('format must be atif')
      const h = await store(agent, caller.did)
      if (typeof thread !== 'string' || !h.threads.some((t) => t.rkey === thread)) throw new XrpcHttpError(404, 'ThreadNotFound', 'no such thread')
      return { trajectory: await h.exportTrajectory(thread) }
    },
    // What pi's idle watcher asks (as the chat page asks /tasks): tasks out from a thread, and the
    // service-side run answering in it now (a finished task's result waking it, say).
    'ai.languid.thread.activity': async ({ agent, thread }, caller) => {
      const h = await store(agent, caller.did)
      if (typeof thread !== 'string' || !h.threads.some((t) => t.rkey === thread)) throw new XrpcHttpError(404, 'ThreadNotFound', 'no such thread')
      const pending = (reads.view().tasks ?? []).filter((t) => t.agent === agent && t.parent === thread).length
      const last = runs.list().findLast((r) => r.agent === agent && r.thread === thread)?.id ?? ''
      return { pending, run: runs.activeFor(agent, thread)?.id ?? '', last }
    },
    // Models this service can call (it has credentials for their provider). Clients offer these
    // for an agent's model; calls themselves go through ai.languid.model.stream.
    // Registered computers and whether their runners are connected.
    'ai.languid.computer.list': async (_input, caller) => {
      const state = reads.view()
      const computers = Object.entries(state.runners).filter(([key]) => runnerOwner(state, key) === caller.did).map(([key, r]) => ({
        name: r.name,
        online: hub.online(key),
        lastSeenAt: hub.lastSeen(key),
        registeredAt: r.registeredAt,
        legacy: !r.tokenHash || undefined,
        ...(r.labels ? { labels: r.labels } : {}),
      }))
      return { computers, machines: computers } // `machines` for clients from before the rename
    },
    // The owner's open reusable join codes: id, uses, expiry, labels. Never the codes themselves.
    'ai.languid.computer.tokens': async (_input, caller) => ({ tokens: joinTokens(caller.did) }),
    // The model menu for apps, grouped as the web's is: favorites, Languid's own, recent, then the rest; with the
    // agent's current model and reasoning (thin clients: apps draw this and send the pick to agent.setModel).
    'ai.languid.model.picker': async ({ agent }, caller) => {
      const h = await store(agent, caller.did)
      const available = await offeredTo(caller.did, h.entry.name, await keepRunnable(h, caller.did).catch(() => []))
      const item = pickerModel(caller.did)
      const prefs = reads.preferences(caller.did)
      const key = (m: { provider: string; id: string }) => `${m.provider}/${m.id}`
      const seen = new Set<string>()
      const pick = (keys: string[]) =>
        keys.flatMap((k) => {
          const m = available.find((x) => key(x) === k)
          if (!m || seen.has(k)) return []
          seen.add(k)
          return [item(m)]
        })
      const groups = [
        { label: 'Favorites', models: pick(canonicalModelIds(prefs?.favoriteModels)) },
        { label: 'Languid', models: pick(houseModels()) },
        { label: 'Recent', models: pick(canonicalModelIds(prefs?.recentModels)) },
        { label: 'All models', models: pick(available.map(key)) },
      ].filter((g) => g.models.length)
      const cur = available.find((m) => m.provider === h.config.provider && m.id === h.config.model)
      return {
        current: { ...(cur ? item(cur) : { provider: h.config.provider, id: h.config.model, name: h.config.model }), reasoning: h.config.reasoning ?? DEFAULT_REASONING },
        groups,
      }
    },
    'ai.languid.model.list': async (_input, caller) => {
      const models = await (await ownerModels(caller.did)).getAvailable()
      return {
        models: models.map((m) => ({
          provider: m.provider,
          id: m.id,
          name: m.name,
          reasoning: m.reasoning,
          input: m.input,
          cost: m.cost,
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
        })),
      }
    },
    // Status and events of a service-side run, from event `since` on.
    'ai.languid.agent.getRun': async ({ run, since }, caller) => runStatus(ownRun(run, caller), since),
    // Calls waiting for the owner's yes: open requests something still waits on, newest first.
    'ai.languid.approval.list': async ({ agent, thread }: ApprovalListParams, caller) => {
      const h = await store(agent, caller.did)
      if (thread !== undefined && typeof thread !== 'string') throw invalid('thread must be a thread record key')
      // Who asks, as the web's cards say it: the handle for the owner's own account, else its name.
      const who = isOwnAccountAgent(h.entry.agent.did, caller.did) ? h.entry.agent.handle : displayNameOf(h.entry)
      const approvals = pendingRequests(h, thread as string | undefined)
        .filter((r) => caller.via !== 'app' || !approvalWaiters.stream(r.uri))
        .map((r) => ({
          // The card in words, so apps draw it and decide nothing (src/app-view.ts).
          ...approvalWords(who, r.value),
          uri: r.uri,
          cid: r.cid,
          thread: r.value.thread,
          call: r.value.call,
          ...(r.value.n !== undefined ? { n: r.value.n, method: r.value.method } : {}),
          tool: r.value.tool,
          arguments: r.value.arguments,
          ...(r.value.intention ? { intention: r.value.intention } : {}),
          ...(r.value.computer ? { computer: r.value.computer } : {}),
          ...(r.value.always ? { always: r.value.always } : {}),
          ...(r.value.machine ? { machine: r.value.machine } : {}),
          ...(r.value.elicitation ? { elicitation: r.value.elicitation } : {}),
          expiresAt: r.value.expiresAt,
          createdAt: r.value.createdAt,
          ...(approvalWaiters.run(r.uri) ? { run: approvalWaiters.run(r.uri)!.run } : {}),
        }))
      return { approvals }
    },
    // The full transcript for the next model request: system message (prompt, blocks, tools), then the thread.
    'ai.languid.agent.getContext': async ({ agent, thread, ...session }, caller) => {
      const s = await store(agent, caller.did)
      await refreshRunners(s)
      const th = requireThread(s, thread)
      // Context is also used to redraw chat history. A fresh store (or an
      // evicted image cache) has blob refs but no bytes until we load them.
      await s.prepareThread(th)
      await s.loadImages(th)
      return { messages: s.compileTranscript(th, undefined, sessionOf(s, session)) }
    },
  }

  // Who the caller is, and ending a login session.
  queries['ai.languid.session.get'] = async (_input, caller) => {
    const state = reads.view()
    const o = state.owners?.[caller.did]
    const budget = o?.budgetUsd !== undefined ? { budgetUsd: o.budgetUsd, spentUsd: Number((o.spentUsd ?? 0).toFixed(4)) } : {}
    // agentHandles: each agent's handle by name, so `languid chat <handle>` needs no describe per agent.
    const mine = Object.values(state.agents).filter((a) => a.owner === caller.did)
    const agentHandles = Object.fromEntries(mine.map((a) => [a.name, a.agent.handle]))
    // agentLabels: what an app calls each agent, as the web's switcher does: the handle for one on the owner's own
    // account, else its display name or name. A self agent's name (cameron-stream) is a key, never shown (Cameron, 2026-12-09).
    const agentLabels = Object.fromEntries(mine.map((a) => [a.name, isOwnAccountAgent(a.agent.did, caller.did) ? a.agent.handle : displayNameOf(a)]))
    return { did: caller.did, handle: caller.handle, via: caller.via, agents: agentsOf(state, caller.did), agentHandles, agentLabels, ...budget }
  }

  // The owner's model connections, as Model connections (/settings/models) shows them, for
  // `languid connect` and pi's /connect. ChatGPT and Grok sign in with the provider's device code;
  // Claude and OpenRouter take an API key. Never returns a credential, only a key's last characters.
  const connectionList = async (did: string) => {
    const plan = (c: SubscriptionConnection) => ({ status: c.status, ...(c.status === 'pending' && c.code && c.url ? { code: c.code, url: c.url } : {}) })
    const key = (c: ReturnType<typeof claude.status>) => (c.status === 'connected' ? { status: c.status, hint: c.hint } : { status: c.status })
    return [
      { id: 'chatgpt', name: 'ChatGPT', kind: 'device', ...plan(await chatgpt.status(did, CODEX)) },
      { id: 'grok', name: 'Grok', kind: 'device', ...plan(await chatgpt.status(did, XAI)) },
      { id: 'claude', name: 'Claude', kind: 'key', ...key(claude.status(did)) },
      { id: 'openrouter', name: 'OpenRouter', kind: 'key', ...key(openrouter.status(did)) },
      { id: 'gemini', name: 'Gemini', kind: 'key', ...key(gemini.status(did)) },
      { id: 'vertex', name: 'Vertex AI', kind: 'key', ...key(vertex.status(did)) },
    ]
  }
  const connectionId = (v: unknown) => {
    if (v !== 'chatgpt' && v !== 'grok' && !(typeof v === 'string' && isKeyId(v))) throw invalid('provider must be chatgpt, grok, claude, openrouter, gemini or vertex')
    return v as 'chatgpt' | 'grok' | KeyId
  }
  const connectionLimit = (did: string) => {
    const retry = limit('signIn', did)
    if (retry) throw new XrpcHttpError(429, 'RateLimitExceeded', `too many sign-ins; try again in ${retry}s`)
  }
  /** One of the owner's own model servers (custom-endpoints.ts), for the CLI. Never the key: its last characters. */
  const serverView = (e: EndpointView) => ({
    id: e.id,
    name: e.name,
    baseUrl: e.baseUrl,
    auth: e.auth,
    hint: e.hint,
    models: e.models.map((m) => ({ id: m.id, name: m.name, value: `${e.provider}/${m.id}` })),
    contextWindow: e.contextWindow,
    maxTokens: e.maxTokens,
    reasoning: e.reasoning,
    images: e.images,
  })
  // The account an agent operates, app by app (src/account-apps.ts): owner only, read through the agent's own session.
  const operated = async (agent: unknown, caller: Caller) => {
    const h = await store(agent, caller.did)
    return { self: { did: h.entry.agent.did, handle: h.entry.agent.handle }, call: h.session.call.bind(h.session) }
  }
  const asBadRequest = <T>(p: Promise<T>) => p.catch((e: unknown) => { throw e instanceof XrpcHttpError || e instanceof XrpcError ? e : invalid(e instanceof Error ? e.message : String(e)) })
  queries['ai.languid.account.listApps'] = async ({ agent }, caller) => {
    const { self, call } = await operated(agent, caller)
    return { did: self.did, apps: (await listApps(call, self.did)).map(({ id, ...a }) => ({ ...a, namespace: id })) }
  }
  queries['ai.languid.account.listRecords'] = async ({ agent, collection, limit, cursor }, caller) => {
    const { self, call } = await operated(agent, caller)
    return asBadRequest(listOwnRecords(call, self, { collection, limit: limit === undefined ? undefined : Number(limit), cursor }))
  }
  queries['ai.languid.account.listChanges'] = async ({ agent, limit, run }, caller) => {
    const h = await store(agent, caller.did)
    const n = Math.min(100, Math.max(1, Number(limit) || 25))
    const list = newestFirst(h.accountChangeLog().list()).filter((c) => !run || c.value.run === run)
    return { changes: list.slice(0, n).map(({ rkey, value }) => ({ change: rkey, ...value })) }
  }
  queries['ai.languid.account.getRecord'] = async ({ agent, uri }, caller) => {
    const { self, call } = await operated(agent, caller)
    return asBadRequest(getOwnRecord(call, self, { uri }))
  }
  queries['ai.languid.connection.list'] = async (_input, caller) => ({ connections: await connectionList(caller.did), servers: customEndpoints.list(caller.did).map(serverView) })

  // Inviting owners and setting their budgets: the installation owner only.
  const requireInstallOwner = (caller: Caller) => {
    if (!isAdmin(caller.did, reads.installOwner())) throw new XrpcHttpError(403, 'Forbidden', 'only the installation owner or an admin can do this')
    if (caller.apiKey) throw browserSessionRequired('use admin methods')
  }
  const usd = (v: unknown, what: string) => {
    if (v === undefined || v === null) return undefined
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100_000) throw invalid(`${what} must be a number of US dollars`)
    return v
  }
  /** An owner's budget: dollars, or undefined only when asked for in so many words, since no budget means unlimited spend on the service's keys. */
  const budgetOrUnlimited = (budgetUsd: unknown, unlimited: unknown) => {
    const amount = usd(budgetUsd, 'budgetUsd')
    if (unlimited === true) {
      if (amount !== undefined) throw invalid('pass budgetUsd or unlimited, not both')
      return undefined
    }
    if (amount === undefined) throw invalid('budgetUsd is required; pass unlimited: true for no budget')
    return amount
  }
  // Error reports (src/telemetry.ts). The owner sees and decides about their agents' reports; the
  // recipient sees the reports owners shared with them, and only those.
  const ownAgent = (agent: unknown, caller: Caller) => {
    if (typeof agent !== 'string' || !agent) throw invalid('agent is required')
    if (reads.agent(agent)?.owner !== caller.did) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${agent}"`)
    return agent
  }
  async function agentAppPasswordOperation(agent: unknown, caller: Caller, operation: AppPasswordOperation, input?: unknown) {
    const state = reads.view()
    const entry = typeof agent === 'string' ? Object.values(state.agents).find((a) => a.name === agent || a.agent.handle === agent || a.agent.did === agent) : undefined
    if (!entry || !caller.did || caller.via === 'app' || (entry.owner ?? installOwner(state)) !== caller.did) {
      throw new XrpcHttpError(404, 'AgentNotFound', 'No agent found.')
    }
    if (entry.self) throw new XrpcHttpError(403, 'Forbidden', 'This agent is your own account. Make app passwords where your account is hosted.')
    if (operation === 'create' && isOpsAgent(state, entry.name)) {
      throw new XrpcHttpError(403, 'Forbidden', "App passwords can't be created for the ops account.")
    }
    const name = operation === 'list' ? undefined : appPasswordName(input)
    if (operation !== 'list' && !name) throw invalid(APP_PASSWORD_NAME_HELP)
    try {
      const session = await agentSession(state, entry)
      return await manageAppPasswords(session.call.bind(session), operation, name)
    } catch {
      // PDS failures can include arbitrary response text. Never log or return the original error.
      throw new XrpcHttpError(502, 'AppPasswordFailed', `Could not ${operation} ${operation === 'list' ? 'app passwords' : 'the app password'}. Check the name and try again.`)
    }
  }
  queries[APP_PASSWORD_NSIDS.list] = (input, caller) => agentAppPasswordOperation(input?.agent, caller, 'list')

  async function appPasswordsRequest(segment: string, req: http.IncomingMessage, res: http.ServerResponse, ip: string, send: (status: number, body: unknown) => void) {
    const who = logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    res.setHeader('cache-control', 'no-store')
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who) return send(401, { error: 'AuthRequired', message: 'Sign in first.' })
    const method = req.method ?? ''
    if (!Object.hasOwn(APP_PASSWORD_OPERATIONS, method)) return send(405, { error: 'MethodNotAllowed' })
    const operation = APP_PASSWORD_OPERATIONS[method as keyof typeof APP_PASSWORD_OPERATIONS]
    try {
      let input
      if (operation !== 'list') {
        if (!logins!.sameOrigin(req.headers.origin)) throw new XrpcHttpError(403, 'Forbidden', 'Send this request from Languid.')
        if (!/^application\/json(;|$)/i.test(req.headers['content-type'] ?? '')) throw invalid('Send JSON.')
        input = await readJson(req, 2048)
      }
      let agent = ''
      try { agent = decodeURIComponent(segment) } catch {}
      send(200, await agentAppPasswordOperation(agent, { did: who.did, via: 'session' }, operation, input?.name))
    } catch (e) {
      if (e instanceof XrpcHttpError) return send(e.status, { error: e.error, message: e.message })
      return send(500, { error: 'InternalServerError', message: 'Could not manage app passwords.' })
    }
  }
  /**
   * A recording in, its text out, billed to the owner's credit under `agent` (an agent of theirs).
   * Shared by the chat's POST /agents/<name>/transcribe and ai.languid.voice.transcribe; both callers
   * take the model rate limit first.
   */
  async function transcribeFor(agent: string, caller: Caller, input: VoiceTranscribeInput | undefined): Promise<{ text: string }> {
    if (!canTranscribe()) throw new XrpcHttpError(501, 'NotConfigured', 'voice messages are not set up on this service')
    const { audio, mimeType, seconds: heard } = input ?? {}
    const type = audioType(mimeType)
    if (!type) throw invalid('record WebM, Ogg, MP4, MP3 or WAV audio')
    if (typeof audio !== 'string' || !audio) throw invalid('audio is base64')
    const bytes = Buffer.from(audio, 'base64')
    if (!bytes.length) throw invalid('audio is empty')
    if (bytes.length > MAX_AUDIO_BYTES) throw invalid(`a recording is at most ${MAX_AUDIO_BYTES / 1024 / 1024} MB`)
    const refusal = transcribeRefusal(reads.view(), caller.did)
    if (refusal) throw new XrpcHttpError(402, 'BudgetExhausted', refusal)
    const { text, seconds, model, cost } = await (opts.transcribe ?? transcribe)(bytes, type).catch((e) => {
      log(`transcribe for ${caller.handle ?? caller.did} failed: ${e?.message ?? e}`)
      throw new XrpcHttpError(502, 'TranscriptionFailed', "couldn't turn that recording into text; try again")
    })
    const billed = Number.isFinite(seconds) ? seconds : Math.min(MAX_SECONDS, Math.max(1, Number(heard) || 1))
    chargeVoice(caller.did, agent, Math.min(billed, MAX_SECONDS * 2), { model, cost })
    return { text }
  }
  /** Bills `seconds` of transcription to `owner` under `agent`. */
  function chargeVoice(owner: string, agent: string, seconds: number, used: Pick<Transcribed, 'model' | 'cost'>) {
    const state = readState()
    chargeTranscription(state, owner, agent, seconds, new Date(), process.env, used)
    saveState(state)
  }
  /**
   * A voice message or audio file heard in a chat app (Telegram, Discord, Colibri), as text for
   * `agent`, billed to `owner`'s credit like the composer's mic. Never throws: the agent reads why
   * there's no transcript and can say so (Cameron, 2026-12-09: a Telegram voice message got "I can't
   * listen to voice messages").
   */
  async function transcribeHeard(owner: string, agent: string, audio: Buffer, mimeType: string, heard?: number): Promise<Heard> {
    if (!canTranscribe()) return { error: 'voice messages are not set up on this service' }
    const type = audioType(mimeType)
    if (!type) return { error: `${String(mimeType || 'this kind of audio').slice(0, 40)} isn't a format it reads` }
    if (!audio.length) return { error: 'it was empty' }
    if (audio.length > MAX_AUDIO_BYTES) return { error: `it's over ${MAX_AUDIO_BYTES / 1024 / 1024} MB` }
    if (heard && heard > MAX_HEARD_SECONDS) return { error: `it's over ${MAX_HEARD_SECONDS / 60} minutes` }
    if (transcribeRefusal(reads.view(), owner)) return { error: "the owner's credit on Languid has run out" }
    try {
      const { text, seconds, model, cost } = await (opts.transcribe ?? transcribe)(audio, type)
      const billed = Number.isFinite(seconds) ? seconds : Math.max(1, Number(heard) || 1)
      chargeVoice(owner, agent, Math.min(billed, MAX_HEARD_SECONDS), { model, cost })
      return { text }
    } catch (e) {
      log(`transcribe heard audio for ${agent} failed: ${e instanceof Error ? e.message : String(e)}`)
      return { error: 'the speech-to-text service failed' }
    }
  }
  // ---- web search and fetch (src/web-search.ts) ----------------------------------------------------
  // Agents search through st.webHost; outside clients through ai.languid.web.search and
  // ai.languid.web.fetch. Both bill the owner's credit at the provider's price plus 5%, or nothing on
  // the owner's own key. Outside callers search only with providers whose `resale` is true, or on
  // the owner's own key.
  async function searchFor(owner: string, agent: string, query: string, count: number, signal?: AbortSignal, outside = false): Promise<{ provider: string; results: SearchResult[] }> {
    const provider = searchProviderFor(reads.view(), owner, process.env, outside)
    if (!provider && outside && providersFor(reads.view(), owner).length) throw new XrpcHttpError(403, 'SearchUnavailable', "Outside apps can search only with your own key. Add one under Web search on Model connections (/settings/models).")
    if (!provider) throw new XrpcHttpError(501, 'NotConfigured', 'web search is not set up on this service')
    const own = ownSearchKey(reads.view(), owner, provider.id)
    const refusal = own ? undefined : searchRefusal(reads.view(), owner)
    if (refusal) throw new XrpcHttpError(402, 'BudgetExhausted', refusal)
    const results = await (opts.webSearch ?? webSearch)(provider, query, count, process.env, fetch, signal, own).catch((e: any) => {
      if (e instanceof SearchError && e.status === 400) throw invalid(e.message)
      log(`search for ${agent} on ${provider.backing ? `languid (${provider.backing})` : provider.id}${own ? ' (own key)' : ''} failed: ${e?.message ?? e}`)
      throw new XrpcHttpError(502, 'SearchFailed', own && e instanceof SearchError && (e.status === 401 || e.status === 403) ? `${provider.name} didn't accept your own key; check it under Web search on Model connections (/settings/models)` : 'the search failed; try again')
    })
    const state = readState()
    chargeSearch(state, owner, agent, provider, new Date(), !!own, results.length)
    saveState(state)
    return { provider: provider.name, results }
  }
  async function fetchFor(url: string, maxChars: number, signal?: AbortSignal) {
    // On a job worker when one is already polling (remote-jobs.ts): the download and the HTML-to-text happen there,
    // and the service only checks the answer. Nothing to sign or write: a page is a GET, the tool call was allowed here.
    if (remoteJobsQueue && !opts.webFetch) {
      const there = (await remoteJobsQueue.submit('fetch', { url, maxChars }, { agent: '(web)', space: '' }, signal, { warmOnly: true, claimWaitMs: 5_000 }).catch((e: unknown) => {
        // Aborted while waiting: the fetch below sees the same signal.
        log(`web fetch job: ${e instanceof Error ? e.message : e}`)
        return undefined
      })) as import('./job-worker.ts').FetchResult | undefined
      if (there && 'refused' in there && typeof there.refused === 'string') throw invalid(there.refused)
      if (there && 'failed' in there && typeof there.failed === 'string') throw new XrpcHttpError(502, 'FetchFailed', `couldn't read that page: ${there.failed}`)
      const page = there && 'page' in there ? (there.page as Awaited<ReturnType<typeof webFetch>>) : undefined
      if (page && typeof page.text === 'string' && typeof page.url === 'string') return { ...page, text: page.text.slice(0, FETCH_MAX_CHARS) }
    }
    try {
      return await (opts.webFetch ?? webFetch)(url, maxChars, signal)
    } catch (e: any) {
      if (e instanceof FetchError) throw invalid(e.message)
      throw new XrpcHttpError(502, 'FetchFailed', `couldn't read that page: ${e?.message ?? e}`)
    }
  }
  // `query` is q's older name, still read for clients that send it.
  queries['ai.languid.web.search'] = async ({ q, query, count, agent }: WebSearchParams & { query?: unknown }, caller) => {
    const name = agent ? ownAgent(agent, caller) : '(api)'
    const text = typeof (q ?? query) === 'string' ? String(q ?? query) : ''
    if (!text.trim()) throw invalid('q is required')
    return searchFor(caller.did, name, text, Number(count) || 8, undefined, true)
  }
  queries['ai.languid.web.fetch'] = async ({ url, maxChars }: WebFetchParams) => fetchFor(String(url ?? ''), Number(maxChars) || FETCH_MAX_CHARS)
  queries['ai.languid.web.listProviders'] = async (_input, caller) => {
    const state = reads.view()
    const chosen = searchProviderFor(state, caller.did)
    const own = ownSearchKeys(state, caller.did)
    // resale: whether ai.languid.web.search can use it on Languid's key; agents' own searches can
    // use any. ownKey: the caller's own key, which works everywhere and costs no credit.
    return {
      providers: providersFor(state, caller.did).map((p) => ({ id: p.id, name: p.name, priceUsd: own[p.id] ? '0.000000' : managedPrice(p.priceUsd).toFixed(6), selected: p.id === chosen?.id, resale: p.resale, ownKey: !!own[p.id] })),
    }
  }

  // ---- notifications (src/notify.ts) ----------------------------------------------------------------
  const notifyLimiter = new NotifyLimiter()
  const pendingNotices = new PendingNotices()
  const serviceOrigin = () => ('origin' in signIn ? signIn.origin : opts.url ?? DEFAULT_SERVICE)
  /**
   * The address other computers reach this service at, for the install script and join commands:
   * LANGUID_COMPUTERS_URL (a self-hosted install on 127.0.0.1 whose runners are elsewhere on the
   * network, like http://192.168.1.5:2590), else the service's own address.
   */
  const computersOrigin = () => process.env.LANGUID_COMPUTERS_URL?.trim().replace(/\/+$/, '') || lanOrigin() || serviceOrigin()
  /**
   * One-time sign-in links for a self-hosted install (`languid admin sign-in-link`): by the hash of
   * their token, each for the installation owner or an admin, single use, SIGN_IN_LINK_TTL_MS. In
   * memory only, so a restart ends them all.
   */
  const signInLinks = new Map<string, { did: string; handle: string; expires: number }>()
  const signInLinksOn = () => process.env.LANGUID_SELFHOST === '1' && !process.env.FLY_APP_NAME
  /** Remote MCP servers (src/mcp-host.ts): sign-ins sealed under the service's home, every request SSRF-checked. */
  let mcpHostOnce: McpHost | undefined
  /** Connect knotless (and other apps) for hosted agents: walks waiting on their owner's approval (src/mcp-connect.ts). */
  const pendingConnects = new PendingConnects()
  /**
   * MCP calls parked on a server's task (src/mcp-tasks.ts): polled on the wakeup tick, and each
   * result delivered into its thread as a message that wakes the agent.
   */
  /** How long the owner has to answer an MCP server's question before the server hears "cancel". */
  const MCP_QUESTION_MS = 24 * 60 * 60_000
  const mcpTaskWatch = new McpTaskWatch({
    list: () => (reads.view().mcpTasks ?? []) as readonly ParkedMcpTask[],
    update: (change) => {
      const st = readState()
      const next = change([...(st.mcpTasks ?? [])])
      if (next.length) st.mcpTasks = next
      else delete st.mcpTasks
      saveState(st)
    },
    poll: (t, signal) => mcpHost().task(t.principal ?? t.owner, t.url, t.taskId ?? '', signal),
    cancel: (t, signal) => (t.taskId ? mcpHost().cancelTask(t.principal ?? t.owner, t.url, t.taskId, signal) : Promise.resolve()),
    respond: (t, answers, signal) => mcpHost().updateTask(t.principal ?? t.owner, t.url, t.taskId ?? '', answers, signal),
    retry: async (t, answers, signal) => {
      const h = await store(t.agent, null)
      await h.hydrate(t.thread)
      const call = h.calls.find((c) => c.rkey === t.call)
      if (!call) throw new Error('the call is gone from the thread')
      if (!h.mcp?.has(call.value.tool)) await h.prepareMcp()
      const target = h.mcp?.callTarget?.(call.value.tool, withoutIntention(JSON.parse(call.value.argumentsJson || '{}')))
      if (!target || target.slug !== t.slug || target.tool !== t.tool) throw new Error(`${t.slug}/${t.tool} is no longer one of the agent's tools`)
      return mcpHost().call(t.owner, t.url, t.tool, target.args, signal, t.agent, 0, { elicitation: true, inputResponses: answers, ...(t.requestState !== undefined ? { requestState: t.requestState } : {}) })
    },
    ask: async (t, key, e) => {
      const h = await store(t.agent, null)
      await h.hydrate(t.thread)
      const call = h.calls.find((c) => c.rkey === t.call)
      if (!call) throw new Error('the call is gone from the thread')
      const rec = await h.writeApprovalRequest(
        {
          thread: t.thread,
          call: { uri: call.uri, cid: call.cid },
          tool: call.value.tool,
          arguments: call.value.argumentsJson,
          mcp: { server: t.slug, tool: t.tool, where: t.where },
          elicitation: e.mode === 'form' ? { key, mode: 'form', message: e.message, schema: e.schema } : { key, mode: 'url', message: e.message, url: e.url },
          expiresAt: new Date(Date.now() + MCP_QUESTION_MS).toISOString(),
          createdAt: now(),
        },
        true,
      )
      const name = displayNameOf(h.entry)
      void notifyOwner(t.agent, `${t.where} has a question`, `${name}'s call to ${t.tool} on ${t.where} waits on your answer. Answer it in your Inbox: ${serviceOrigin()}/inbox`).catch((err) =>
        log(`${t.agent}: question from ${t.slug} not sent to channels: ${err instanceof Error ? err.message : String(err)}`),
      )
      return rec.rkey
    },
    answer: async (t, request) => {
      const h = await store(t.agent, null)
      const req = h.approvalRequest(request)
      if (!req) return { action: 'cancel' }
      const a = h.approvalOf(request)
      if (!a) return Date.parse(req.value.expiresAt) <= Date.now() ? { action: 'cancel' } : undefined
      const el = a.value.elicitation
      if (!el) return { action: a.value.approved ? 'accept' : 'decline' }
      let content: Record<string, unknown> | undefined
      try {
        content = el.content ? JSON.parse(el.content) : undefined
      } catch {
        content = undefined
      }
      return { action: el.action, ...(el.action === 'accept' && content ? { content } : {}) }
    },
    threadExists: async (t) => !!reads.agent(t.agent) && (await store(t.agent, null)).threads.some((x) => x.rkey === t.thread),
    deliver: async (t, text) => {
      const h = await store(t.agent, null)
      const from = { did: h.entry.agent.did, via: 'task' }
      try {
        await startRun({ did: t.owner, via: 'token' }, { agent: t.agent, prompt: text, thread: t.thread, via: t.via, from }, t.approval)
      } catch (e) {
        // No run (the owner is out of credit, say): the result still lands in the thread.
        await withLock(t.agent, () => h.persistUser(t.thread, { role: 'user', content: text, timestamp: Date.now() }, from))
        log(`${t.agent}: mcp task result delivered to ${t.thread} without a run: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
    log,
  })

  function mcpHost(): McpHost {
    return (mcpHostOnce ??= new McpHost({
      creds: new McpCredentials(path.join(home(), 'mcp-auth')),
      fetch: opts.mcpFetch ?? guardedMcpFetch({ selfOrigins: [serviceOrigin(), ...(opts.url ? [opts.url] : []), DEFAULT_SERVICE], trusted: opts.mcpTrusted }),
      origin: serviceOrigin,
      ops: (e) => ops.event({ level: e.level, kind: 'mcp', ...(e.subject ? { subject: e.subject } : {}), message: e.message }),
    }))
  }
  /** The channels deps for one owner (and agent, for Discord). */
  const channelDeps = (did: string, agent: string): ChannelDeps => ({
    state: readState(),
    did,
    agent,
    env: process.env,
    hasDiscord: !!agent && discord.reach(agent, '').bot,
    discordDm: agent ? (text) => discord.dmOwner(agent, text) : undefined,
    telegramDm: telegram.canNotify(did, agent) ? (from, title, text) => telegram.dmOwner(did, agent, from, title, text) : undefined,
    pending: pendingNotices,
    fetch: opts.notifyFetch ?? fetch,
    dropDevice: (id) => {
      const st = readState()
      if (removePushDevice(st, did, id)) saveState(st)
    },
  })
  /** Account email (src/account-email.ts): the service's comail sender, and telemetry with the kind and outcome only. */
  const accountMailDeps: MailDeps = {
    fetch: opts.notifyFetch ?? fetch,
    telemetry: (kind, outcome, detail) => {
      if (opts.ops) ops.event({ level: outcome === 'sent' || outcome === 'off' ? 'info' : 'warn', kind: 'other', message: `account email ${kind}: ${outcome}${detail && outcome !== 'off' ? ` (${detail})` : ''}` })
    },
  }
  /** Email owners whose credit just ran low or out, once per crossing (src/account-email.ts checkCredit). */
  let creditCheckBusy = false
  async function checkCreditEmails() {
    if (creditCheckBusy || !comailConfig()) return
    creditCheckBusy = true
    try {
      const r = await checkCredit({ read: readState, save: saveState, origin: serviceOrigin(), deps: accountMailDeps })
      if (r.marked) log(`account email: ${r.marked} credit crossing(s), ${r.sent} emailed`)
    } catch (e) {
      log(`account email: credit check failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      creditCheckBusy = false
    }
  }
  async function notifyOwner(agent: string, title: string, text: string): Promise<{ sent: string[]; note: string }> {
    const entry = reads.agent(agent)
    if (!entry) throw new Error('no such agent')
    const owner = entry.owner ?? reads.installOwner()
    if (!title.trim() || !text.trim()) throw new Error('title and text are required')
    const deps = channelDeps(owner, agent)
    const s = settingsOf(deps.state, owner)
    if (!CHANNELS.some((c) => isOn(s, c.id) && c.attached(deps))) {
      return { sent: [], note: 'Not sent: your owner has no notification channels set up. They can add Discord, Telegram, email or their browser on Settings, Notifications. Tell them in conversation instead.' }
    }
    const limited = notifyLimiter.take(agent)
    if (limited) return { sent: [], note: `Not sent: ${limited}.` }
    const n = notice(agent, displayNameOf(entry), title, text, `${serviceOrigin()}${agentBase(agent)}`)
    const r = await deliver(deps, n)
    log(`${agent} notified its owner: ${r.sent.join(', ') || 'nowhere'}${r.failed.length ? `; failed: ${r.failed.map((f) => `${f.channel} (${f.error})`).join(', ')}` : ''}`)
    if (!r.sent.length) return { sent: [], note: `Not sent: ${r.failed.map((f) => `${f.channel}: ${f.error}`).join('; ')}` }
    return { sent: r.sent, note: `Sent to ${r.sent.join(', ')}.${r.failed.length ? ` Not sent to ${r.failed.map((f) => f.channel).join(', ')}.` : ''}` }
  }

  queries['ai.languid.telemetry.getStatus'] = async ({ agent }, caller) => (await telemetryOf(ownAgent(agent, caller))).status()
  /** The installation owner also reads what's shared with the ops account, the feedback destination. */
  const readsAs = (did: string) => (did === reads.installOwner() ? maintainerDids() : [did])
  queries['ai.languid.telemetry.listShared'] = async ({ limit }, caller) => ({ agents: await sharedWith(readsAs(caller.did), Math.min(500, Math.max(1, Number(limit) || 100))) })
  /** The reports owners have shared with any of `dids`: only agents whose owner said yes and which have that recipient as a member. */
  async function sharedWith(dids: string[], n: number) {
    const state = reads.view()
    const agents: { agent: string; handle: string; reports: (ErrorReport & { rkey: string })[]; feedback: (FeedbackItem & { uri: string; cid: string })[] }[] = []
    for (const [name, entry] of Object.entries(state.agents)) {
      try {
        const t = await telemetryOf(name)
        const sharing = await t.existingSharing()
        if (!sharing?.share || !dids.includes(sharing.recipient)) continue
        if (!(await t.members()).some((m) => m.did === sharing.recipient && m.read)) continue
        agents.push({
          agent: name,
          handle: entry.agent.handle,
          reports: (await t.list(n)).map((r) => ({ ...r.value, rkey: r.rkey })),
          feedback: await t.feedbackItems(n),
        })
      } catch (e: any) {
        log(`shared reports: ${name}'s unreadable: ${e?.message ?? e}`)
      }
    }
    return agents
  }

  /**
   * The feedback inbox, for the installation owner's own clients (a local CLI run's feedback_inbox,
   * `languid feedback`): text, or with format=json, the items with their agent, rkey, triage and reply.
   */
  queries['ai.languid.telemetry.feedbackInbox'] = async ({ kind, limit, status, open, format }, caller) => {
    requireInstallOwner(caller)
    try { triageFilter(status) } catch (e: any) { throw invalid(e.message) }
    const o = { kind: typeof kind === 'string' && kind ? kind : undefined, open: open === true || open === 'true', limit: Number(limit) || undefined, status: typeof status === 'string' ? status : undefined }
    if (format === 'json') return { items: await feedbackItems({ ...o, limit: o.limit ?? 100 }) }
    return { text: await feedbackInboxText(o) }
  }

  queries['ai.languid.admin.listOwners'] = async (_input, caller) => {
    requireInstallOwner(caller)
    const state = reads.view()
    const owners = Object.entries(state.owners ?? {}).map(([did, o]) => ({ ...ownerSummary(did, o), agents: agentsOf(state, did) }))
    const invites = Object.values(state.ownerInvites ?? {}).filter((v) => Date.parse(v.expiresAt) > Date.now())
    return { owners, openInvites: invites.length }
  }

  // `languid admin signups`: owners who signed up in the last `hours` (default 48) with every funnel
  // step they reached and the warnings and errors logged about them or their agents. Counts and
  // times only, like /admin/signups. Installation owner only.
  queries['ai.languid.admin.listSignups'] = async ({ hours }, caller) => {
    requireInstallOwner(caller)
    const h = Math.min(24 * 90, Math.max(1, Number(hours) || 48))
    const since = new Date(Date.now() - h * 3600_000).toISOString()
    const state = reads.view()
    const [events, opsEvents] = await Promise.all([funnel.list(), ops.list().then((x) => x.events)])
    const owners = Object.entries(state.owners ?? {})
      .filter(([, o]) => !o.test && o.createdAt >= since)
      .sort(([, a], [, b]) => a.createdAt.localeCompare(b.createdAt))
      .map(([did, o]) => {
        const agents = agentsOf(state, did)
        const subjects = new Set([did, ...agents, ...agents.map((n) => state.agents[n]?.agent.did).filter(Boolean)])
        return {
          did, handle: o.handle, createdAt: o.createdAt,
          ...(o.lastSeenAt ? { lastSeenAt: o.lastSeenAt } : {}),
          ...(o.invite ? { invite: o.invite } : {}),
          agents,
          steps: events.filter((e) => e.owner === did).map((e) => ({ step: e.step, at: e.createdAt, ...(e.detail ? { detail: e.detail } : {}) })),
          problems: opsEvents
            .filter((e) => (e.level === 'error' || e.level === 'warn') && e.subject && subjects.has(e.subject) && (e.lastAt ?? e.createdAt) >= since)
            .map((e) => ({ level: e.level, at: e.createdAt, message: e.message.slice(0, 300), ...(e.count && e.count > 1 ? { count: e.count } : {}) })),
        }
      })
    const failedSignUps = failedSignups(events).filter((e) => e.createdAt >= since).map((e) => ({ at: e.createdAt, ...(e.handle ? { handle: e.handle } : {}), ...(e.detail ? { detail: e.detail } : {}) }))
    return { since, owners, failedSignUps }
  }

  const procedures: Record<string, Handler> = {
    // Anyone messages an agent (src/messaging.ts): signed in here, or any atproto account through a service token.
    [MESSAGE_METHOD]: async (input, caller) => deliverMessage({ did: caller.did, via: caller.via === 'app' ? 'atproto' : 'languid' }, { agent: input?.agent, text: input?.text, clientMessageId: input?.clientMessageId }),
    'ai.languid.telemetry.triageFeedback': async (input, caller) => {
      requireInstallOwner(caller)
      return { triage: await triageFeedback(input, caller.did) }
    },
    // A client's own error (the CLI's crash), recorded for one of the caller's agents.
    'ai.languid.telemetry.report': async ({ agent, error }, caller) => {
      const name = ownAgent(agent, caller)
      if (typeof error !== 'object' || !error) throw invalid('error is required')
      const t = await telemetryOf(name)
      const rkey = await writeReport(name, clientReport(error))
      const sharing = await t.existingSharing()
      return { ...(rkey ? { rkey } : {}), decided: !!sharing, shared: !!sharing?.share, recipient: TELEMETRY_RECIPIENT() }
    },
    'ai.languid.telemetry.setSharing': async ({ agent, share }, caller) => {
      const name = ownAgent(agent, caller)
      if (typeof share !== 'boolean') throw invalid('share must be true or false')
      let sharing
      try {
        if (share) await feedbackDestination()
        sharing = await (await telemetryOf(name)).setSharing(share, caller.did, reads.pds())
      } catch (e: any) {
        if (e instanceof TelemetryError) throw invalid(e.message)
        throw e
      }
      log(`${caller.handle} ${share ? 'shares' : 'stopped sharing'} ${name}'s error reports${share ? ` with ${sharing.recipientHandle ?? sharing.recipient}` : ''}`)
      return { sharing }
    },
    // Feedback from one of the caller's agents run outside the service (the CLI's feedback tool), saved like the service's own.
    'ai.languid.telemetry.sendFeedback': async ({ agent, kind, text, provider, model }, caller) => {
      const name = ownAgent(agent, caller)
      if (opts.telemetry === false) throw invalid('feedback is off on this service')
      try {
        return await submitFeedback(name, kind, text, { ...(typeof provider === 'string' ? { provider } : {}), ...(typeof model === 'string' ? { model } : {}) }, caller.via)
      } catch (e: any) {
        if (e instanceof TelemetryError) throw invalid(e.message)
        throw e
      }
    },
    'ai.languid.telemetry.clear': async ({ agent }, caller) => ({ deleted: await (await telemetryOf(ownAgent(agent, caller))).clear() }),
    // The maintainer answers one feedback record: written into the agent's telemetry space, told to the agent on its next turn.
    'ai.languid.telemetry.replyFeedback': async ({ agent, rkey, status, text, version }, caller) => {
      requireInstallOwner(caller)
      if (typeof agent !== 'string' || !reads.agent(agent)) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${agent}"`)
      const t = await telemetryOf(agent)
      // Only feedback the owner shared with the maintainer, the same test sharedWith makes.
      const sharing = await t.existingSharing()
      if (!sharing?.share || !maintainerDids().includes(sharing.recipient) || !(await t.members()).some((m) => m.did === sharing.recipient && m.read)) {
        throw new XrpcHttpError(403, 'NotShared', `${agent}'s feedback isn't shared with the Languid maintainer`)
      }
      let reply, replyKey
      try {
        reply = replyRecord({ feedback: rkey, status, text, version })
        replyKey = await t.recordReply(reply)
      } catch (e: any) {
        if (e instanceof TelemetryError) throw invalid(e.message)
        throw e
      }
      log(`maintainer replied to ${agent}'s feedback ${rkey}: ${reply.status}`)
      return { rkey: replyKey, reply }
    },
    // A local run's notes for its next turn: the maintainer's replies to the agent's feedback, marked told.
    'ai.languid.telemetry.takeReplies': async ({ agent }, caller) => {
      const name = ownAgent(agent, caller)
      if (opts.telemetry === false) return { notes: [] }
      return { notes: await (await telemetryOf(name)).takeReplies() }
    },
    // Always allow a tool on one of the agent's computers (pi's "Yes, and always allow"). Only tools
    // that otherwise ask, and only computers the agent has: a rule for a name it doesn't have yet
    // would quietly cover whichever computer later takes that name.
    'ai.languid.computer.allowTool': async ({ agent, computer, tool }, caller) => {
      if (typeof computer !== 'string' || !computer || typeof tool !== 'string') throw invalid('computer and tool are required')
      if (!needsApproval(tool)) throw invalid(`${tool} doesn't ask, so there's nothing to always allow`)
      const s = await store(agent, caller.did)
      await refreshRunners(s)
      if (!s.computers.has(computer)) throw new XrpcHttpError(400, 'UnknownComputer', `${s.entry.name} has no computer named "${computer}"`)
      await s.allowAlways(computer, tool)
      log(`${caller.handle ?? caller.did} always allowed ${tool} on ${computer} for ${s.entry.name}`)
      return { rules: s.alwaysAllowed() }
    },
    // Ask before a tool on a computer again; without a tool, before every tool there.
    'ai.languid.computer.revokeTool': async ({ agent, computer, tool }, caller) => {
      if (typeof computer !== 'string' || !computer || (tool !== undefined && typeof tool !== 'string')) throw invalid('computer is required, and tool must be a string')
      const s = await store(agent, caller.did)
      await s.askAgain(computer, tool)
      return { rules: s.alwaysAllowed() }
    },
    // Replace a computer's rules (as the settings page's form does). Only computers the agent has,
    // except that a computer's rules can always be cleared.
    'ai.languid.computer.setRules': async ({ agent, computer, rules }, caller) => {
      if (typeof computer !== 'string' || !computer) throw invalid('computer is required')
      if (!rules || typeof rules !== 'object') throw invalid('rules is required')
      const list = (v: unknown, field: string): string[] => {
        if (v === undefined) return []
        if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw invalid(`rules.${field} must be a list of strings`)
        return v
      }
      const allow = list(rules.allow, 'allow')
      const deny = list(rules.deny, 'deny')
      for (const t of [...allow, ...deny]) if (!(RULE_TOOLS as readonly string[]).includes(t)) throw invalid(`rules only cover ${RULE_TOOLS.join(', ')}, not ${t}`)
      if (allow.some((t) => deny.includes(t))) throw invalid('a tool can be allowed or denied, not both')
      let next: ComputerRules
      try {
        next = {
          allow: [...new Set(allow)],
          deny: [...new Set(deny)],
          allowCommands: parseCommands(list(rules.allowCommands, 'allowCommands').join('\n'), 'commands that run without asking'),
          denyCommands: parseCommands(list(rules.denyCommands, 'denyCommands').join('\n'), 'commands it may never run'),
        }
      } catch (e: any) {
        throw invalid(e.message)
      }
      const s = await store(agent, caller.did)
      await refreshRunners(s)
      const empty = !next.allow.length && !next.deny.length && !next.allowCommands.length && !next.denyCommands.length
      if (!empty && !s.computers.has(computer)) throw new XrpcHttpError(400, 'UnknownComputer', `${s.entry.name} has no computer named "${computer}"`)
      await s.setRules(computer, next)
      log(`${caller.handle ?? caller.did} set ${s.entry.name}'s rules on ${computer}: ${JSON.stringify(next)}`)
      return { computer, rules: s.rulesFor(computer) }
    },
    // Save the agent's permissions mode: the same setting as the chat's Permissions menu and Settings.
    'ai.languid.agent.setApproval': async ({ agent, approval }, caller) => {
      if (approval !== 'ask' && approval !== 'allow' && approval !== 'auto') throw invalid('approval must be "ask", "allow" or "auto"')
      if (caller.via === 'app' && approval !== 'ask') throw new XrpcHttpError(403, 'OwnerSessionRequired', 'only the owner can let tools run unasked')
      const s = await store(agent, caller.did)
      if (s.config.approval !== approval) await withLock(s.entry.name, () => s.updateConfig({ approval }))
      log(`${caller.handle ?? caller.did} set ${s.entry.name}'s permissions to ${approval}`)
      return { approval }
    },
    // Replace the agent's script rules; null (or the default's own rules) goes back to the default.
    'ai.languid.agent.setPolicy': async ({ agent, policy }, caller) => {
      let next: ReturnType<typeof parsePolicy> | undefined
      if (policy !== null) {
        try {
          next = parsePolicy(policy)
        } catch (e: any) {
          throw invalid(e.message)
        }
        if (next.rules.length > SETTINGS_LIMITS.policyRules) throw invalid(`at most ${SETTINGS_LIMITS.policyRules} rules`)
        if (JSON.stringify(next) === JSON.stringify(parsePolicy(DEFAULT_POLICY))) next = undefined
      }
      const s = await store(agent, caller.did)
      await withLock(s.entry.name, () => s.updateConfig({ policy: next }))
      log(`${caller.handle ?? caller.did} set ${s.entry.name}'s script policy (${next ? `${next.rules.length} rules` : 'default'})`)
      return { policy: s.policy(), defaultPolicy: next === undefined }
    },
    'ai.languid.admin.inviteOwner': async ({ ttlDays, budgetUsd, unlimited, model, uses }, caller) => {
      requireInstallOwner(caller)
      const budget = budgetOrUnlimited(budgetUsd, unlimited)
      if (uses !== undefined && (!Number.isInteger(uses) || uses < 1 || uses > MAX_INVITE_USES)) throw invalid(`uses must be a whole number from 1 to ${MAX_INVITE_USES}`)
      const days = ttlDays === undefined ? 7 : Number(ttlDays)
      if (!Number.isFinite(days) || days <= 0 || days > 90) throw invalid('ttlDays must be between 0 and 90')
      if (model !== undefined && (typeof model?.provider !== 'string' || typeof model?.model !== 'string')) throw invalid('model must be { provider, model }')
      if (model && !(await getModels()).getModel(model.provider as any, model.model)) throw invalid(`unknown model ${model.provider}/${model.model}`)
      const state = readState()
      const named = model && canonicalModelRef(model.provider, model.model)
      const { code, invite } = newOwnerInvite(state, { ttlDays: days, budgetUsd: budget, model: named && { provider: named.provider, model: named.id }, uses })
      saveState(state)
      log(`owner invite made (expires ${invite.expiresAt}${invite.budgetUsd !== undefined ? `, budget $${invite.budgetUsd}` : ''})`)
      const base = 'origin' in where ? where.origin : opts.url
      return { code, url: base ? `${base}/signup?code=${code}` : undefined, ...invite }
    },
    // A one-time sign-in link for the owner or an admin, on a self-hosted install only: a browser on the
    // network (LANGUID_LAN_URL) or on this computer signs in without an atproto sign-in.
    'ai.languid.admin.signInLink': async ({ handle }, caller) => {
      requireInstallOwner(caller)
      if (!signInLinksOn() || !logins || !('origin' in signIn)) throw new XrpcHttpError(404, 'NotEnabled', 'sign-in links work only on a self-hosted install (LANGUID_SELFHOST=1) with sign-in on')
      const owner = reads.installOwner()
      let did: string | undefined = owner
      if (handle !== undefined) {
        if (typeof handle !== 'string' || !handle.trim()) throw invalid('handle must be a handle or DID')
        const h = handle.trim().replace(/^@/, '').toLowerCase()
        did = h.startsWith('did:') ? h : await resolveRepo(h, reads.pds()).then((r) => r.did, () => undefined)
        if (!did) throw invalid(`${h} resolves to no account`)
      }
      if (!did || !isAdmin(did, owner)) throw new XrpcHttpError(403, 'Forbidden', 'sign-in links are only for the installation owner and admins')
      const now = Date.now()
      for (const [k, v] of signInLinks) if (v.expires <= now) signInLinks.delete(k)
      if (signInLinks.size >= 100) throw new XrpcHttpError(429, 'TooMany', 'too many sign-in links waiting; use one or wait ten minutes')
      const token = crypto.randomBytes(32).toString('base64url')
      const expires = now + SIGN_IN_LINK_TTL_MS
      signInLinks.set(hashToken(token), { did, handle: knownHandleOf(did) ?? did, expires })
      log(`sign-in link made for ${knownHandleOf(did) ?? did} by ${caller.handle ?? caller.did}`)
      return { url: `${lanOrigin() ?? signIn.origin}/oauth/web/link?t=${token}`, expiresAt: new Date(expires).toISOString() }
    },
    'ai.languid.admin.setBudget': async ({ owner, budgetUsd, unlimited }, caller) => {
      requireInstallOwner(caller)
      const amount = budgetOrUnlimited(budgetUsd, unlimited)
      const state = readState()
      const did = findOwnerDid(state, owner)
      if (!did) throw new XrpcHttpError(404, 'OwnerNotFound', `no invited owner ${owner}`)
      const entry = state.owners![did]
      entry.budgetUsd = amount
      saveState(state)
      log(`budget for ${entry.handle}: ${amount === undefined ? 'none' : `$${amount}`}`)
      return ownerSummary(did, entry)
    },
    'ai.languid.session.delete': async (_input, caller) => {
      if (!caller.session) throw invalid('the installation token is not a login session; it cannot be signed out')
      const state = readState()
      delete state.sessions?.[caller.session]
      saveState(state)
      // The last session of this owner: also give up the access they granted to their agent spaces.
      const now = Date.now()
      if (!Object.values(state.sessions ?? {}).some((v) => v.did === caller.did && Date.parse(v.expiresAt) > now) && !runsAsAgent(caller.did)) await protocol?.forget(caller.did)
      return {}
    },
    // Create an agent for the caller: its account on this PDS, its space under the caller's own DID.
    'ai.languid.agent.create': async ({ name, model }, caller) => {
      if (typeof name !== 'string' || !name) throw invalid('name is required')
      if (model !== undefined && (typeof model?.provider !== 'string' || typeof model?.model !== 'string')) throw invalid('model must be { provider, model }')
      return makeAgent(caller, name, model, { skipRateLimit: true })
    },
    // Machines (docs/routines.md), for the owner. Agents have their own script methods of the same names (src/methods.ts), which ask the owner first.
    // ai.languid.routines.* are the names now (ai.languid.wakeups.* the same); without permissions a new routine may do what the agent may.
    // The ai.languid.machine.* names keep their old meaning (no permissions: no tools).
    'ai.languid.routines.create': async ({ agent, ...input }, caller) => createMachine(await store(agent, caller.did), input.permissions === undefined || input.permissions === null ? { ...input, permissions: AGENT_OWN } : input, caller.did),
    'ai.languid.routines.update': async ({ agent, rkey, ...input }, caller) => updateMachine(await store(agent, caller.did), rkey, input.permissions === null ? { ...input, permissions: AGENT_OWN } : input, caller.did),
    'ai.languid.routines.delete': async ({ agent, rkey }, caller) => deleteMachine(await store(agent, caller.did), rkey),
    'ai.languid.wakeups.create': async ({ agent, ...input }, caller) => createMachine(await store(agent, caller.did), input.permissions === undefined || input.permissions === null ? { ...input, permissions: AGENT_OWN } : input, caller.did),
    'ai.languid.wakeups.update': async ({ agent, rkey, ...input }, caller) => updateMachine(await store(agent, caller.did), rkey, input.permissions === null ? { ...input, permissions: AGENT_OWN } : input, caller.did),
    'ai.languid.wakeups.delete': async ({ agent, rkey }, caller) => deleteMachine(await store(agent, caller.did), rkey),
    'ai.languid.machine.create': async ({ agent, ...input }, caller) => createMachine(await store(agent, caller.did), input, caller.did),
    'ai.languid.machine.update': async ({ agent, rkey, ...input }, caller) => updateMachine(await store(agent, caller.did), rkey, input, caller.did),
    'ai.languid.machine.delete': async ({ agent, rkey }, caller) => deleteMachine(await store(agent, caller.did), rkey),
    // The old schedule methods, as shortcuts over Machines (a schedule is a schedule Machine with no tools).
    'ai.languid.run.createSchedule': async ({ agent, ...input }, caller) => createSchedule(await store(agent, caller.did), input, caller.did),
    'ai.languid.run.setScheduleEnabled': async ({ agent, rkey, enabled }, caller) => {
      if (typeof rkey !== 'string' || typeof enabled !== 'boolean') throw invalid('rkey and enabled are required')
      await updateMachine(await store(agent, caller.did), rkey, { enabled }, caller.did, 'ScheduleNotFound')
      return {}
    },
    'ai.languid.run.deleteSchedule': async ({ agent, rkey }, caller) => deleteMachine(await store(agent, caller.did), rkey, 'ScheduleNotFound'),
    'ai.languid.run.setJobWakeups': async ({ agent, enabled }, caller) => {
      const h = await store(agent, caller.did)
      if (typeof enabled !== 'boolean') throw invalid('enabled must be boolean')
      await setJobWakeups(h, enabled, caller.did)
      return {}
    },
    'ai.languid.thread.create': async ({ agent, title }, caller) => {
      const s = await store(agent, caller.did)
      return withLock(s.entry.name, async () => {
        const t = await s.newThread(typeof title === 'string' && title ? title : `thread ${new Date().toISOString().slice(0, 16)}`)
        return { thread: t.rkey }
      })
    },
    'ai.languid.thread.rename': async ({ agent, thread, title }, caller) => {
      const s = await store(agent, caller.did)
      const th = requireThread(s, thread)
      const clean = threadTitle(title)
      return withLock(s.entry.name, async () => {
        const rec = await s.renameThread(th, clean)
        return { thread: rec.rkey, title: rec.value.title }
      })
    },
    // Record one finished message. For an assistant message, also records its tool calls and
    // returns where each will run and whether it needs the owner's approval.
    // `approval` is the client's permissions mode for this session (pi's /permissions): with "auto"
    // the service runs Auto's check on each call that would ask, after recording; with "allow" none
    // ask. Absent (older clients), or from an app, calls ask as they always have.
    'ai.languid.message.record': async ({ agent, thread, message, computer, cwd, via, approval }, caller) => {
      if (approval !== undefined && approval !== 'ask' && approval !== 'allow' && approval !== 'auto') throw invalid('approval must be "ask", "allow" or "auto"')
      if (caller.via === 'app' && (approval === 'allow' || approval === 'auto')) {
        throw new XrpcHttpError(403, 'OwnerSessionRequired', 'apps record with approval "ask" only')
      }
      const s = await store(agent, caller.did)
      const th = requireThread(s, thread)
      busyThread(s, th)
      await s.prepareThread(th)
      if (!message || typeof message !== 'object') throw invalid('message is required')
      const sender = senderOf(caller, via)
      const recorded = await withLock(s.entry.name, async () => {
        busyThread(s, th)
        if (message.role === 'user') {
          if (typeof message.content !== 'string' && !Array.isArray(message.content)) throw invalid('message.content must be a string or list')
          if (Array.isArray(message.content)) {
            validateImages(message.content.filter((c: any) => c?.type === 'image'))
          }
          await s.persistUser(th, message as UserMessage, sender)
        } else if (message.role === 'toolResult') await s.persistToolResult(th, message as ToolResultMessage)
        else if (message.role === 'assistant') {
          await refreshRunners(s)
          // A reply to a call this service made for the client (ai.languid.model.stream): its record keeps what the call was sent.
          const held = s.takeStepContext(th, (message as AssistantMessage).timestamp)
          await s.persistAssistant(th, message as AssistantMessage, sessionOf(s, { computer, cwd }), held ?? {})
          const calls = (message as AssistantMessage).content.filter((b) => b.type === 'toolCall')
          return {
            calls: calls.map((tc) => {
              const recorded = s.getCall(tc.id)
              const rule = needsApproval(tc.name) ? ruleForCall(s, tc.id) : undefined
              const blocked = s.callProblem(tc.id, tc.name) ?? (rule?.effect === 'deny' ? `not allowed: ${rule.reason} (the owner's rules)` : undefined)
              return {
                callId: tc.id,
                tool: tc.name,
                ...(recorded && asksForMethods(tc.name) ? { ref: ref(recorded) } : {}),
                computer: recorded?.value.assignedComputer,
                machine: recorded?.value.assignedComputer, // for clients from before the rename
                needsApproval: !blocked && rule?.effect === 'ask',
                blocked,
                argumentsJson: recorded?.value.argumentsJson ?? '{}',
              }
            }),
          }
        } else throw invalid(`unsupported message role ${message.role}`)
        return {}
      })
      if (!('calls' in recorded) || !recorded.calls) return recorded
      // Auto and Allow all apply to computer tools (bash, edit, write) and asking MCP calls, as in a
      // run. Sharing feedback is always the owner's own yes, and Auto never approves MCP calls
      // (its hard rules). The check reads the recorded arguments, never the client's.
      const calls = await Promise.all(recorded.calls.map(async ({ argumentsJson, ...call }) => {
        if (!call.needsApproval || call.tool === 'feedback_share' || (call.tool === REQUEST_SCOPES && asksSignIn(s, argumentsJson)) || approval === undefined || approval === 'ask') return call
        if (approval === 'allow') return { ...call, needsApproval: false, auto: { approved: true, reason: 'allowed' } }
        const v = await autoCheck(s, caller.did, th, { tool: call.tool, argumentsJson }, `${s.entry.name} pi`)
        const approved = v.decision === 'approved'
        return { ...call, needsApproval: !approved, auto: { approved, reason: v.reason, ...(v.rule ? { rule: v.rule } : {}) } }
      }))
      return { calls }
    },
    // Execute a recorded tool call. Computer tools that change things need approved: true.
    'ai.languid.tool.execute': async ({ agent, callId, tool, args, approved }, caller) => {
      const s = await store(agent, caller.did)
      if (typeof callId !== 'string' || typeof tool !== 'string') throw invalid('callId and tool are required')
      if (!specByName.has(tool)) throw invalid(`unknown tool ${tool}`)
      const call = s.getCall(callId)
      if (!call) throw invalid(`tool call ${callId} was not recorded; record its assistant message first`)
      if (call.value.tool !== tool) throw invalid(`tool call ${callId} is ${call.value.tool}, not ${tool}`)
      await s.hydrateTail(call.value.thread)
      const blocked = s.callProblem(callId, tool)
      if (blocked) return { output: blocked, isError: true }
      if (tool === 'feedback_share' && approved !== true) return { output: 'the owner did not agree to share', isError: true }
      if (needsApproval(tool)) {
        const rule = ruleForCall(s, callId)
        if (rule.effect === 'deny') return { output: `not allowed: ${rule.reason} (the owner's rules)`, isError: true }
        if (approved !== true && rule.effect !== 'allow') return { output: 'the owner did not approve this tool call', isError: true }
      }
      // The rules and the owner's approval were about the recorded call: run exactly that, once.
      let recordedArgs: Record<string, unknown>
      try {
        recordedArgs = JSON.parse(call.value.argumentsJson ?? '{}') ?? {}
      } catch {
        throw invalid(`tool call ${callId} has unreadable recorded arguments`)
      }
      void args // older clients send the arguments too; the record decides
      if (s.results.some((r) => r.value.call === call.rkey) || executingCalls.has(call.uri)) {
        throw new XrpcHttpError(409, 'ToolAlreadyRan', `tool call ${callId} already ran`)
      }
      executingCalls.add(call.uri)
      const run = async () => {
        try {
          const r = await s.executeTool(tool, callId, recordedArgs, undefined, undefined, null)
          return { output: r.text, isError: r.isError, computer: r.computer, machine: r.computer, content: r.content, details: r.details }
        } catch (e: any) {
          return { output: e.message, isError: true }
        } finally {
          setTimeout(() => executingCalls.delete(call.uri), 60_000).unref?.()
        }
      }
      // Block edits write records, so they take the lock; computer tools and xrpc scripts (which lock
      // per write) run concurrently.
      return takesLock(specByName.get(tool)!) ? withLock(s.entry.name, run) : run()
    },
    // Start a run inside the service: the agent works through `prompt` on its own (model calls,
    // tools, records) while the caller polls agent.getRun. Computer tools that change things are
    // denied unless approveWrites is true, since there's no one to ask.
    // tools, records) while the caller polls agent.getRun. `approval` says what computer tool calls that
    // change things do: "ask" waits for ai.languid.approval.answer, "allow" runs them, "deny" (the
    // default) refuses them. Older clients pass approveWrites: true for "allow"; `approval` wins.
    'ai.languid.agent.run': async ({ agent, prompt, thread, continue: latest, approveWrites, approval, computer, cwd, via, clientMessageId, images }, caller) => {
      if (approval !== undefined && !APPROVAL_MODES.includes(approval)) throw invalid('approval must be "ask", "allow", "auto" or "deny"')
      // An app signed in with OAuth may start runs, but only its owner can let computer tools run unasked.
      if (caller.via === 'app' && (approval === 'allow' || approval === 'auto' || approveWrites === true)) {
        throw new XrpcHttpError(403, 'OwnerSessionRequired', 'apps can start runs with approval "ask" or "deny" only')
      }
      if (caller.via === 'app' && computer !== undefined) throw new XrpcHttpError(403, 'OwnerSessionRequired', "apps can't start runs on the owner's computers")
      // Neither field: the agent's own Permissions setting, as the web chat and every client see it, so no client
      // has to know it or can quietly force Ask (Cameron, 2026-12-10: "This should be managed by the server").
      // approveWrites (the CLI's --yes) and an explicit approval still win; an app's run never goes past Ask.
      const saved = approval === undefined && approveWrites === undefined && typeof agent === 'string' ? permissionsOf(await store(agent, caller.did)) : undefined
      const mode = approval ?? (approveWrites === true ? 'allow' : approveWrites === false ? 'deny' : caller.via === 'app' && saved !== 'ask' ? 'ask' : (saved ?? 'deny'))
      return startRun(caller, { agent, prompt, thread, continue: latest, computer, cwd, via, clientMessageId, images }, mode)
    },
    // The owner answers a call waiting for their yes: writes their ai.languid.tool.approval and
    // wakes the run. 409 NotWaiting when it was answered, expired, or nothing waits on it.
    // Stop a service-side run, as the web chat's Stop does: the turn ends, and its waiting approvals are denied.
    'ai.languid.agent.stopRun': async ({ run }, caller) => {
      const r = ownRun(run, caller)
      if (r.status !== 'running') return { stopped: false }
      await runs.controls(r.id)?.stop()
      log(`${r.agent}: run ${r.id} stopped via xrpc`)
      return { stopped: true }
    },
    'ai.languid.approval.answer': async ({ agent, request, approved, always, via }: ApprovalAnswerInput, caller) => {
      const h = await store(agent, caller.did)
      if (typeof approved !== 'boolean') throw invalid('approved must be true or false')
      if (always !== undefined && typeof always !== 'boolean') throw invalid('always must be true or false')
      if (via !== undefined && (typeof via !== 'string' || !via || via.length > 64)) throw invalid('via must be a string of 1 to 64 characters')
      if (caller.via === 'app' && typeof request === 'string' && approvalWaiters.stream(request)) {
        throw new XrpcHttpError(403, 'OwnerSessionRequired', 'answer this request in Pi or sign in to the web Inbox')
      }
      // An app holds only a token the owner's PDS signed, which any app password or OAuth app of theirs can get: it may
      // say no to anything, but yes only to calls that can't reach a computer, change the agent, add access or let
      // someone in, and never "always".
      if (caller.via === 'app') {
        if (always === true) throw new XrpcHttpError(403, 'OwnerSessionRequired', 'only the owner can save an "always allow" rule; sign in to the web Inbox')
        const req = approved && typeof request === 'string' ? h.approvalRequest(request.slice(request.lastIndexOf('/') + 1)) : undefined
        const v = req?.value
        if (v && (v.computer || v.mcp || v.machine || v.fix || v.scopeChange || v.tool === MESSAGE_METHOD || v.tool === REQUEST_SCOPES)) {
          throw new XrpcHttpError(403, 'OwnerSessionRequired', 'approve this request in the web Inbox')
        }
      }
      const out = await answerApproval(h, request, approved, { always: always === true, by: caller.did, via: (via as string | undefined) ?? 'xrpc' })
      log(`${h.entry.name}: ${approved ? 'approved' : 'denied'} ${request}${out.rule ? ' (always)' : ''} via ${via ?? 'xrpc'}`)
      return out.rule ? { rule: out.rule } : {}
    },
    // Publish a record as the owner, into their own repo of the agent's space: what any app of theirs
    // could write to their PDS itself. Only collections whose records are the owner's word (OWNER_COLLECTIONS):
    // a tool.approval answers the request under the same record key and wakes what waits on it.
    'ai.languid.space.putRecord': async ({ agent, collection, rkey, record }: { agent?: unknown; collection?: unknown; rkey?: unknown; record?: unknown }, caller) => {
      const h = await store(agent, caller.did)
      if (typeof collection !== 'string' || !OWNER_COLLECTIONS.includes(collection)) throw invalid(`collection must be one of: ${OWNER_COLLECTIONS.join(', ')}`)
      if (typeof rkey !== 'string' || !/^[A-Za-z0-9._:~-]{1,512}$/.test(rkey)) throw invalid('rkey is the record key: for a tool.approval, the request\'s')
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw invalid('record must be an object')
      const r = record as Record<string, unknown>
      const req = h.approvalRequest(rkey)
      const asked = r.request as { uri?: unknown } | undefined
      if (!req || asked?.uri !== req.uri) throw notWaiting(`no approval request ${rkey} in ${h.entry.name}'s space with that request.uri`)
      if (typeof r.approved !== 'boolean') throw invalid('approved must be true or false')
      if (r.always !== undefined && typeof r.always !== 'boolean') throw invalid('always must be true or false')
      if (h.approvalOf(rkey)) throw notWaiting('it was already answered')
      const via = typeof r.via === 'string' && r.via && r.via.length <= 64 ? r.via : 'xrpc'
      const value: ToolApproval = { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved: r.approved, ...(r.always === true && r.approved ? { always: true } : {}), by: caller.did, via, createdAt: now() }
      const rec = await writeAnswer(h, req, value)
      await deliverRecorded(h, rec)
      log(`${h.entry.name}: ${value.approved ? 'approved' : 'denied'} ${req.uri} by putRecord via ${via}`)
      return { uri: rec.uri, cid: rec.cid }
    },
    // Bring another system's agent in (src/letta-import.ts, `languid import letta`): the owner sends records
    // in batches and the service writes them as the agent. Only an agent with no threads of its own (every
    // thread imported), only the collections an import makes, each record marked `imported`. Authors are
    // set here, never taken from the input. `finish` drops the open store, so the agent next loads with them.
    'ai.languid.agent.importRecords': async ({ agent, writes, finish }: { agent?: unknown; writes?: unknown; finish?: unknown }, caller) => {
      const h = await store(agent, caller.did)
      const own = h.threads.filter((t) => !t.value.imported)
      if (own.length) throw new XrpcHttpError(409, 'NotEmpty', `${h.entry.name} already has ${own.length} thread${own.length === 1 ? '' : 's'} of its own; import into a new agent`)
      const list = writes === undefined ? [] : writes
      if (!Array.isArray(list) || list.length > IMPORT_BATCH) throw invalid(`writes must be a list of at most ${IMPORT_BATCH}`)
      let clean: ImportWrite[]
      try {
        clean = list.map((w, i) => cleanImportWrite(w, i, { owner: caller.did, agent: h.entry.agent.did }))
      } catch (e) {
        if (e instanceof ImportInputError) throw invalid(e.message)
        throw e
      }
      if (clean.length) {
        await withLock(h.entry.name, async () => {
          try {
            await h.repo.applyWrites(clean.map((w) => ({ op: 'create' as const, ...w })))
          } catch (e) {
            // A rerun: some records exist already. Write them one by one (putRecord replaces).
            if (!(e instanceof XrpcError) || e.status >= 500) throw e
            for (const w of clean) await h.repo.put(w.collection, w.rkey, w.value)
          }
        })
      }
      if (finish === true) {
        // The import may have added passages: read them again.
        AgentStore.memoryIndex?.resetPassages(h.entry.space)
        stores.delete(h.entry.name)
        loadedStores.delete(h.entry.name)
        log(`${h.entry.name}: import finished by ${caller.did}`)
      }
      return { written: clean.length }
    },
    // A one-time code a new computer passes to ai.languid.computer.register (`languid computer join`).
    // With `uses` (a number, or "unlimited"), a reusable code for many computers, up to 30 days, with optional `labels`.
    'ai.languid.computer.invite': async ({ agents, ttlMinutes, uses, labels }, caller) => {
      const names: string[] = Array.isArray(agents) ? agents.map(String) : []
      let more: { reusable?: boolean; uses?: number; labels?: Labels }
      try {
        more = { ...(uses !== undefined && uses !== 1 ? { reusable: true, uses: parseUses(uses) } : {}), labels: parseLabels(labels) }
      } catch (e: any) {
        throw invalid(e.message)
      }
      const inv = inviteComputer(caller.did, names, ttlMinutes === undefined ? 15 : Number(ttlMinutes), more)
      // The service's own address, for the join command: the caller may reach it under a local one.
      return { ...inv, ...(process.env.LANGUID_COMPUTERS_URL ? { url: computersOrigin() } : opts.url ? { url: opts.url } : {}) }
    },
    // Stop one of the owner's join codes working, by the id ai.languid.computer.tokens lists.
    'ai.languid.computer.revokeToken': async ({ id }, caller) => revokeJoinToken(caller.did, id),
    // Grant existing agents access without re-registering the runner or rotating its token.
    'ai.languid.computer.attach': async ({ name, agents }, caller) => {
      if (typeof name !== 'string' || !name) throw invalid('name is required')
      if (!Array.isArray(agents) || !agents.length || agents.some((a) => typeof a !== 'string' || !a.trim())) {
        throw invalid('agents must be a non-empty array of agent names')
      }
      return attachComputer(caller.did, name, agents)
    },
    // Take a computer away from some agents: its record and always-allow rules there. The runner stays.
    'ai.languid.computer.detach': async ({ name, agents }, caller) => {
      if (typeof name !== 'string' || !name) throw invalid('name is required')
      if (!Array.isArray(agents) || !agents.length || agents.some((a) => typeof a !== 'string' || !a.trim())) {
        throw invalid('agents must be a non-empty array of agent names')
      }
      return detachComputer(caller.did, name, agents)
    },
    // Forget a computer: its record in every agent, its runner token, and its queued calls.
    'ai.languid.computer.remove': async ({ name }, caller) => {
      if (typeof name !== 'string' || !name) throw invalid('name is required')
      return removeComputer(caller.did, name)
    },
    // Summarize a thread's older messages now (pi's /compact). Without force, only if over the threshold.
    'ai.languid.thread.compact': async ({ agent, thread, instructions, force, trigger, contextWindow }, caller) => {
      const s = await store(agent, caller.did)
      const th = requireThread(s, thread)
      busyThread(s, th)
      let model
      try {
        model = s.model()
      } catch (e: any) {
        throw new XrpcHttpError(400, 'ModelUnavailable', e.message)
      }
      if (!(await s.models.getAuth(model.provider as any).catch(() => undefined))) {
        throw new XrpcHttpError(400, 'NoCredentials', `no credentials for ${model.provider} on the service host`)
      }
      const opts = {
        instructions: typeof instructions === 'string' && instructions.trim() ? instructions.trim() : undefined,
        trigger: trigger === 'overflow' || trigger === 'threshold' ? trigger : force === false ? 'threshold' : 'manual',
        // A client on a smaller local model measures against its own window.
        contextWindow: windowOf(contextWindow),
      } as const
      const result =
        force === false
          ? ((await withSource('compaction', () => s.compactIfNeeded(th, undefined, opts.contextWindow))) ?? { compacted: false, reason: 'below the threshold' })
          : await withSource('compaction', () => s.compact(th, { ...opts, force: true }))
      if (result.compacted) log(`compacted ${s.entry.name} thread ${th} (${opts.trigger})`)
      return result
    },
    // `reasoning` alone (no provider or model) saves only how hard the agent's model reasons (pi's thinking level).
    'ai.languid.agent.setModel': async ({ agent, provider, model, reasoning: level }, caller) => {
      const s = await store(agent, caller.did)
      const reasoning = reasoningOf(level)
      if (provider === undefined && model === undefined && reasoning !== undefined) {
        await withLock(s.entry.name, () => s.setReasoning(reasoning))
        return { model: { provider: s.config.provider, id: s.config.model, reasoning } }
      }
      if (typeof provider !== 'string' || typeof model !== 'string') throw invalid('provider and model are required')
      if (!provider || !model || provider.length > 64 || model.length > 160 || !/^[A-Za-z0-9._-]+$/.test(provider) || !/^[A-Za-z0-9._:/@-]+$/.test(model)) {
        throw invalid('invalid provider or model')
      }
      const available = await (await ownerModels(caller.did)).getAvailable()
      // An old id (model-aliases.ts) is saved as the id it is now.
      const to = canonicalModelRef(provider, model)
      if (!available.some((m) => m.provider === to.provider && m.id === to.id)) {
        throw invalid(`this service can't call ${provider}/${model}`)
      }
      return withLock(s.entry.name, async () => {
        await s.setModel(to.provider, to.id)
        if (reasoning !== undefined) await s.setReasoning(reasoning)
        return { model: { provider: to.provider, id: to.id, reasoning: s.config.reasoning ?? DEFAULT_REASONING } }
      })
    },
  }
  procedures[APP_PASSWORD_NSIDS.create] = (input, caller) => agentAppPasswordOperation(input?.agent, caller, 'create', input?.name)
  procedures[APP_PASSWORD_NSIDS.revoke] = (input, caller) => agentAppPasswordOperation(input?.agent, caller, 'revoke', input?.name)
  procedures['ai.languid.voice.transcribe'] = (input, caller) => transcribeFor(ownAgent(input?.agent, caller), caller, input)

  /** Owner-only eval endpoints read and write as the owner, and the agent's own repo as the agent. */
  type EvalAuthor = 'owner' | 'agent' | 'holdout'
  const evalAuthor = (v: unknown, fallback: EvalAuthor): EvalAuthor => (v === 'owner' || v === 'agent' || v === 'holdout' ? v : fallback)
  async function ownerEvals(agent: unknown, caller: Caller) {
    // The agent by its name or its handle (languid train and eval take either).
    const h = await store(typeof agent === 'string' ? (agentNameOf(reads.view(), agent) ?? agent) : agent, caller.did)
    const owner = await ownerActor(caller.did)
    const evals = await import('./evals.ts')
    const readers = { owner, agent: h.session }
    /** Cases by key, all from one place; a missing one is a 404, not a failure. */
    const cases = async (keys: string[], by: EvalAuthor) => {
      try {
        return await evals.agentCases(readers, h.entry, { only: keys, holdout: by === 'holdout', authors: [by] })
      } catch (e) {
        const message = e instanceof Error ? e.message : ''
        if (/^no case /.test(message)) throw new XrpcHttpError(404, 'CaseNotFound', message)
        throw e
      }
    }
    /** Start a run in the background; answers with its URI once the run record exists. */
    const startRun = (list: import('./evals.ts').CaseRef[], opts: { trials: number; model?: string; judge?: string }) => {
      let started!: (uri: string) => void
      let failed!: (e: unknown) => void
      const uri = new Promise<string>((ok, no) => ((started = ok), (failed = no)))
      void withSource('eval', () => evals.evalAgent(readState(), h.entry, list, { authority: owner, agent: h.session, writer: owner }, { models: h.models, ...opts, onStart: started }))
        .catch((e) => {
          failed(e)
          log(`eval run for ${h.entry.name} failed: ${e?.message ?? e}`)
        })
        .finally(() => invalidateWatch(h.entry.name, NSID.evalRun))
      return uri
    }
    return { h, owner, evals, readers, cases, startRun }
  }

  // The examiner (src/examiner.ts): one of the owner's saved cases (a 👎 and its note, held out by
  // default) becomes criteria that discriminate and practice cases in the agent's repo; with
  // `baseline`, a run of the agent on them starts in the background. `split: test` instead writes a
  // fresh held-out test set into the holdout space, holding the checks its practice set already has
  // and told not to repeat its messages. Owner only.
  procedures['ai.languid.eval.examine'] = async (input, caller) => {
    const key = typeof input?.case === 'string' ? input.case : ''
    if (!key) throw invalid('case is required')
    const by = evalAuthor(input?.by, 'holdout')
    const split = input?.split === 'test' ? 'test' : 'practice'
    const practice = input?.practice === undefined ? 20 : Number(input.practice)
    const baseline = input?.baseline === undefined ? 0 : Number(input.baseline)
    if (!Number.isInteger(practice) || practice < 0 || practice > 50) throw invalid('practice must be 0 to 50')
    if (!Number.isInteger(baseline) || baseline < 0 || baseline > 5) throw invalid('baseline must be 0 to 5 trials')
    const { h, owner, evals, cases, startRun } = await ownerEvals(input?.agent, caller)
    const examiner = await import('./examiner.ts')
    const [source] = await cases([key], by)
    // The examiner's model writes criteria and rewrites replies: the agent's judge when that's a language model, else the agent's own.
    const judgeSpec = evals.judgeFor(peekState(), h.config)
    const spec = judgeSpec && !isDecisionModel(judgeSpec) ? judgeSpec : `${h.config.provider}/${h.config.model}`
    const { provider, model: id } = evals.splitModel(spec)
    const model = h.models.getModel(provider as never, id)
    if (!model) throw invalid(`this service can't call ${spec}`)
    const call = async (system: string, user: string) => {
      const res = await h.models.streamSimple(model, { systemPrompt: system, messages: [{ role: 'user', content: user, timestamp: Date.now() }] } as never, { maxTokens: 16_000 } as never).result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`${spec} failed: ${res.errorMessage ?? res.stopReason}`)
      return res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('')
    }
    const judge: import('./examiner.ts').Judge = async (rubric, prompt, reply) => {
      try {
        const v = examiner.jsonIn(await call('You grade one reply of an AI agent against a rubric. Answer with JSON only: {"score": <0 to 1>, "reason": "<one sentence>"}.', `Rubric:\n${rubric}\n\n[user]: ${prompt}\n\n[assistant]: ${reply}`)) as { score?: unknown }
        return typeof v.score === 'number' ? v.score >= 0.5 : undefined
      } catch {
        return undefined
      }
    }
    // The owner's own recent messages, to model practice messages on: never anyone else's (Discord, say).
    const recent = [...h.threads].sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).slice(0, 30).map((t) => t.rkey)
    for (const t of recent) await h.hydrateTail(t).catch(() => undefined)
    const inRecent = new Set(recent)
    const samples = h.messages
      .filter((m) => inRecent.has(m.value.thread) && m.value.role === 'user' && m.value.author === h.entry.owner && !m.value.wakeup)
      .map((m) => (m.value.parts ?? []).filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n').trim())
      .filter((t) => t.length >= 8 && t.length <= 1500)
      .slice(-60)
    const agentRepo = new SpaceRepo(h.session, h.entry.space)
    if (split === 'test') {
      const set = (await agentRepo.list<import('./evals.ts').EvalCase & { tags?: string[] }>(NSID.evalCase)).filter((c) => examiner.isPracticeFor(key, c.value) && c.rkey.startsWith('practice-'))
      const checks = set[0]?.value.steps[0]?.checks ?? []
      if (!checks.length) throw new XrpcHttpError(409, 'NotExamined', `examine ${key} first: a test set holds the checks of its practice set`)
      const tests = await withSource('eval', () => examiner.practiceCases(examiner.sourceOf(key, source.value), checks, { practice, samples, avoid: set.map((c) => c.value.steps[0]?.turns?.[0] ?? ''), split, ask: call }))
      const holdout = new SpaceRepo(owner, await evals.openHoldout(owner, h.entry), h.entry.owner)
      for (const t of tests) {
        evals.checkCase(t.value, `test case ${t.rkey}`)
        await holdout.put(NSID.evalCase, t.rkey, t.value)
      }
      log(`${caller.handle ?? caller.did} wrote ${tests.length} held-out test cases for ${h.entry.name}'s case ${key}`)
      return { source: { case: key, by, note: source.value.description ?? '' }, model: spec, criteria: [], rewrite: '', practice: tests.map((t) => ({ rkey: t.rkey, message: t.value.steps[0].turns?.[0] ?? '' })) }
    }
    const done = await withSource('eval', () => examiner.examine(key, source.value, { practice, samples, ask: call, judge }))
    for (const p of done.practice) {
      evals.checkCase(p.value, `practice case ${p.rkey}`)
      await agentRepo.put(NSID.evalCase, p.rkey, p.value)
    }
    // Examining a case again replaces its practice set.
    const keys = new Set(done.practice.map((p) => p.rkey))
    for (const old of await agentRepo.list<{ tags?: string[] }>(NSID.evalCase)) if (examiner.isPracticeFor(key, old.value) && old.rkey.startsWith('practice-') && !keys.has(old.rkey)) await agentRepo.delete(NSID.evalCase, old.rkey)
    invalidateWatch(h.entry.name, NSID.evalCase)
    log(`${caller.handle ?? caller.did} examined ${h.entry.name}'s case ${key}: ${done.kept.length} of ${done.tested.length} criteria kept, ${done.practice.length} practice cases`)
    const run = baseline && done.practice.length ? await startRun(await cases([...keys], 'agent'), { trials: baseline }) : undefined
    return {
      source: { case: key, by, note: done.source.note },
      model: spec,
      criteria: done.tested.map((t) => ({ ...t.criterion, kept: t.kept, why: t.why, ...(t.kept ? { check: examiner.toCheck(t.criterion).grader } : {}) })),
      rewrite: done.fixed,
      practice: done.practice.map((p) => ({ rkey: p.rkey, message: p.value.steps[0].turns?.[0] ?? '' })),
      ...(run ? { run } : {}),
    }
  }

  // Write cases into the agent's repo (`by: agent`, the default: what it may learn from), the owner's own in the agent's
  // space (`by: owner`, languid eval add from any signed-in computer) or the holdout. Owner only.
  procedures['ai.languid.eval.putCases'] = async (input, caller) => {
    const list = Array.isArray(input?.cases) ? (input.cases as { rkey?: unknown; value?: unknown }[]) : []
    if (!list.length || list.length > 200) throw invalid('cases must hold 1 to 200 cases')
    const by = evalAuthor(input?.by, 'agent')
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    for (const c of list) {
      if (typeof c?.rkey !== 'string' || !/^[A-Za-z0-9._:~-]{1,512}$/.test(c.rkey)) throw invalid(`bad rkey ${String(c?.rkey)}`)
      evals.checkCase({ $type: NSID.evalCase, ...(c.value as object) }, `case ${c.rkey}`)
    }
    const repo =
      by === 'holdout' ? new SpaceRepo(owner, await evals.openHoldout(owner, h.entry), h.entry.owner) : by === 'owner' ? new SpaceRepo(owner, h.entry.space, h.entry.owner) : new SpaceRepo(h.session, h.entry.space)
    for (const c of list) await repo.put(NSID.evalCase, c.rkey as string, { $type: NSID.evalCase, ...(c.value as object) })
    invalidateWatch(h.entry.name, NSID.evalCase)
    log(`${caller.handle ?? caller.did} wrote ${list.length} ${by === 'holdout' ? 'held-out ' : ''}cases for ${h.entry.name}`)
    return { written: list.length }
  }

  // Run cases by key (all from one place) on scratch copies of the agent, optionally on another model. Owner only.
  // Training (src/training.ts): the worker on the owner's computer claims queued runs and reports on them.
  procedures['ai.languid.train.claim'] = async (input, caller) => {
    trainingCaller(caller)
    const worker = typeof input?.worker === 'string' && input.worker.trim() ? input.worker.trim().slice(0, 100) : 'a computer'
    const got = await training.claim(caller.did, worker, input?.history === true)
    return got ? { key: got.key, run: got.run } : {}
  }
  procedures['ai.languid.train.report'] = async (input, caller) => {
    trainingCaller(caller)
    const key = typeof input?.key === 'string' ? input.key : ''
    let report
    try {
      report = parseReport(input)
    } catch (e) {
      throw invalid(e instanceof Error ? e.message : 'bad report')
    }
    try {
      const run = await training.report(caller.did, key, report)
      return { status: run.status }
    } catch (e) {
      if (e instanceof Error && e.message === 'no such run') throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
      throw e
    }
  }
  /** A run made outside the page, already trained (an import of an earlier run): created as queued, then reported on. */
  procedures['ai.languid.train.create'] = async (input, caller) => {
    trainingCaller(caller)
    const agents = Object.values(reads.view().agents).filter((a) => a.owner === caller.did).map((a) => ({ name: a.name, did: a.agent.did }))
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries(input ?? {})) if (typeof v === 'string' || typeof v === 'number') form.set(k, String(v))
    try {
      const { runFromForm } = await import('./training.ts')
      const { checkSources } = await import('./train-rollouts.ts')
      const run = runFromForm(form, agents, caller.did)
      // The results it trains on, cited: only rollouts in the owner's own training spaces, never holdout data.
      const from = checkSources(input?.from, await training.did(), reads.view().trainingRuns?.[caller.did] ?? [])
      if (from.length) run.data = { ...run.data, from }
      return { key: await training.create(run) }
    } catch (e) {
      throw invalid(e instanceof Error ? e.message : 'bad run')
    }
  }
  // A checkpoint on the owner's Tinker server (custom-endpoints.ts): its provider, adding the id to the server's models when missing.
  // Several samplers are added in one save (its test message is one probe of the server, not one per checkpoint).
  const tinkerProvider = async (did: string, sampler: string | string[]) => {
    const { isTinkerServer } = await import('./train-promote.ts')
    const server = customEndpoints.list(did).find((e) => isTinkerServer(e.baseUrl))
    if (!server) throw new Error('Connect Tinker as your own server first, in Model connections.')
    const missing = [...new Set(typeof sampler === 'string' ? [sampler] : sampler)].filter((x) => !server.models.some((m) => m.id === x))
    if (missing.length) {
      await customEndpoints.save(did, {
        name: server.name, baseUrl: server.baseUrl, auth: server.auth, models: [...server.models.map((m) => m.id), ...missing].join(','),
        contextWindow: server.contextWindow, maxTokens: server.maxTokens, reasoning: server.reasoning, images: server.images,
      }, await chatgpt.runtime(did), server.id)
    }
    await ownerModels(did)
    return server.provider
  }
  /** The agent's model now, as provider/model. */
  const agentModelOf = (h: Harness) => `${h.config.provider}/${h.config.model}`

  /**
   * A write into an agent's holdout space for Training, as its owner. A sign-in from before the training collections
   * were declared is refused (ScopeMissingError): the scope is kept for the owner's next sign-in, and the caller gets
   * a clean 403 with where to sign in, never a 500.
   */
  /**
   * What scoreReply reads for an agent (its episodes, evals and checks), kept two minutes: a training run calls it
   * for every rollout, and loading the episode blobs each time took most of the host's CPU (2026-12-10, 92% steal
   * while Void trained). Any write to the holdout space (episodes, marks, validation) drops it.
   */
  const scoreContexts = new Map<string, { at: number; value: Promise<{ eps: NonNullable<Awaited<ReturnType<typeof import('./train-eval.ts').loadEpisodes>>>; checks: import('./episodes.ts').CheckOptions } | undefined> }>()
  const SCORE_CONTEXT_MS = 2 * 60_000
  /** How long a trainer's reward waits for a job worker before it's scored here. */
  const REPLY_CLAIM_WAIT_MS = 20_000
  const holdoutWrite = async <T>(ownerDid: string, h: Harness, fn: () => Promise<T>): Promise<T> => {
    scoreContexts.delete(h.entry.name)
    try {
      const out = await fn()
      // It worked: the sign-in covers it, so nothing waits on a sign-in for it any more (no Inbox card).
      const { TRAINING_SPACE_SCOPE } = await import('./oauth.ts')
      // Any training scope kept before (an older one named fewer collections) is settled by a write that works.
      const training = (x: string) => x === TRAINING_SPACE_SCOPE || x.startsWith(`space:${NSID.spaceAgent}?collection=ai.languid.train.`)
      if (reads.view().oauthScopes?.allowed?.[ownerDid]?.some(training)) {
        changeOauthScopes((o) => {
          const left = (o.allowed?.[ownerDid] ?? []).filter((x) => !training(x) && x !== 'blob:*/*')
          if (o.allowed) left.length ? (o.allowed[ownerDid] = left) : delete o.allowed[ownerDid]
        })
        log(`training: ${h.entry.name}'s owner's sign-in reaches the training records; nothing waits on a sign-in for them`)
      }
      return out
    } catch (e) {
      if (!(e instanceof XrpcError && (e.error === 'ScopeMissingError' || /missing required scope/i.test(e.detail ?? e.message)))) throw e
      const { TRAINING_SPACE_SCOPE } = await import('./oauth.ts')
      keepScopes(ownerDid, [TRAINING_SPACE_SCOPE, 'blob:*/*'])
      const link = h.entry.self && h.entry.agent.did === ownerDid ? scopeSignInUrl(h.entry.name) : `${serviceOrigin()}/`
      log(`training: ${h.entry.name}'s owner's sign-in doesn't reach the training records; kept ${TRAINING_SPACE_SCOPE} for the next sign-in`)
      throw new XrpcHttpError(403, 'SignInNeeded', `Your sign-in doesn't let Languid keep training records in ${h.entry.name}'s private space yet. Sign in again at ${link}, then run this again. A permission Languid has just added can take up to 11 minutes to be accepted.`)
    }
  }

  /**
   * An agent's episode checks (src/episode-checks.ts): its judge, the questions (grounded, each rubric item of its
   * evals, each owner correction) and each check's validation, made again when the episodes or questions change.
   */
  /** The judge rubrics in held-out evals: what episode checks are made from (episode-checks.ts criteriaFor). */
  const rubricsOf = (cases: import('./evals.ts').CaseRef[]) =>
    cases.flatMap((c) => c.value.steps.flatMap((st) => (st.checks ?? []).flatMap((k) => (k.grader?.$type?.endsWith('#judgeCheck') && typeof k.grader.rubric === 'string' ? [{ id: k.id, ...(k.description ? { description: k.description } : {}), rubric: k.grader.rubric as string, ref: c.uri }] : []))))
  /**
   * What evaluating `checkpoints` of a run will cost (training.ts evaluateEstimate): sampling is free on a free Tinker
   * base and unknown on a paid one; the judge is estimated from the episodes, the questions and its price.
   */
  const checkpointEstimate = async (h: Harness, run: import('./training.ts').TrainRun, eps: { set: import('./episodes.ts').EpisodeSet } | undefined, cases: import('./evals.ts').CaseRef[], o: { checkpoints: number; trials: number; cap: number }) => {
    const [te, ec, evals, tr] = await Promise.all([import('./train-eval.ts'), import('./episode-checks.ts'), import('./evals.ts'), import('./training.ts')])
    const j = evals.trainingJudge(reads.view(), h.entry, h.config as never, h.models)
    const { isDecisionModel } = await import('./decision-judge.ts')
    const questions = eps ? ec.criteriaFor(eps.set, rubricsOf(cases)).length : 0
    const judgeUsd = te.judgeCost(eps?.set, { trials: o.trials, evals: cases.length, questions, ...(j ? { judge: isDecisionModel(j.spec) ? { decision: true as const } : { decision: false as const, price: priceOf(h, j.spec) } } : {}) })
    return tr.evaluateEstimate({ checkpoints: o.checkpoints, ...(freeRun(run) ? { modelUsd: 0 } : {}), judgeUsd, cap: o.cap })
  }
  const checksFor = async (
    h: Harness,
    owner: import('./atproto/space.ts').Actor,
    space: string,
    eps: { set: import('./episodes.ts').EpisodeSet; version: string },
    cases: import('./evals.ts').CaseRef[],
    o: { fresh?: boolean } = {},
  ): Promise<import('./episodes.ts').CheckOptions & { samples?: { episode: string; step: string }[] }> => {
    const [te, ec, evals] = await Promise.all([import('./train-eval.ts'), import('./episode-checks.ts'), import('./evals.ts')])
    const criteria = ec.criteriaFor(eps.set, rubricsOf(cases))
    const j = evals.trainingJudge(reads.view(), h.entry, h.config as never, h.models)
    const judge = j ? te.episodeJudge(h.models as never, j.judge as never) : undefined
    const samples: { episode: string; step: string }[] = []
    const marks = await te.loadMarks(owner, space)
    const marked = new Set(marks.filter((m) => m.kind !== 'silent').map((m) => m.ref))
    // Marks naming an eval are known-bad for that eval's check.
    const evalMarks = new Map<string, Set<string>>()
    for (const m of marks) if (m.eval) evalMarks.set(m.ref, new Set([...(evalMarks.get(m.ref) ?? []), m.eval]))
    // The marks are part of what was validated: a new mark validates again.
    const version = `${eps.version}|${marks.map((m) => m.ref).sort().join(',')}`
    const had = o.fresh ? undefined : await te.loadValidation(owner, space)
    // By content, keys sorted: a record read back from the PDS has its keys in CBOR's order, so comparing JSON text
    // never matched and every call validated again (Void's: every few seconds, 2026-12-10, loading the episodes and
    // asking the judge each time).
    const { canonical } = await import('./tool-stubs.ts')
    const same = had && had.episodes === version && had.judge === j?.spec && canonical(had.criteria) === canonical(criteria)
    let validation = same ? had.validation : undefined
    if (!validation) {
      validation = await withSource('eval', () => ec.validateChecks(eps.set, criteria, judge, marked, evalMarks, samples))
      const v = validation
      await holdoutWrite(owner.did, h, () => te.saveValidation(owner, space, { episodes: version, ...(j ? { judge: j.spec } : {}), criteria, validation: v, samples }))
      const flagged = Object.entries(validation).filter(([, v]) => v.flagged).map(([k]) => k)
      log(`training: validated ${Object.keys(validation).length} checks for ${h.entry.name}${flagged.length ? `; flagged ${flagged.join(', ')}` : ''}`)
    }
    return { ...(judge ? { judge } : {}), criteria: judge ? criteria : [], validation, samples }
  }

  // Scoring (src/train-eval.ts): checkpoints and the agent's current model on its held-out evals and episodes.
  // One evaluation per run at a time, in the background; scores go on the checkpoint and the run.
  const evaluating = new Set<string>()
  /** A model's price per million tokens, as the owner pays it (5% over the provider's price, as hosted calls are billed): 0 for free models. */
  const priceOf = (h: Harness, spec: string) => {
    const i = spec.indexOf('/')
    const c = (h.models.getModel(spec.slice(0, i) as never, spec.slice(i + 1)) as { cost?: { input?: number; output?: number } } | undefined)?.cost
    return { input: (c?.input ?? 0) * 1.05, output: (c?.output ?? 0) * 1.05 }
  }
  /**
   * What an evaluation would cost before it runs (train-eval.ts estimateCost): the agent's current model, and each
   * checkpoint, on its held-out episodes and evals.
   */
  const estimateRun = async (caller: Caller, key: string, o: { trials?: number; steps?: number[] } = {}) => {
    const view = await training.get(caller.did, key)
    if (!view) throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
    const te = await import('./train-eval.ts')
    const { h, owner, evals, readers } = await ownerEvals(view.run.agent, caller)
    const eps = await te.loadEpisodes(owner, evals.holdoutSpace(h.entry))
    const gateCases = await evals.gateCases(readers, h.entry)
    const gate = gateCases.length
    const trials = o.trials ?? 4
    const model = agentModelOf(h)
    const est = (spec: string) => te.estimateCost(eps?.set, { trials, evals: gate, price: priceOf(h, spec) })
    const cur = est(model)
    const had = view.run.current
    const reusable = !!had && had.status === 'done' && had.model === model && (!eps || had.episodes === eps.version)
    return {
      model,
      modelName: h.models.getModel(h.config.provider as never, h.config.model)?.name ?? h.config.model,
      trials,
      evals: gate,
      // CLIs up to 1.15 read `standards`.
      standards: gate,
      replays: cur.replays,
      current: { usd: cur.usd, reusable },
      // Checkpoints run on the owner's Tinker server, whose price Languid doesn't know: free for free bases.
      checkpoints: view.checkpoints.filter((c) => (o.steps ? o.steps.includes(c.step) : true)).map((c) => ({ step: c.step, usd: freeRun(view.run) ? 0 : undefined })),
      // Evaluating the checkpoints, in the words the CLI and the Evaluate button show.
      evaluate: await checkpointEstimate(h, view.run, eps, gateCases, { checkpoints: view.checkpoints.filter((c) => (o.steps ? o.steps.includes(c.step) : true)).length, trials, cap: te.DEFAULT_MAX_COST }),
    }
  }
  /** Whether a run's checkpoints cost nothing to sample: it started from Tinker's free tier. */
  // A trainer's log may name the base without the suffix (thinkingmachines/Inkling-2-Mini): the free tier covers that model.
  const freeRun = (run: import('./training.ts').TrainRun) => /:free$/.test(run.base) || BASES.some((b) => b.free && b.id.split(':')[0] === run.base.split(':')[0])

  // Evaluations are jobs that outlive any restart (src/eval-jobs.ts; Cameron, 2026-12-10: "why did rl1 stop on restart?
  // single thing about language needs to be robust to any kind of restart and operating asynchronously"). Evaluate
  // makes the job; it is kept as it goes; a boot resumes every unfinished one from where it stopped, under its own cap.
  const evaluateRun = async (caller: Caller, key: string, o: { steps?: number[]; current?: boolean; trials?: number; maxCost?: number; force?: boolean } = {}) => {
    const view = await training.get(caller.did, key)
    if (!view) throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
    if (!agentsOf(reads.view(), caller.did).includes(view.run.agent)) throw new Error(`${view.run.agent} isn't one of your agents any more.`)
    if (evaluating.has(key)) throw new Error('This run is being evaluated already.')
    const [te, ej] = await Promise.all([import('./train-eval.ts'), import('./eval-jobs.ts')])
    const { h, owner, evals, readers } = await ownerEvals(view.run.agent, caller)
    const space = await evals.openHoldout(owner, h.entry)
    const cases = await evals.gateCases(readers, h.entry)
    const eps = await te.loadEpisodes(owner, space)
    if (!cases.length && !eps) throw new Error(`${view.run.agent} has no held-out evals or episodes to score against. Add some first.`)
    const trials = o.trials ?? 4
    const current = agentModelOf(h)
    const targets = view.checkpoints.filter((c) => (o.steps ? o.steps.includes(c.step) : true))
    // The current model is scored only when asked (it spends the owner's credit: never by default, Cameron 2026-12-10,
    // after an evaluate scored it unasked), and not again when its scores are for this model and these episodes.
    const had = view.run.current
    const reusable = !!had && had.status === 'done' && had.model === current && (!eps || had.episodes === eps.version)
    const scoreCurrent = o.current === true && (o.force === true || !reusable)
    const maxCost = o.maxCost ?? te.DEFAULT_MAX_COST
    const job = ej.newJob({
      id: `${key}-${Date.now().toString(36)}`,
      owner: caller.did,
      key,
      agent: view.run.agent,
      request: { ...(o.steps ? { steps: o.steps } : {}), current: o.current === true, ...(o.force ? { force: true } : {}), trials, maxCost },
      steps: targets.map((c) => c.step),
      scoreCurrent,
    })
    ej.saveJob(job)
    startEvalJob(job)
    const estimate = await checkpointEstimate(h, view.run, eps, cases, { checkpoints: targets.length, trials, cap: maxCost }).catch((e: unknown) => void log(`training: no estimate for ${key}: ${e instanceof Error ? e.message : e}`))
    return { checkpoints: targets.length, current: scoreCurrent, reused: o.current === true && !scoreCurrent, maxCost, ...(estimate ? { estimate: estimate.label } : {}) }
  }

  /** Run an evaluation job in the background: one per run at a time. */
  const startEvalJob = (job: import('./eval-jobs.ts').EvalJob, resumed = false) => {
    evaluating.add(job.key)
    void withSource('eval', () => runEvalJob(job, resumed))
      .catch((e) => log(`training: evaluation ${job.id} stopped: ${e?.message ?? e}; it resumes at the next start`))
      .finally(() => evaluating.delete(job.key))
  }

  /**
   * An evaluation job, from wherever it is: the current model (when its request asked), then each checkpoint left, each
   * scoring resuming from its kept progress. The job's file goes when it ends; a restart before that resumes it.
   */
  const runEvalJob = async (job: import('./eval-jobs.ts').EvalJob, resumed: boolean) => {
    const [te, ej, evalsMod] = await Promise.all([import('./train-eval.ts'), import('./eval-jobs.ts'), import('./evals.ts')])
    const view = await training.get(job.owner, job.key)
    if (!view || !agentsOf(reads.view(), job.owner).includes(view.run.agent)) {
      log(`training: evaluation ${job.id} ended: its run or agent is gone`)
      return ej.endJob(job.id)
    }
    const at = () => new Date().toISOString()
    const steps = new Set(job.queue.filter((t): t is number => typeof t === 'number'))
    const targets = view.checkpoints.filter((c) => steps.has(c.step))
    // Trials paused on this service (LANGUID_TRIALS): the job waits, kept, for a start where they are on.
    if (evalsMod.trialsPaused()) {
      for (const c of targets) await training.setScores(job.owner, job.key, c.step, { status: 'running', model: c.sampler, waiting: 'trials are paused on this service; it resumes when they are on', at: at() }).catch((e: unknown) => log(`training: waiting not saved: ${e instanceof Error ? e.message : e}`))
      return log(`training: evaluation ${job.id} waits: trials are paused`)
    }
    // Counted only when it really runs again (a job waiting on paused trials isn't coming back from anything).
    if (resumed) {
      job.resumed = (job.resumed ?? 0) + 1
      ej.saveJob(job)
    }
    const caller: Caller = { did: job.owner, via: 'session' }
    const { h, owner, evals, readers } = await ownerEvals(view.run.agent, caller)
    const space = await evals.openHoldout(owner, h.entry)
    const cases = await evals.gateCases(readers, h.entry)
    const eps = await te.loadEpisodes(owner, space)
    const checks = eps ? await checksFor(h, owner, space, eps, cases) : undefined
    const spend = { max: job.request.maxCost, spent: job.spent }
    const save = () => ej.saveJob(job)
    const deps = (record: (s: import('./training.ts').Scores) => Promise<void>, target: import('./eval-jobs.ts').EvalTarget, model: string) => {
      // Progress for another target or model (the agent's model changed meanwhile) isn't resumed, but what it cost
      // still counts against the cap.
      if (job.progress && (job.progress.target !== target || job.progress.model !== model)) {
        spend.spent += job.progress.cost
        job.spent = spend.spent
        delete job.progress
        save()
      }
      return {
      trials: job.request.trials,
      record,
      spend,
      ...(checks ? { checks } : {}),
      episodes: async () => (eps ? { set: eps.set, version: eps.version } : undefined),
      step: (m: string) => te.stepOn(h.models as never, m),
      remote: (m: string) => te.remoteEpisodes(remoteJobsQueue, { agent: h.entry.name, space: h.entry.space, models: h.models as never, spec: m, ...(checks ? { checks } : {}) }),
      evals: async (m: string) => {
        if (!cases.length) return undefined
        const out = await evals.evalAgent(readState(), h.entry, cases, { authority: owner, agent: h.session, writer: owner }, { models: h.models, trials: 1, model: m, gate: true, concurrency: 1 }) // one trial at a time: the host has one shared CPU (src/cpu-room.ts)
        invalidateWatch(h.entry.name, NSID.evalRun)
        if (out.run.status !== 'completed') throw new Error(`the eval run didn't finish: ${out.run.error ?? out.run.status}`)
        const { tally } = await import('./train-promote.ts')
        return tally(out.results)
      },
      // What this scoring did before a restart, if it is the same target on the same model (and episodes).
      ...(job.progress && job.progress.target === target && job.progress.model === model ? { resume: job.progress } : {}),
      save: async (p: import('./train-eval.ts').ScoreProgress) => {
        job.progress = { target, model, ...p }
        save()
      },
      }
    }
    const done = (target: import('./eval-jobs.ts').EvalTarget) => {
      job.queue = job.queue.filter((t) => t !== target)
      job.spent = spend.spent
      delete job.progress
      save()
    }
    const line = (s: import('./training.ts').Scores) =>
      `${s.status}: evals ${s.evals ? `${s.evals.passed}/${s.evals.trials}` : '-'}, stopping ${s.stopping ? `${s.stopping.passed}/${s.stopping.trials}` : '-'}, $${(s.cost ?? 0).toFixed(3)}${s.error ? ` (${s.error})` : ''}`
    if (job.queue.includes('current')) {
      const current = agentModelOf(h)
      const { scores } = await te.scoreModel(current, deps((s) => training.setCurrent(job.owner, job.key, s), 'current', current))
      log(`training: ${view.run.agent}'s ${current} scored ${line(scores)}`)
      done('current')
    }
    // The checkpoints' server, probed once before anything is spent, with patience for a provider that queues: the rows
    // say they are waiting, and only after the window do they fail ("provider not answering"), keeping any earlier
    // complete scores (training.ts keepComplete). A restart while waiting resumes the wait.
    let provider: string | undefined
    if (targets.length) {
      const free = freeRun(view.run) || targets.some((c) => /:free\b/.test(c.sampler))
      try {
        const probe = async () => {
          const p = await tinkerProvider(job.owner, targets.map((c) => c.sampler))
          await te.probeModel(h.models as never, `${p}/${targets[0].sampler}`)
          return p
        }
        provider = await te.untilProviderAnswers(probe, {
          free,
          onWait: async (reason) => {
            log(`training: ${view.run.name}: waiting on its provider: ${reason}`)
            for (const c of targets) await training.setScores(job.owner, job.key, c.step, { status: 'running', model: c.sampler, waiting: reason, at: at() }).catch((e: unknown) => log(`training: waiting not saved: ${e instanceof Error ? e.message : e}`))
          },
        })
      } catch (e) {
        const error = (e instanceof Error ? e.message : String(e)).slice(0, 300)
        for (const c of targets) await training.setScores(job.owner, job.key, c.step, { status: 'failed', model: c.sampler, error, at: at() })
        log(`training: evaluation ${job.id} ended: ${error}`)
        return ej.endJob(job.id)
      }
    }
    for (const c of provider ? targets : []) {
      const model = `${provider}/${c.sampler}`
      const { scores } = await te.scoreModel(model, deps((s) => training.setScores(job.owner, job.key, c.step, s), c.step, model))
      log(`training: ${view.run.name} step ${c.step} scored ${line(scores)}`)
      done(c.step)
    }
    log(`training: evaluating ${view.run.name} spent $${spend.spent.toFixed(3)} of its $${spend.max.toFixed(2)} cap${job.resumed ? ` (resumed ${job.resumed}×)` : ''}`)
    ej.endJob(job.id)
  }

  // After any restart, every unfinished evaluation resumes on its own (Cameron, 2026-12-10). Still nothing starts that an
  // owner didn't ask for: a job exists only because of an Evaluate. Scores left running with no job (from before jobs
  // were kept), and those a restart stopped in the last six hours ("stopped by a restart"), become jobs of what they
  // were: those checkpoints, and the current model only if it was being scored.
  setTimeout(() => {
    void (async () => {
      const ej = await import('./eval-jobs.ts')
      const te = await import('./train-eval.ts')
      // Replies waiting to be graded when the service stopped.
      if (gradeQueue.length && !grading) {
        log(`grading: ${gradeQueue.length} repl${gradeQueue.length === 1 ? 'y' : 'ies'} waiting from before the restart`)
        void drainGrades()
      }
      const jobs = ej.unfinishedJobs()
      for (const j of jobs) {
        if ((j.resumed ?? 0) >= ej.MAX_RESUMES) {
          log(`training: evaluation ${j.id} resumed ${j.resumed} times without finishing; ended`)
          ej.endJob(j.id)
          continue
        }
        if (evaluating.has(j.key)) continue
        log(`training: resuming evaluation ${j.id} of ${j.key}: ${j.queue.join(', ')} left, $${j.spent.toFixed(3)} spent${j.progress ? `, ${j.progress.results.length} replays of ${j.progress.target} kept` : ''}`)
        startEvalJob(j, true)
      }
      const since = Date.now() - 6 * 3600_000
      const stopped = (s: import('./training.ts').Scores | undefined) => !!s && (s.status === 'running' || (s.status === 'failed' && /^stopped by a restart/.test(s.error ?? '') && Date.parse(s.at) > since))
      for (const [owner, keys] of Object.entries(reads.view().trainingRuns ?? {})) {
        if (!keys.length) continue
        for (const { key, run } of await training.list(owner).catch((e: unknown) => (log(`training: listing ${owner}'s runs: ${e instanceof Error ? e.message : e}`), []))) {
          if (evaluating.has(key) || jobs.some((j) => j.key === key)) continue
          const view = await training.get(owner, key).catch((e: unknown) => void log(`training: reading ${key}: ${e instanceof Error ? e.message : e}`))
          if (!view) continue
          const steps = view.checkpoints.filter((c) => stopped(c.attempt ?? c.scores)).map((c) => c.step)
          const current = stopped(run.currentAttempt ?? run.current)
          if (!steps.length && !current) continue
          const job = ej.newJob({ id: `${key}-${Date.now().toString(36)}`, owner, key, agent: run.agent, request: { steps, current, trials: 4, maxCost: te.DEFAULT_MAX_COST }, steps, scoreCurrent: current })
          ej.saveJob(job)
          log(`training: resuming ${run.name}'s interrupted evaluation of ${[...(current ? ['the current model'] : []), ...steps.map((s) => `step ${s}`)].join(', ')}`)
          startEvalJob(job)
        }
      }
    })().catch((e) => log(`training: resuming evaluations: ${e instanceof Error ? e.message : e}`))
  }, 20_000).unref()
  training.onCheckpoint = (_owner, key, added) => log(`training: ${added.length} new checkpoint${added.length === 1 ? '' : 's'} on ${key}; scored when its owner asks (Evaluate)`)

  /** Each checkpoint's gate (training.ts gateFor), against the agent's model now. */
  // The Training pages never wait on loading an agent, its episodes or a PDS fan-out (Cameron, 2026-12-10: "very slow"):
  // what needs them is worked out in the background and kept a few minutes; until then the page shows what it has.
  const trainingCache = new Map<string, { at: number; value?: unknown; pending?: boolean }>()
  const inBackground = <T>(key: string, ttlMs: number, fn: () => Promise<T>): T | undefined => {
    const had = trainingCache.get(key)
    if (had && !had.pending && Date.now() - had.at > ttlMs) trainingCache.set(key, { ...had, pending: true }) // stale: refresh, still show it
    else if (had) return had.value as T | undefined
    else trainingCache.set(key, { at: 0, pending: true })
    void fn().then(
      (value) => trainingCache.set(key, { at: Date.now(), value }),
      (e: unknown) => {
        trainingCache.delete(key)
        log(`training: ${key}: ${e instanceof Error ? e.message : e}`)
      },
    )
    return had?.value as T | undefined
  }
  /** A model's name as the menus say it, from the agent's models when it is loaded. */
  const modelNameIn = (h: Harness | undefined, spec: string) => {
    const i = spec.indexOf('/')
    return (h?.models.getModel(spec.slice(0, i) as never, spec.slice(i + 1)) as { name?: string } | undefined)?.name
  }
  /** Each checkpoint's gate (training.ts gateFor) against the agent's model now, from the agent when it is loaded; locked until then. */
  const gatesOf = async (did: string, view: import('./training.ts').RunView) => {
    const { gateFor } = await import('./training.ts')
    // The agent may be gone (deleted, moved): the page shows no gates rather than failing.
    if (!agentsOf(reads.view(), did).includes(view.run.agent)) return { gates: {}, currentName: undefined }
    const h = loadedStores.get(view.run.agent)
    if (!h) void store(view.run.agent, did).catch((e) => log(`training: loading ${view.run.agent}: ${e?.message ?? e}`))
    const model = h ? agentModelOf(h) : undefined
    const gates: Record<number, import('./training.ts').GateState> = {}
    // Scores still 'running' with no evaluation going here were cut short (a restart): failed, not Evaluating.
    const live = evaluating.has(view.key)
    const cut = <S extends import('./training.ts').Scores | undefined>(x: S): S => (x && x.status === 'running' && !live ? ({ ...x, status: 'failed', error: 'interrupted' } as S) : x)
    for (const c of view.checkpoints) gates[c.step] = model ? gateFor({ ...c, scores: cut(c.scores) }, cut(view.run.current), model) : { open: false, label: 'Checking' }
    const scored = view.run.current?.model
    return {
      gates,
      live,
      // The row shows the model its scores are for; whether that is the agent's model now is its own fact.
      currentName: scored ? (modelNameIn(h, scored) ?? scored.slice(scored.indexOf('/') + 1)) : undefined,
      currentIsNow: !!scored && !!model && scored === model,
    }
  }

  /** What each agent is scored on, for the Training page, from the background (inBackground): none the first time. */
  const casesOf = async (did: string, agents: string[]) =>
    (inBackground(`cases ${did} ${agents.join(',')}`, 5 * 60_000, () => casesNow(did, agents)) ?? []).map((c) => {
      // Jobs change by the second: never from the cache.
      const name = agents.find((a) => (reads.agent(a)?.agent.handle ?? a) === c.agent) ?? c.agent
      const busy = trainJobOf(name, 'generate') ? 'Generating' : trainJobOf(name, 'checks') ? 'Validating' : undefined
      const { busy: _b, ...rest } = c
      return busy ? { ...rest, busy } : rest
    })
  const casesNow = async (did: string, agents: string[]) => {
    const te = await import('./train-eval.ts')
    const mine = new Set(agentsOf(reads.view(), did))
    const out: import('./training-page.ts').AgentCases[] = []
    for (const name of agents.filter((a) => mine.has(a))) {
      const { h, owner, evals, readers } = await ownerEvals(name, { did, via: 'session' } as Caller)
      const space = evals.holdoutSpace(h.entry)
      const [counts, gate, checked] = await Promise.all([te.episodeCounts(owner, space), evals.gateCases(readers, h.entry), te.loadValidation(owner, space)])
      const checks = Object.entries(checked?.validation ?? {}).map(([n, v]) => {
        const c = checked?.criteria.find((x) => x.name === n)
        return { name: n, ...(c?.title ? { title: c.title } : {}), ...(c?.question ? { question: c.question } : {}), agreement: v.agreement, moments: v.moments ?? v.good[1] + (v.needsBad ? v.bad[1] : 0), bad: v.bad[1], exact: !!v.exact, flagged: v.flagged }
      })
      out.push({ agent: h.entry.agent.handle ?? name, sources: counts.sources, holdout: counts.holdout, evals: gate.length, ...(checks.length ? { checks } : {}) })
    }
    return out
  }

  // Use a checkpoint for its agent: the server checks the gate on the stored scores again, then switches the
  // agent's model. The owner's click is their yes; a locked checkpoint is refused with the gate's reason.
  const promoteCheckpoint = async (caller: Caller, key: string, step: number) => {
    const view = await training.get(caller.did, key)
    const c = view?.checkpoints.find((x) => x.step === step)
    if (!view || !c) throw new Error('No such checkpoint.')
    if (!agentsOf(reads.view(), caller.did).includes(view.run.agent)) throw new Error(`${view.run.agent} isn't one of your agents any more.`)
    const { gateFor } = await import('./training.ts')
    const h = await store(view.run.agent, caller.did)
    const from = agentModelOf(h)
    const gate = gateFor(c, view.run.current, from)
    if (!gate.open) throw new Error(`Locked: ${gate.label}.`)
    const provider = await tinkerProvider(caller.did, c.sampler)
    await withLock(h.entry.name, () => h.setModel(provider, c.sampler))
    await training.setPromotion(caller.did, key, step, { status: 'used', from, to: `${provider}/${c.sampler}`, candidate: c.scores?.evals, current: view.run.current?.evals, at: new Date().toISOString() })
    log(`training: ${caller.handle ?? caller.did} switched ${view.run.agent} to ${view.run.name} step ${step} (from ${from})`)
  }
  /** The run's space as the training account, and the agent it's for, owned by the caller; 404 otherwise. */
  const trainingRun = async (input: { key?: unknown } | undefined, caller: Caller) => {
    trainingCaller(caller)
    const key = typeof input?.key === 'string' ? input.key : ''
    const view = await training.get(caller.did, key)
    const repo = view && (await training.repoFor(caller.did, key))
    if (!view || !repo) throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
    return { key, view, repo }
  }
  // Rollouts (src/train-rollouts.ts): k trials of each of the agent's cases on some model, in scratch forks,
  // with the run and results written into the training run's space. Starts in the background.
  procedures['ai.languid.train.sample'] = async (input, caller) => {
    const { view, repo } = await trainingRun(input, caller)
    const keys = Array.isArray(input?.cases) ? (input.cases as unknown[]).filter((k): k is string => typeof k === 'string') : []
    const { MAX_K } = await import('./train-rollouts.ts')
    const k = input?.k === undefined ? 4 : Number(input.k)
    if (!keys.length || keys.length > 200) throw invalid('cases must name 1 to 200 cases')
    if (!Number.isInteger(k) || k < 1 || k > MAX_K) throw invalid(`k must be 1 to ${MAX_K}`)
    if (input?.by === 'holdout') throw invalid('held-out cases never run into a training space')
    const by = input?.by === 'agent' ? 'agent' : 'owner'
    const model = typeof input?.model === 'string' && input.model ? input.model : undefined
    if (model && !/^[\w.-]+\/\S{1,300}$/.test(model)) throw invalid('model is provider/model')
    const { h, owner, evals, cases } = await ownerEvals(view.run.agent, caller)
    const list = await cases(keys, by)
    let started!: (uri: string) => void
    let failed!: (e: unknown) => void
    const uri = new Promise<string>((ok, no) => ((started = ok), (failed = no)))
    void withSource('eval', () => evals.evalAgent(readState(), h.entry, list, { authority: owner, agent: h.session, writer: owner }, { models: h.models, trials: k, model, sink: repo, onStart: started }))
      .catch((e) => {
        failed(e)
        log(`rollouts for training run ${view.key} failed: ${e?.message ?? e}`)
      })
    return { run: await uri }
  }
  // A run's rollouts: each batch, or as training data (passing trials, or pass/fail pairs) with the refs it came from.
  queries['ai.languid.train.getData'] = async (input, caller) => {
    const { view, repo } = await trainingRun(input, caller)
    const r = await import('./train-rollouts.ts')
    if (input?.format !== 'sft' && input?.format !== 'pairs') return { rollouts: r.rolloutSummary(await r.rollouts(repo)) }
    const { h } = await ownerEvals(view.run.agent, caller)
    return r.trainingData(repo, h.entry, { pairs: input.format === 'pairs', ...(typeof input?.run === 'string' ? { run: input.run } : {}) })
  }

  // Long Training calls (generating episodes, validating checks) run as jobs, off the request: the call answers with a
  // job id at once, and getJob says how it's going. In memory: a restart ends them, and getJob then says so (never
  // pending forever). One per agent and kind at a time.
  // Kept in state.json (src/train-jobs.ts): a restart starts free jobs again and fails the others with a reason.
  type TrainJob = import('./train-jobs.ts').TrainJobState
  const trainJobs = new Map<string, TrainJob>(Object.entries(reads.view().trainingJobs ?? {}))
  /** Change the saved jobs (one write path for them). */
  const editTrainJobs = (fn: (all: Record<string, TrainJob>) => void) => editTrainingState((st) => fn((st.trainingJobs ??= {})))
  const saveTrainJob = (j: TrainJob) => {
    try {
      editTrainJobs((all) => {
        // Not the in-memory save time, and not a checks or dataset result (they hold the agent's own text).
        const { savedAt: _s, result, ...rest } = j
        all[j.id] = { ...rest, ...(result !== undefined && j.kind !== 'checks' && j.kind !== 'dataset' ? { result } : {}) }
        // The newest 50.
        for (const old of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - 50))) delete all[old]
      })
    } catch (e) {
      log(`training: job ${j.id} not saved: ${e instanceof Error ? e.message : e}`)
    }
  }
  const runTrainJob = (job: TrainJob, run: (id: string) => Promise<unknown>) => {
    void withSource('eval', () => run(job.id))
      .then((result) => Object.assign(job, { status: 'done', result, endedAt: new Date().toISOString() }))
      .catch((e: unknown) => {
        Object.assign(job, { status: 'failed', error: (e instanceof Error ? e.message : String(e)).slice(0, 500), endedAt: new Date().toISOString() })
        log(`training: ${job.kind} for ${job.agent} failed: ${job.error}`)
      })
      .finally(() => saveTrainJob(job))
  }
  const startTrainJob = (kind: TrainJob['kind'], agent: string, owner: string, run: (id: string) => Promise<unknown>, input: Record<string, unknown> = {}) => {
    // One per agent and kind, and per run for a run's own job (a preview of an agent's data isn't its run's build).
    const going = [...trainJobs.values()].find((j) => j.kind === kind && j.agent === agent && j.status === 'running' && j.input?.key === input.key)
    if (going) return going.id
    const id = tid()
    const job: TrainJob = { id, kind, agent, owner, input, status: 'running', startedAt: new Date().toISOString() }
    trainJobs.set(id, job)
    saveTrainJob(job)
    runTrainJob(job, run)
    for (const old of [...trainJobs.keys()].slice(0, Math.max(0, trainJobs.size - 50))) trainJobs.delete(old)
    return id
  }
  const trainJobProgress = (id: unknown, progress: string) => {
    const j = typeof id === 'string' ? trainJobs.get(id) : undefined
    if (!j) return
    j.progress = progress
    // Saved now and then, not on every step: state.json is written whole.
    if (!j.savedAt || Date.now() - j.savedAt > 15_000) (j.savedAt = Date.now()), saveTrainJob(j)
  }
  // After a restart every job resumes (Cameron, 2026-12-10): a generation from its cursor, a dataset build and a checks
  // validation again from the start (a validation is the owner's own request: its judge calls stay within it).
  setTimeout(() => {
    void (async () => {
      const { afterRestart } = await import('./train-jobs.ts')
      const { keep, resume } = afterRestart(Object.fromEntries(trainJobs))
      trainJobs.clear()
      for (const [id, j] of Object.entries(keep)) trainJobs.set(id, j)
      editTrainJobs((all) => {
        for (const id of Object.keys(all)) delete all[id]
        Object.assign(all, keep)
      })
      for (const job of resume) {
        log(`training: starting ${job.kind} for ${job.agent} again after a restart (${job.restarts} so far)`)
        const caller = { did: job.owner, via: 'session', handle: reads.view().owners?.[job.owner]?.handle } as Caller
        const handler = job.kind === 'generate' ? procedures['ai.languid.train.putEpisodes'] : job.kind === 'dataset' ? procedures['ai.languid.train.buildDataset'] : procedures['ai.languid.train.validateChecks']
        runTrainJob(job, (id) => handler({ ...job.input, __job: id }, caller))
      }
    })().catch((e) => log(`training: resuming jobs failed: ${e instanceof Error ? e.message : e}`))
  }, 30_000).unref()
  /** The running job of an agent's, by kind, for the Training page. */
  const trainJobOf = (agent: string, kind: TrainJob['kind']) => [...trainJobs.values()].find((j) => j.agent === agent && j.kind === kind && j.status === 'running')
  queries['ai.languid.train.getJob'] = async (input, caller) => {
    trainingCaller(caller)
    const j = typeof input?.job === 'string' ? trainJobs.get(input.job) : undefined
    if (!j || j.owner !== caller.did) throw new XrpcHttpError(404, 'JobNotFound', 'no such job: the service may have restarted since it began; run it again')
    const { owner: _o, input: _i, savedAt: _s, ...shown } = j
    return shown
  }
  // Ingest from any trainer (languid train log): points, checkpoints, cost and status for a run, found by key or by
  // name among the agent's runs; a name that isn't there yet makes the run (base and method needed), already running.
  procedures['ai.languid.train.log'] = async (input, caller) => {
    trainingCaller(caller)
    const ref = typeof input?.run === 'string' ? input.run.trim() : ''
    if (!ref) throw invalid('run is a run key or name')
    const all = await training.list(caller.did)
    // The agent by name or handle; without one, a run key says whose run it is.
    const agent = typeof input?.agent === 'string' && input.agent ? input.agent : (all.find((r) => r.key === ref)?.run.agent ?? '')
    const entry = Object.values(reads.view().agents).find((a) => a.owner === caller.did && (a.name === agent || a.agent.handle.toLowerCase() === agent.toLowerCase()))
    if (!entry) throw new XrpcHttpError(404, 'AgentNotFound', agent ? `no agent ${agent} of yours` : `no run ${ref} of yours: give the agent too`)
    let report
    try {
      report = parseReport(input)
    } catch (e) {
      throw invalid(e instanceof Error ? e.message : 'bad report')
    }
    const runs = all.filter((r) => r.run.agent === entry.name)
    let key = runs.find((r) => r.key === ref)?.key ?? runs.find((r) => r.run.name === ref)?.key
    const created = !key
    // Not a run of the agent's, and nothing to make one from: say which runs there are.
    if (!key && (typeof input?.base !== 'string' || typeof input?.method !== 'string')) {
      throw new XrpcHttpError(404, 'RunNotFound', `No run '${ref}' for ${entry.agent.handle}. Runs: ${runs.map((r) => `${r.run.name} (${r.key})`).join(', ') || 'none'}. To make one, give --base and --method.`)
    }
    if (!key) {
      try {
        const { runFromLog } = await import('./training.ts')
        key = await training.create(runFromLog({ owner: caller.did, agent: entry.name, agentDid: entry.agent.did, name: ref, base: input?.base, method: input?.method }))
      } catch (e) {
        throw invalid(e instanceof Error ? e.message : 'bad run')
      }
      // Never queued: a computer running `languid train work` must not pick up a run another trainer runs.
      report.status ??= 'running'
    }
    const run = await training.report(caller.did, key, report)
    log(`training: ${caller.handle ?? caller.did} logged ${report.points?.length ?? 0} points, ${(report.checkpoints?.length ?? 0) + (report.checkpoint ? 1 : 0)} checkpoints to ${entry.name}'s ${run.name}${created ? ' (new)' : ''}`)
    return { key, status: run.status, created }
  }
  // Score a run's checkpoints (all, or `steps`) and the agent's current model when its scores are missing or stale (or `current`).
  procedures['ai.languid.train.evaluate'] = async (input, caller) => {
    trainingCaller(caller)
    const key = typeof input?.key === 'string' ? input.key : ''
    const steps = Array.isArray(input?.steps) ? (input.steps as unknown[]).filter((n): n is number => Number.isInteger(n)) : undefined
    const trials = input?.trials === undefined ? undefined : Number(input.trials)
    if (trials !== undefined && (!Number.isInteger(trials) || trials < 1 || trials > 8)) throw invalid('trials must be 1 to 8')
    const maxCost = input?.maxCost === undefined ? undefined : Number(input.maxCost)
    if (maxCost !== undefined && !(maxCost > 0 && maxCost <= 100)) throw invalid('maxCost is dollars, more than 0 and at most 100')
    try {
      // The current model is scored only with current: true, the caller's explicit yes to spending on it.
      return await evaluateRun(caller, key, { ...(steps ? { steps } : {}), current: input?.current === true, ...(input?.force === true ? { force: true } : {}), ...(trials ? { trials } : {}), ...(maxCost !== undefined ? { maxCost } : {}) })
    } catch (e) {
      if (e instanceof XrpcHttpError) throw e
      throw invalid(e instanceof Error ? e.message : 'evaluation failed to start')
    }
  }
  // Grade an agent's replies against its evals, or stop (src/grading.ts). Owner only.
  procedures['ai.languid.agent.setGrading'] = async (input, caller) => {
    if (typeof input?.on !== 'boolean') throw invalid('on is true or false')
    const name = typeof input?.agent === 'string' ? (agentNameOf(reads.view(), input.agent) ?? input.agent) : input?.agent
    const h = await store(name, caller.did)
    await setGrading(h, input.on)
    log(`${caller.handle ?? caller.did} turned ${input.on ? 'on' : 'off'} grading for ${h.entry.name}`)
    return { on: input.on }
  }
  // What an evaluation would cost, before it runs: the current model's estimate, and whether its scores can be reused.
  // A run and its scores, for a trainer or a script (languid train show): `run` is a run key, or `agent` alone means the
  // agent's newest run. Each checkpoint's newest complete scores, an attempt after them if any (training.ts
  // keepComplete), why one failed, and its gate, as the page shows them. Owner only, like every Training method.
  queries['ai.languid.train.getRun'] = async (input, caller) => {
    trainingCaller(caller)
    let key = typeof input?.run === 'string' ? input.run : ''
    if (!key) {
      const agent = typeof input?.agent === 'string' ? (agentNameOf(reads.view(), input.agent) ?? input.agent) : ''
      if (!agent) throw invalid('name a run, or an agent for its newest run')
      key = (await training.list(caller.did)).find((r) => r.run.agent === agent)?.key ?? ''
      if (!key) throw new XrpcHttpError(404, 'RunNotFound', `${input.agent} has no training runs`)
    }
    const view = await training.get(caller.did, key)
    if (!view) throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
    const { failReason, lastPointStep, runStatusLine, stoppedAtCap } = await import('./training.ts')
    const g = await gatesOf(caller.did, view).catch((e: unknown) => (log(`training: no gates for ${key}: ${e instanceof Error ? e.message : e}`), undefined))
    const gates: Record<number, import('./training.ts').GateState> = g?.gates ?? {}
    const state = (s: import('./training.ts').Scores) => (s.status === 'failed' && stoppedAtCap(s) ? 'stopped at cap' : s.status === 'running' && s.waiting ? 'waiting on provider' : s.status)
    const scores = (s: import('./training.ts').Scores | undefined) =>
      s
        ? {
            state: state(s),
            model: s.model,
            ...(s.status === 'failed' ? { reason: failReason(s), ...(s.error ? { error: s.error } : {}) } : {}),
            ...(s.evals ? { evals: s.evals } : {}),
            ...(s.stopping ? { stopping: s.stopping } : {}),
            ...(s.checks ? { checks: s.checks } : {}),
            ...(s.flagged?.length ? { flagged: s.flagged } : {}),
            ...(s.cost !== undefined ? { cost: s.cost } : {}),
            ...(s.progress ? { progress: s.progress } : {}),
            ...(s.waiting ? { waiting: s.waiting } : {}),
            ...(s.episodes ? { episodes: s.episodes } : {}),
            at: s.at,
          }
        : undefined
    const r = view.run
    return {
      key,
      name: r.name,
      agent: r.agent,
      status: r.status,
      statusLine: runStatusLine(r, lastPointStep(view)),
      base: r.base,
      method: r.method,
      ...(r.cost !== undefined ? { cost: r.cost } : {}),
      ...(r.current ? { current: scores(r.current) } : {}),
      ...(r.currentAttempt ? { currentAttempt: scores(r.currentAttempt) } : {}),
      evaluating: evaluating.has(key),
      checkpoints: view.checkpoints.map((c) => ({
        step: c.step,
        ...(c.name ? { name: c.name } : {}),
        sampler: c.sampler,
        ...(c.scores ? { scores: scores(c.scores) } : {}),
        ...(c.attempt ? { attempt: scores(c.attempt) } : {}),
        ...(gates[c.step] ? { gate: gates[c.step] } : {}),
        ...(c.promotion ? { promotion: c.promotion } : {}),
      })),
    }
  }
  queries['ai.languid.train.estimate'] = async (input, caller) => {
    trainingCaller(caller)
    const trials = input?.trials === undefined ? undefined : Number(input.trials)
    if (trials !== undefined && (!Number.isInteger(trials) || trials < 1 || trials > 8)) throw invalid('trials must be 1 to 8')
    return estimateRun(caller, typeof input?.key === 'string' ? input.key : '', { ...(trials ? { trials } : {}) })
  }
  // Validate an agent's episode checks again now (src/episode-checks.ts): each check on what the agent really did.
  procedures['ai.languid.train.validateChecks'] = async (input, caller) => {
    trainingCaller(caller)
    // Long (a judge request per moment): a job the caller follows with ai.languid.train.getJob.
    if (typeof input?.__job !== 'string') {
      const { h } = await ownerEvals(input?.agent, caller)
      return { job: startTrainJob('checks', h.entry.name, caller.did, (id) => procedures['ai.languid.train.validateChecks']({ ...input, __job: id }, caller), { agent: h.entry.name }) }
    }
    const te = await import('./train-eval.ts')
    const { h, owner, evals, readers } = await ownerEvals(input?.agent, caller)
    const space = await evals.openHoldout(owner, h.entry)
    const eps = await te.loadEpisodes(owner, space)
    if (!eps) throw invalid(`${h.entry.name} has no episodes yet: languid train episodes generate ${h.entry.name}`)
    const { validation, criteria, samples } = await checksFor(h, owner, space, eps, await evals.gateCases(readers, h.entry), { fresh: true })
    return {
      checks: Object.entries(validation ?? {}).map(([name, v]) => ({ name, title: criteria?.find((c) => c.name === name)?.title, question: criteria?.find((c) => c.name === name)?.question, agreement: v.agreement, good: v.good, bad: v.bad, flagged: v.flagged, exact: !!v.exact })),
      // What the judge read for two good moments: to check its input when a check fails everything.
      samples,
    }
  }
  // A trainer's reward for one rollout on a training episode: the replayed reply's checks and reward, the way scores
  // count them (flagged checks left out). Held-out episodes are refused: their signal never reaches training.
  procedures['ai.languid.train.scoreReply'] = async (input, caller) => withEvalRun({ kind: 'reward' }, () => scoreReplyNow(input, caller))
  const scoreReplyNow: Handler = async (input, caller) => {
    trainingCaller(caller)
    const [te, ep] = await Promise.all([import('./train-eval.ts'), import('./episodes.ts')])
    const { h, owner, evals, readers } = await ownerEvals(input?.agent, caller)
    const space = evals.holdoutSpace(h.entry)
    const cached = scoreContexts.get(h.entry.name)
    let loading = cached && Date.now() - cached.at < SCORE_CONTEXT_MS ? cached.value : undefined
    if (!loading) {
      loading = (async () => {
        const eps = await te.loadEpisodes(owner, space)
        return eps ? { eps, checks: await checksFor(h, owner, space, eps, await evals.gateCases(readers, h.entry)) } : undefined
      })()
      const entry = { at: Date.now(), value: loading }
      scoreContexts.set(h.entry.name, entry)
      // A failed load isn't kept. One that wrote (checksFor saving a new validation) dropped itself: the next call
      // reads it back unchanged and keeps that.
      loading.catch(() => scoreContexts.get(h.entry.name) === entry && scoreContexts.delete(h.entry.name))
    }
    const ctx = await loading
    const eps = ctx?.eps
    const e = eps?.set.episodes.find((x) => x.id === input?.episode)
    if (!eps || !e) throw new XrpcHttpError(404, 'EpisodeNotFound', 'no such episode')
    if (e.holdout) throw invalid('held-out episodes are never scored for training')
    const raw = Array.isArray(input?.steps) ? (input.steps as unknown[]).slice(0, 20) : []
    if (!raw.length) throw invalid('steps is the rollout: [{ text, calls: [{ name, args }] }], one per model call')
    const steps = raw.map((s, i) => {
      const o = (s && typeof s === 'object' ? s : {}) as { text?: unknown; calls?: unknown }
      const calls = (Array.isArray(o.calls) ? o.calls : []).slice(0, 20).map((c, n) => {
        const k = (c && typeof c === 'object' ? c : {}) as { id?: unknown; name?: unknown; args?: unknown }
        return { id: typeof k.id === 'string' ? k.id : `c${i}-${n}`, name: String(k.name ?? ''), args: k.args && typeof k.args === 'object' ? (k.args as Record<string, unknown>) : {} }
      })
      return { text: typeof o.text === 'string' ? o.text.slice(0, 20_000) : '', calls }
    })
    // On a job worker when the service has them (src/remote-jobs.ts): the replay and its checks run there, the judge's
    // questions come back here. A trainer waits on this call, so a worker gets 20 seconds to take it (a cold start),
    // then it runs here.
    const remote = remoteJobsQueue?.available() ? remoteJobsQueue : undefined
    const judge = ctx.checks.judge
    const payload: import('./job-worker.ts').ReplyPayload = {
      episode: e,
      context: eps.set.contexts[e.context],
      steps,
      ...(ctx.checks.criteria ? { criteria: ctx.checks.criteria } : {}),
      ...(ctx.checks.validation ? { validation: ctx.checks.validation } : {}),
      ...(judge ? { judge: true } : {}),
    }
    const there = remote
      ? await withSource('eval', () => remote.submit('reply', payload, { agent: h.entry.name, space, ...(judge ? { askAll: (q: string[], step: string) => judge.askAll(q, step) } : {}) }, undefined, { claimWaitMs: REPLY_CLAIM_WAIT_MS }))
      : undefined
    let r: import('./episodes.ts').EpisodeResult
    if (there !== undefined) r = te.episodeResultOf(there, e)
    else {
      // Waits for CPU, but never past the trainer's patience: Cloudflare gives a request 100 seconds.
      if (remote) await Promise.race([(await import('./cpu-room.ts')).cpuRoom(), new Promise((resolve) => setTimeout(resolve, 30_000).unref())])
      let i = 0
      const replay: import('./episodes.ts').StepFn = async () => {
        if (i >= steps.length) throw new Error('the rollout ended before a reply without calls')
        return steps[i++]
      }
      r = await withSource('eval', () => ep.runEpisode(e, eps.set.contexts[e.context], replay, ctx.checks))
    }
    return { passed: r.passed, reward: r.reward, end: r.end, sends: r.sends, checks: r.checks, ...(r.error ? { error: r.error } : {}) }
  }
  // Episodes (src/episodes.ts), kept private in the agent's holdout space: cut from its own threads (generate), or a
  // hand-made file under one ATIF file's prompt and tools (import). Building them calls no model.
  procedures['ai.languid.train.putEpisodes'] = async (input, caller) => {
    trainingCaller(caller)
    // Cutting episodes from every thread takes minutes (Cloudflare gives a request 100 s): a job, followed with getJob.
    if (input?.mode !== 'import' && typeof input?.__job !== 'string') {
      const { h } = await ownerEvals(input?.agent, caller)
      return { job: startTrainJob('generate', h.entry.name, caller.did, (id) => procedures['ai.languid.train.putEpisodes']({ ...input, __job: id }, caller), { agent: h.entry.name, mode: 'generate', ...(Array.isArray(input?.channels) ? { channels: input.channels } : {}) }) }
    }
    const ep = await import('./episodes.ts')
    const te = await import('./train-eval.ts')
    const { CHANNELS } = await import('./outbound-sends.ts')
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const space = await evals.openHoldout(owner, h.entry)
    if (input?.mode === 'import') {
      const cases = typeof input?.cases === 'string' ? input.cases : ''
      if (!cases || cases.length > 8_000_000) throw invalid('cases is the JSONL text, up to 8 MB')
      let set
      try {
        set = ep.importCases(cases, ep.contextFromAtif(input?.context), { ...(Number.isInteger(input?.maxSteps) ? { maxSteps: Math.min(20, Math.max(1, Number(input.maxSteps))) } : {}), ...(typeof input?.label === 'string' ? { label: input.label.slice(0, 80) } : {}) })
      } catch (e) {
        throw invalid(e instanceof Error ? e.message : 'bad cases')
      }
      const label = typeof input?.label === 'string' ? input.label.slice(0, 80) : 'cases'
      const rec = await holdoutWrite(owner.did, h, () => te.saveEpisodes(owner, space, te.importKey(), set, { source: 'import', label }))
      log(`training: ${caller.handle ?? caller.did} imported ${rec.count} episodes for ${h.entry.name}`)
      return { count: rec.count, holdout: rec.holdout, kinds: rec.kinds }
    }
    const channels = Array.isArray(input?.channels) ? (input.channels as unknown[]).filter((c): c is import('./outbound-sends.ts').Channel => CHANNELS.includes(c as never)) : undefined
    const { cpuRoom } = await import('./cpu-room.ts')
    const threads = h.threadList({ runs: true, archived: true }).slice(0, 80)
    // One thread at a time, never holding the exports: each becomes its episodes and is let go. Gently: a pause and a
    // turn of the event loop around each, so pages are served between them (Void's generation took the host's CPU,
    // 2026-12-10).
    const breathe = () => new Promise((ok) => setTimeout(ok, 150))
    const exportOne = async (rkey: string) => {
      await cpuRoom()
      await breathe()
      return h.exportTrajectory(rkey).catch((e: unknown) => {
        log(`training: no trajectory for ${h.entry.name}/${rkey}: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
    }
    // A cursor (Cameron, 2026-12-10: robust to any restart): every 10 threads, what is cut so far and where it got are
    // kept in a file of the job's; a restart resumes there, over the same threads in the same order.
    type Cursor = { agent: string; threads: string[]; i: number; byChannel: [string, import('./episodes.ts').EpisodeSet][]; fallback?: import('./episodes.ts').EpContext }
    const cursorFile = typeof input?.__job === 'string' ? path.join(home(), 'train-cursors', `${String(input.__job).replace(/[^A-Za-z0-9_-]/g, '_')}.json`) : undefined
    const cursor = ((): Cursor | undefined => {
      try {
        const c = cursorFile ? (JSON.parse(fs.readFileSync(cursorFile, 'utf8')) as Cursor) : undefined
        return c && c.agent === h.entry.name && Array.isArray(c.threads) ? c : undefined
      } catch {
        return undefined
      }
    })()
    const order = cursor?.threads ?? threads.map((t) => t.rkey)
    if (cursor) log(`training: generating ${h.entry.name}'s episodes from thread ${cursor.i + 1} of ${order.length}, where a restart stopped it`)
    // A thread with no reply in it (an unanswered Bluesky mention) has no prompt of its own: it gets the agent's newest,
    // from the newest thread that has one.
    let fallback: import('./episodes.ts').EpContext | undefined = cursor?.fallback
    for (const t of cursor ? [] : threads.slice(0, 10)) {
      const x = await exportOne(t.rkey)
      if (x?.steps[0]?.source === 'system' && x.agent.tool_definitions?.length) {
        fallback = ep.contextFromAtif(x)
        break
      }
    }
    // Wakes the owner marked: silence was right there.
    const silent = new Set((await te.loadMarks(owner, space)).filter((m) => m.kind === 'silent').map((m) => m.ref))
    // One set per channel, each the newest wakes of that channel, so no set outgrows a blob and each regenerates alone.
    const byChannel = new Map<string, import('./episodes.ts').EpisodeSet>(cursor?.byChannel ?? [])
    const keepCursor = (i: number) => {
      if (!cursorFile) return
      fs.mkdirSync(path.dirname(cursorFile), { recursive: true, mode: 0o700 })
      writeFileAtomicQuiet(cursorFile, JSON.stringify({ agent: h.entry.name, threads: order, i, byChannel: [...byChannel], ...(fallback ? { fallback } : {}) } satisfies Cursor))
    }
    const kinds: Record<string, number> = {}
    let count = 0
    let holdout = 0
    const perChannel: Record<string, number> = {}
    try {
    for (let i = cursor?.i ?? 0; i < order.length; i++) {
      const rkey = order[i]
      trainJobProgress(input?.__job, `${i + 1}/${order.length} threads`)
      if (i % 10 === 0) keepCursor(i)
      const traj = await exportOne(rkey)
      if (!traj) continue
      await new Promise((ok) => setImmediate(ok))
      const got = ep.episodesFrom(traj, { thread: rkey, ...(channels?.length ? { channels } : {}), ...(fallback ? { fallback } : {}), silent })
      for (const e of got.episodes) {
        const set = byChannel.get(e.channel) ?? { contexts: {}, episodes: [] }
        byChannel.set(e.channel, set)
        set.contexts[e.context] ??= got.contexts[e.context]
        set.episodes.push(e)
      }
    }
    for (const [channel, set] of byChannel) {
      set.episodes = ep.cutChannel(set.episodes)
      // Too big for one blob (long prompts): the oldest half goes until it fits.
      while (set.episodes.length > 1 && JSON.stringify(set).length > 9_000_000) set.episodes = set.episodes.slice(Math.floor(set.episodes.length / 2))
      const used = new Set(set.episodes.map((e) => e.context))
      for (const k of Object.keys(set.contexts)) if (!used.has(k)) delete set.contexts[k]
      if (JSON.stringify(set).length > 9_000_000) throw invalid(`${channel}: one moment is bigger than a set may be (9 MB)`)
      const rec = await holdoutWrite(owner.did, h, () => te.saveEpisodes(owner, space, `generated-${channel}`, set, { source: 'generated', label: channel }))
      count += rec.count
      holdout += rec.holdout
      perChannel[channel] = rec.count
      for (const [k, n] of Object.entries(rec.kinds)) kinds[k] = (kinds[k] ?? 0) + n
    }
    } finally {
      // Finished, or failed for its own reasons: no cursor to resume (a crash never gets here).
      if (cursorFile) fs.rmSync(cursorFile, { force: true })
    }
    // The one set for every channel, from before sets were per channel, would count each moment twice.
    if (!channels?.length) await new SpaceRepo(owner, space, owner.did).delete(te.EPISODES_NSID, 'generated').catch((e: unknown) => log(`training: old episode set for ${h.entry.name} not removed: ${e instanceof Error ? e.message : e}`))
    log(`training: ${caller.handle ?? caller.did} cut ${count} episodes (${holdout} held out) from ${threads.length} of ${h.entry.name}'s threads: ${JSON.stringify(perChannel)}`)
    return { count, holdout, kinds, channels: perChannel }
  }
  // Mark a moment bad (a thread, or one episode by id): a known-bad case every check must fail to count. Owner only.
  procedures['ai.languid.train.markBad'] = async (input, caller) => {
    trainingCaller(caller)
    const te = await import('./train-eval.ts')
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const ref = typeof input?.ref === 'string' ? input.ref.trim() : ''
    if (!/^[\w:.\/-]{1,300}$/.test(ref)) throw invalid('ref is a thread key, an episode id or a wake record')
    const space = await evals.openHoldout(owner, h.entry)
    const kind = input?.kind === 'silent' ? 'silent' : 'bad'
    // `standard` is what CLIs up to 1.15 send.
    const named = typeof input?.eval === 'string' ? input.eval : input?.standard
    const check = typeof named === 'string' && /^[\w :.-]{1,120}$/.test(named) ? (/^(eval|standard):/.test(named) ? named.replace(/^standard:/, 'eval:') : `eval:${named.toLowerCase()}`) : undefined
    const n = await holdoutWrite(owner.did, h, () => te.addMark(owner, space, ref, typeof input?.note === 'string' ? input.note : undefined, kind, check))
    log(`training: ${caller.handle ?? caller.did} marked ${ref} ${kind} for ${h.entry.name} (${n} marks)`)
    return { marks: n }
  }
  // The agent's episode sets, by count; with `format: jsonl`, the episodes a trainer may learn from (never the held-out ones).
  queries['ai.languid.train.getEpisodes'] = async (input, caller) => {
    trainingCaller(caller)
    const te = await import('./train-eval.ts')
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const got = await te.loadEpisodes(owner, evals.holdoutSpace(h.entry))
    const sets = (got?.records ?? []).map((r) => ({ key: r.rkey, source: r.value.source, label: r.value.label, count: r.value.count, holdout: r.value.holdout, kinds: r.value.kinds, ...(r.value.sources ? { sources: r.value.sources } : {}), createdAt: r.value.createdAt }))
    if (input?.format !== 'train') return { sets }
    const train = (got?.set.episodes ?? []).filter((e) => !e.holdout)
    return { sets, contexts: Object.fromEntries([...new Set(train.map((e) => e.context))].map((k) => [k, got!.set.contexts[k]])), episodes: train }
  }

  // Training data from the agent's own history (src/train-dataset.ts), built here for any agent. With `key`, into that
  // run's space (the run waits for it before a computer may claim it); without, a preview: counts and a few examples
  // described. Reading every thread takes minutes: a job, followed with getJob. Calls no model.
  procedures['ai.languid.train.buildDataset'] = async (input, caller) => {
    trainingCaller(caller)
    const key = typeof input?.key === 'string' ? input.key : undefined
    const run = key ? (await trainingRun({ key }, caller)).view.run : undefined
    if (run && run.data.source !== 'history') throw invalid('that run trains on a file')
    const agent = run?.agent ?? input?.agent
    if (typeof input?.__job !== 'string') {
      const { h } = await ownerEvals(agent, caller)
      return { job: startTrainJob('dataset', h.entry.name, caller.did, (id) => procedures['ai.languid.train.buildDataset']({ ...input, __job: id }, caller), { agent: h.entry.name, ...(key ? { key } : {}) }) }
    }
    const ds = await import('./train-dataset.ts')
    const te = await import('./train-eval.ts')
    const { cpuRoom } = await import('./cpu-room.ts')
    const { h, owner, evals } = await ownerEvals(agent, caller)
    const holdout = evals.holdoutSpace(h.entry)
    try {
      const [stored, marks] = await Promise.all([te.loadEpisodes(owner, holdout), te.loadMarks(owner, holdout)])
      const threads = h.threadList({ runs: true, archived: true }).map((t) => t.rkey)
      // One thread at a time and gently, as generating episodes does: pages are served between them.
      const got = await ds.buildDataset({
        threads,
        agent: h.entry.agent.did,
        stored: stored?.set.episodes ?? [],
        marks,
        progress: (p) => trainJobProgress(input.__job, p),
        load: async (rkey) => {
          await cpuRoom()
          await new Promise((ok) => setTimeout(ok, 150))
          return h.exportTrajectory(rkey).catch((e: unknown) => {
            log(`training: no trajectory for ${h.entry.name}/${rkey}: ${e instanceof Error ? e.message : e}`)
            return undefined
          })
        },
      })
      log(`training: ${caller.handle ?? caller.did} built ${got.stats.examples} examples from ${got.stats.threads} of ${h.entry.name}'s threads (${got.stats.heldOut} turns held out)${key ? ` for run ${key}` : ''}: ${JSON.stringify(got.stats.excluded)}`)
      if (key) {
        if (!got.examples.length) throw new Error(`${h.entry.name} has no turns to train on yet`)
        await training.setDataset(caller.did, key, got.examples, got.stats)
      }
      return { stats: got.stats, samples: got.examples.slice(-3).map(ds.describe) }
    } catch (e) {
      if (key) await training.fail(caller.did, key, `Training data: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500)).catch((x: unknown) => log(`training: run ${key} not marked failed: ${x instanceof Error ? x.message : x}`))
      throw e
    }
  }
  // A history run's examples, for the computer that trains it (languid train work). Owner only.
  queries['ai.languid.train.getDataset'] = async (input, caller) => {
    const { key, view } = await trainingRun(input, caller)
    if (view.run.data.source !== 'history' || !view.run.data.dataset) throw new XrpcHttpError(404, 'DatasetNotFound', 'that run has no training data built')
    return { examples: await training.dataset(caller.did, key) }
  }

  procedures['ai.languid.eval.runCases'] = async (input, caller) => {
    const keys = Array.isArray(input?.cases) ? (input.cases as unknown[]).filter((k): k is string => typeof k === 'string') : []
    if (!keys.length || keys.length > 200) throw invalid('cases must name 1 to 200 cases')
    const trials = input?.trials === undefined ? 1 : Number(input.trials)
    if (!Number.isInteger(trials) || trials < 1 || trials > 8) throw invalid('trials must be 1 to 8')
    const { cases, startRun } = await ownerEvals(input?.agent, caller)
    const model = typeof input?.model === 'string' && input.model ? input.model : undefined
    const judge = typeof input?.judge === 'string' && input.judge ? input.judge : undefined
    return { run: await startRun(await cases(keys, evalAuthor(input?.by, 'agent')), { trials, model, judge }) }
  }

  // An eval run's results, trial by trial, without transcripts: for `languid eval examine --wait`. Held-out
  // results (in the holdout space) are included: this is the owner. Owner only.
  // An agent's eval results between two times, each with what its trial tried to send (a post's collection, text and
  // reply target, read from its trajectory): to see what a trial did outside, if anything. Reads only; owner only;
  // works while trials are paused.
  queries['ai.languid.eval.listResults'] = async (input, caller) => {
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const since = typeof input?.since === 'string' ? input.since : '1970-01-01'
    const until = typeof input?.until === 'string' ? input.until : '9999'
    const which = input?.space === 'holdout' ? ['holdout'] : input?.space === 'main' ? ['main'] : ['main', 'holdout']
    const { tidAt } = await import('./grading.ts')
    const from = tidAt(Date.parse(since) || 0)
    const repos: { space: string; repo: SpaceRepo; actor: import('./atproto/space.ts').Actor; did: string }[] = []
    if (which.includes('main')) {
      repos.push({ space: h.entry.space, repo: new SpaceRepo(owner, h.entry.space, h.entry.owner), actor: owner, did: h.entry.owner })
      // An agent on its owner's own account has one repo there, not two.
      if (h.entry.agent.did !== h.entry.owner) repos.push({ space: h.entry.space, repo: new SpaceRepo(h.session, h.entry.space, h.entry.agent.did), actor: h.session, did: h.entry.agent.did })
    }
    if (which.includes('holdout')) repos.push({ space: evals.holdoutSpace(h.entry), repo: new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner), actor: owner, did: h.entry.owner })
    const runs = new Map<string, Record<string, unknown> | null>()
    const out: Record<string, unknown>[] = []
    const unread: { space: string; repo: string; reason: string }[] = []
    const { sendsOf, replyTargetOfCall } = await import('./outbound-sends.ts')
    const { postTextIn } = await import('./episode-checks.ts')
    for (const r of repos) {
      const list = await r.repo.listFrom<{ createdAt?: string; run?: string; trial?: number; case?: { uri?: string }; worker?: string; status?: string; passed?: boolean; trajectory?: { ref?: string | { $link?: string } } }>(NSID.evalResult, from).catch((e: unknown) => {
        if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
        // A space this sign-in can't read, or a PDS that failed: say which, and list the rest (it was a bare 500).
        const why = e instanceof XrpcError && e.status === 403 ? 'the sign-in doesn\'t allow reading it: the owner signs in to Languid again' : e instanceof Error ? e.message : String(e)
        unread.push({ space: r.space, repo: r.did, reason: why.slice(0, 300) })
        log(`eval results for ${h.entry.name}: ${r.space} (${r.did}) not read: ${why}`)
        return []
      })
      for (const rec of list) {
        const v = rec.value
        const at = String(v.createdAt ?? '')
        if (at < since || at > until) continue
        if (out.length >= 300) break
        const runUri = String(v.run ?? '')
        if (runUri && !runs.has(runUri)) runs.set(runUri, (await evals.findRun({ owner, agent: h.session }, h.entry, runUri).catch((e: unknown) => void log(`listResults: run ${runUri}: ${e instanceof Error ? e.message : e}`)))?.value ?? null)
        const run = runs.get(runUri)
        // What it tried to send, from its trajectory: every tool call that sends.
        const sends: Record<string, unknown>[] = []
        const cid = typeof v.trajectory?.ref === 'string' ? v.trajectory.ref : v.trajectory?.ref?.$link
        if (cid) {
          const traj = (await r.actor.call('com.atproto.space.getBlob', { params: { space: r.space, repo: r.did, cid } }).catch((e: unknown) => void log(`listResults: trajectory ${cid}: ${e instanceof Error ? e.message : e}`))) as import('./atif.ts').AtifTrajectory | undefined
          for (const st of traj?.steps ?? []) {
            for (const c of st.tool_calls ?? []) {
              if (sendsOf(c.function_name, c.arguments) === 0) continue
              const code = typeof c.arguments?.code === 'string' ? c.arguments.code : ''
              const target = replyTargetOfCall(c.function_name, c.arguments)
              sends.push({
                tool: c.function_name,
                at: st.timestamp,
                ...(code ? { collection: /app\.bsky\.feed\.post/.test(code) ? 'app.bsky.feed.post' : undefined, text: postTextIn(code) } : { text: typeof c.arguments?.text === 'string' ? c.arguments.text : undefined }),
                ...(target ? { reply: target } : {}),
              })
            }
          }
        }
        out.push({
          uri: rec.uri,
          createdAt: at,
          run: runUri,
          trial: v.trial,
          case: v.case?.uri,
          model: (run as { target?: { model?: string } } | null)?.target?.model,
          ranOn: v.worker ? 'worker' : 'host',
          status: v.status,
          passed: v.passed,
          sends,
        })
      }
    }
    out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    return { results: out, ...(unread.length ? { unread } : {}) }
  }
  queries['ai.languid.eval.getRunResults'] = async (input, caller) => {
    const { h, owner, evals, readers } = await ownerEvals(input?.agent, caller)
    const run = typeof input?.run === 'string' ? await evals.findRun(readers, h.entry, input.run) : undefined
    if (!run) throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
    const repos = [new SpaceRepo(run.by === 'owner' ? owner : h.session, h.entry.space, run.by === 'owner' ? h.entry.owner : h.entry.agent.did), new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner)]
    const results: Record<string, unknown>[] = []
    for (const repo of repos) {
      // A run's results are written after it, so their TIDs sort at or after its rkey.
      const list = await repo.listFrom<Record<string, unknown>>(NSID.evalResult, run.uri.split('/').pop()!).catch((e) => {
        if (e?.error === 'SpaceNotFound') return []
        throw e
      })
      for (const r of list) {
        if (r.value.run !== run.uri) continue
        const { transcript: _t, trajectory, ...v } = r.value
        results.push({ uri: r.uri, ...v, hasTrajectory: !!trajectory })
      }
    }
    return { run: run.value, results }
  }

  // The sleep-time pass (src/sleep.ts) over one agent's last `hours` of conversations, within `maxUsd`
  // of model spend: findings, rubric items, and the practice, test and regression cases it adds, all
  // tagged sleep:<pass> and recorded in an ai.languid.eval.sleep record in the owner's repo.
  // An owner's sleep pass, asked for now: kept in a file until it ends, so a restart makes it again with the same key
  // (its record is put under that key: made again, it replaces, never doubles). Nightly passes catch up by themselves.
  const SLEEPS_FILE = path.join(home(), 'pending-sleeps.json')
  type PendingSleep = { name: string; owner: string; hours: number; maxUsd: number; pass: string; restarts?: number }
  const pendingSleeps = (): PendingSleep[] => {
    try {
      const v = JSON.parse(fs.readFileSync(SLEEPS_FILE, 'utf8'))
      return Array.isArray(v) ? v : []
    } catch {
      return []
    }
  }
  const keepSleeps = (list: PendingSleep[]) => void writeFileAtomicQuiet(SLEEPS_FILE, JSON.stringify(list))
  const askedSleep = (p: PendingSleep) => {
    keepSleeps([...pendingSleeps().filter((x) => x.pass !== p.pass), p])
    return sleepAgent(p.name, p.owner, { hours: p.hours, maxUsd: p.maxUsd, pass: p.pass }).finally(() => keepSleeps(pendingSleeps().filter((x) => x.pass !== p.pass)))
  }
  setTimeout(() => {
    for (const p of pendingSleeps()) {
      if ((p.restarts ?? 0) >= 10) {
        log(`sleep pass ${p.pass} for ${p.name} stopped by 10 restarts in a row; dropped`)
        keepSleeps(pendingSleeps().filter((x) => x.pass !== p.pass))
        continue
      }
      log(`sleep pass ${p.pass} for ${p.name}: making it again after a restart`)
      void askedSleep({ ...p, restarts: (p.restarts ?? 0) + 1 }).catch((e) => {
        sleepFailures.set(p.pass, e instanceof Error ? e.message : String(e))
        log(`sleep pass ${p.pass} for ${p.name} failed: ${e instanceof Error ? e.message : e}`)
      })
    }
  }, 30_000).unref()
  async function sleepAgent(name: string, ownerDid: string, opts: { hours: number; maxUsd: number; pass?: string }): Promise<Awaited<ReturnType<typeof sleepAgentNow>>> {
    // The sleep-time pass replays steps and runs cases: an eval run (src/eval-guard.ts).
    return withEvalRun({ kind: 'sleep', agent: name }, () => sleepAgentNow(name, ownerDid, opts))
  }
  async function sleepAgentNow(name: string, ownerDid: string, opts: { hours: number; maxUsd: number; pass?: string }) {
    const h = await store(name, ownerDid)
    const owner = await ownerActor(ownerDid)
    const evals = await import('./evals.ts')
    const sleep = await import('./sleep.ts')
    const examiner = await import('./examiner.ts')
    const readers = { owner, agent: h.session }
    const since = new Date(Date.now() - opts.hours * 3600_000).toISOString()
    const pass = opts.pass ?? tid()
    const inkling = h.models.getModel(UPSTREAM_INKLING.provider as never, UPSTREAM_INKLING.id)
    if (!inkling) throw new Error("this service can't call Inkling")
    const call = async (model: Parameters<typeof h.models.streamSimple>[0], system: string, user: string) => {
      const res = await h.models.streamSimple(model, { systemPrompt: system, messages: [{ role: 'user', content: user, timestamp: Date.now() }] } as never, { maxTokens: 16_000 } as never).result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`model call failed: ${res.errorMessage ?? res.stopReason}`)
      const cost = (res.usage as { cost?: { total?: number } } | undefined)?.cost?.total ?? 0
      return { text: res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join(''), cost }
    }
    // One budget for the whole pass: the examiner, the judge and step replays share it.
    const meter: import('./sleep.ts').Meter = { spent: 0 }
    const ask = sleep.budgeted((system, user) => call(inkling, system, user), opts.maxUsd, meter)
    // The agent's judge, else the installation's, else Auto's classifier when the owner can use it; none skips judging.
    const judgeSpec = evals.judgeFor(peekState(), h.config) ?? (decisionUsable(peekState(), h.entry.owner) ? AUTO_MODEL : undefined)
    const decider = isDecisionModel(judgeSpec) ? (decisionUsable(peekState(), h.entry.owner) ? decisionJudge(h.entry.owner, h.entry.name) : undefined) : undefined
    const judgeModel = judgeSpec && !isDecisionModel(judgeSpec) ? h.models.getModel(evals.splitModel(judgeSpec).provider as never, evals.splitModel(judgeSpec).model) : undefined
    const judgeAsk = judgeModel ? sleep.budgeted((system, user) => call(judgeModel, system, user), opts.maxUsd, meter) : undefined
    // The judge sees the whole step: the agent's instructions (clipped), earlier turns, its tool calls and results, then the reply.
    const instructions = (h.config.systemPrompt ?? '').slice(0, 1500)
    const stepOf = (prompt: string, reply: string, context?: string) => [instructions ? `The agent's instructions (start):\n${instructions}` : '', context ?? '', `[owner]: ${prompt}`, `[agent's reply]: ${reply}`].filter(Boolean).join('\n\n')
    const decide: import('./examiner.ts').Judge | undefined = decider && (async (rubric, prompt, reply, context) => {
      const v = await judgeByDecision(decider, rubric, stepOf(prompt, reply, context))
      return v.verdict === 'unscored' ? undefined : v.verdict === 'pass'
    })
    const judge: import('./examiner.ts').Judge | undefined = decide ?? (judgeAsk && (async (rubric, prompt, reply, context) => {
      try {
        const v = examiner.jsonIn(await judgeAsk('You grade one step of an AI agent against a rubric: its final reply, and what it did to get there. Answer with JSON only: {"score": <0 to 1>, "reason": "<one sentence>"}.', `Rubric:\n${rubric}\n\nStep:\n${stepOf(prompt, reply, context)}`)) as { score?: unknown }
        return typeof v.score === 'number' ? v.score >= 0.5 : undefined
      } catch (e) {
        if (e instanceof sleep.OverBudget) throw e
        return undefined
      }
    }))
    // The window's threads, read in full.
    const threads = [...new Set(h.messages.filter((m) => m.value.createdAt >= since).map((m) => m.value.thread))]
    for (const t of threads) await h.hydrate(t).catch(() => undefined)
    const inWindow = new Set(threads)
    const text = (parts: { type: string; text?: string }[] | undefined) => (parts ?? []).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n').trim()
    const messages = h.messages
      .filter((m) => inWindow.has(m.value.thread) && m.value.createdAt >= since)
      .map((m) => ({ rkey: m.rkey, uri: m.uri, thread: m.value.thread, role: m.value.role, author: m.value.author, text: text(m.value.parts), model: m.value.provider && m.value.model ? `${m.value.provider}/${m.value.model}` : undefined, stopReason: m.value.stopReason, wakeup: !!m.value.wakeup }))
    // A denied call marks the turn whose reply follows it.
    const turns = sleep.turnsOf(messages as never, [h.entry.owner, ...h.members()])
    const deniedMessages = h.recordsOf<{ approved?: boolean; call?: { uri?: string } }>(NSID.toolApproval)
      .filter((a) => a.value.approved === false)
      .map((a) => h.calls.find((c) => c.uri === a.value.call?.uri)?.value)
      .filter((c): c is NonNullable<typeof c> => !!c && inWindow.has(c.thread))
    const denied = new Set(deniedMessages.map((c) => turns.filter((t) => t.thread === c.thread && t.reply.rkey >= c.message).sort((a, b) => (a.reply.rkey < b.reply.rkey ? -1 : 1))[0]?.reply.rkey).filter((r): r is string => !!r))
    // The owner's 👍/👎 since then: findings already, in the owner's words.
    const all = await evals.agentCases(readers, h.entry, { holdout: true })
    const feedback = all
      .filter((c) => (c.author === 'owner' || c.author === 'holdout') && (c.value as { origin?: { verdict?: string } }).origin && ((c.value as { createdAt?: string }).createdAt ?? '') >= since)
      .flatMap((c) => {
        try {
          const src = examiner.sourceOf(c.rkey, c.value as never)
          const origin = (c.value as unknown as { origin: { verdict: string; message?: { uri?: string } } }).origin
          const signal = origin.verdict === 'good' ? 'thumbs_up' : 'thumbs_down'
          const rkey = origin.message?.uri?.split('/').pop() ?? c.rkey
          return [{ id: `${signal}:${rkey}`, signal, kind: signal === 'thumbs_up' ? 'positive' : 'negative', note: src.note, turn: { thread: '', prompt: { rkey: '', text: src.prompt }, reply: { rkey, uri: origin.message?.uri, text: src.reply } } } as import('./sleep.ts').Finding]
        } catch {
          return []
        }
      })
    const existing = all.map((c) => [c.value.name, c.value.description].filter(Boolean).join(': '))
    const samples = turns.map((t) => t.prompt.text).filter((t) => t.length >= 8 && t.length <= 1500).slice(-60)
    const results = new Map(h.results.filter((r) => inWindow.has(r.value.thread)).map((r) => [r.value.callId, r.value]))
    const calls = h.calls
      .filter((c) => inWindow.has(c.value.thread))
      .map((c) => ({ thread: c.value.thread, message: c.value.message, tool: c.value.tool, args: c.value.argumentsJson, output: results.get(c.value.callId)?.output, isError: results.get(c.value.callId)?.isError }))
    // Step replay: the agent answers the owner's message again in a scratch copy (an eval trial: approvals are
    // denied, computers aren't copied, the space is deleted after), with the lesson added to its instructions.
    // At most three a pass; each is charged to the pass's budget at the agent's model's price.
    const { appendLines } = await import('./fix.ts')
    let replays = 0
    const replay: import('./sleep.ts').Replay = async (prompt, lesson) => {
      if (meter.spent >= opts.maxUsd) throw new sleep.OverBudget(`stopped at the $${opts.maxUsd.toFixed(2)} budget`)
      if (++replays > 3) return undefined
      // On an in-memory copy like every trial (evals.ts memoryTrial): nothing it does reaches the agent's real repo.
      const own = `${h.config.provider}/${h.config.model}`
      const out = await evals.memoryTrial({
        state: h.state,
        entry: h.entry,
        key: `replay-${pass}-${replays}`,
        listed: await evals.forkedOf(h.session, h.entry),
        changes: { systemPrompt: appendLines(h.config.systemPrompt ?? '', [lesson]) },
        c: { name: 'Step replay', steps: [{ turns: [prompt.slice(0, 4000)] }], limits: { seconds: 180, toolCalls: 15 } } as never,
        models: h.models,
        model: own,
        ownModel: own,
        untrustedScripts: true,
        overrideModel: false,
        agent: h.session,
        slowDown: () => undefined,
      })
      const price = (h.models.getModel(h.config.provider as never, h.config.model) as { cost?: { input?: number; output?: number } } | undefined)?.cost
      meter.spent += (out.usage.inputTokens * (price?.input ?? 0.3) + out.usage.outputTokens * (price?.output ?? 1)) / 1e6
      return out.status === 'error' ? undefined : sleep.replayedStep(out.transcript)
    }
    const done = await withSource('eval', () => sleep.sleepPass({ pass, owner: h.entry.owner, members: h.members(), messages: messages as never, calls, denied, feedback, existing, samples, ask, judge, replay, sftModels: (m) => !!m && (m === INKLING || canonicalModelId(m) === INKLING) }))
    const agentRepo = new SpaceRepo(h.session, h.entry.space)
    for (const c of [...done.practice, ...done.regressions]) {
      evals.checkCase(c.value, `case ${c.rkey}`)
      await agentRepo.put(NSID.evalCase, c.rkey, c.value)
    }
    if (done.tests.length) {
      const holdout = new SpaceRepo(owner, await evals.openHoldout(owner, h.entry), h.entry.owner)
      for (const c of done.tests) {
        evals.checkCase(c.value, `case ${c.rkey}`)
        await holdout.put(NSID.evalCase, c.rkey, c.value)
      }
    }
    invalidateWatch(h.entry.name, NSID.evalCase)
    const spent = meter.spent
    const record = {
      $type: sleep.SLEEP_NSID,
      since,
      model: INKLING,
      costUsdMicros: Math.round(spent * 1e6),
      turns: done.turns,
      signals: Object.fromEntries(['correction', 'reask', 'stopped', 'denied', 'thumbs_down', 'praise', 'acted_on', 'thumbs_up'].map((k) => [k, { candidates: done.candidates.filter((c) => c.signal === k).length, confirmed: done.findings.filter((f) => f.signal === k).length }])),
      findings: done.findings.slice(0, 200).map((f) => ({ signal: f.signal, kind: f.kind, note: f.note, ...(f.turn.reply.uri ? { message: f.turn.reply.uri } : {}) })),
      items: done.validated.map((v) => ({ id: v.item.criterion.id, description: v.item.criterion.description, kind: v.item.criterion.kind, kept: v.kept, why: v.why, findings: v.item.findings, ...(v.kept && v.via ? { via: v.via } : {}) })),
      added: { practice: done.practice.map((c) => c.rkey), tests: done.tests.map((c) => c.rkey), regressions: done.regressions.map((c) => c.rkey) },
      ...(done.stopped ? { stopped: done.stopped } : {}),
      createdAt: new Date().toISOString(),
    }
    await new SpaceRepo(owner, h.entry.space).put(sleep.SLEEP_NSID, pass, record)
    log(`sleep pass ${pass} for ${name}: ${done.findings.length} findings, ${done.validated.filter((v) => v.kept).length}/${done.validated.length} items kept, ${done.practice.length + done.tests.length + done.regressions.length} cases, $${spent.toFixed(3)}`)
    // Checks it kept go on to the cheapest fix: an instruction edit, tested before it's proposed.
    const sources = done.validated.filter((v) => v.kept).map((v) => `sleep-${pass}-${v.item.criterion.id}`.slice(0, 200))
    if (sources.length && done.tests.length) void fixAgent(name, ownerDid, { sources, maxUsd: opts.maxUsd * 4 }).catch((e) => log(`fix after sleep pass ${pass} for ${name} failed: ${e instanceof Error ? e.message : e}`))
    return { pass, ...record }
  }

  // ---- Instructions: every change keeps the text before it, so one click undoes it ----

  const INSTRUCTIONS_NSID = 'ai.languid.agent.instructions'
  /** Change an agent's instructions, keeping the previous text in an ai.languid.agent.instructions record (the owner's repo). */
  async function setInstructions(h: Harness, ownerDid: string, text: string, o: { via: string; fix?: string }) {
    const before = h.config.systemPrompt ?? ''
    if (!text.trim()) throw invalid("the instructions can't be empty")
    if (text.length > SETTINGS_LIMITS.systemPrompt) throw invalid(`the instructions are over ${SETTINGS_LIMITS.systemPrompt.toLocaleString('en-US')} characters`)
    if (text === before) return { version: undefined, instructions: before }
    const version = tid()
    await new SpaceRepo(await ownerActor(ownerDid), h.entry.space).put(INSTRUCTIONS_NSID, version, { $type: INSTRUCTIONS_NSID, text, previous: before, by: ownerDid, via: o.via, ...(o.fix ? { fix: o.fix } : {}), createdAt: new Date().toISOString() })
    await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: text }))
    return { version, instructions: text }
  }
  /** Undo the latest change that's still in place: back to the text before it. */
  async function undoInstructions(h: Harness, ownerDid: string) {
    const owner = await ownerActor(ownerDid)
    const repo = new SpaceRepo(owner, h.entry.space)
    const list = (await repo.list<{ text: string; previous: string; fix?: string; undoneAt?: string }>(INSTRUCTIONS_NSID).catch(() => [])).sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
    const last = list.find((r) => !r.value.undoneAt)
    if (!last) throw new XrpcHttpError(409, 'NothingToUndo', 'no change to the instructions to undo')
    if (last.value.text !== (h.config.systemPrompt ?? '')) throw new XrpcHttpError(409, 'Changed', 'the instructions changed since; edit them instead')
    await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: last.value.previous }))
    await repo.put(INSTRUCTIONS_NSID, last.rkey, { $type: INSTRUCTIONS_NSID, ...last.value, undoneAt: new Date().toISOString() })
    if (last.value.fix) await markFix(owner, h, last.value.fix, { status: 'reverted' })
    return { instructions: last.value.previous, undone: last.rkey }
  }

  // Read or change an agent's instructions: set, append lines, or undo the last change. Owner only.
  procedures['ai.languid.agent.instructions'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    if (input?.undo === true) return undoInstructions(h, caller.did)
    if (typeof input?.set === 'string') return setInstructions(h, caller.did, input.set.replace(/\r\n/g, '\n'), { via: 'api' })
    if (typeof input?.append === 'string' && input.append.trim()) {
      const { appendLines } = await import('./fix.ts')
      return setInstructions(h, caller.did, appendLines(h.config.systemPrompt ?? '', input.append.split('\n').map((l: string) => l.trim()).filter(Boolean)), { via: 'api' })
    }
    return { instructions: h.config.systemPrompt ?? '' }
  }

  // ---- Fixes (src/fix.ts): an instruction edit for some checks, tested against the current instructions ----

  const FIX_NSID = 'ai.languid.eval.fix'
  async function markFix(owner: Actor, h: Harness, key: string, patch: Record<string, unknown>) {
    const repo = new SpaceRepo(owner, h.entry.space)
    const rec = await repo.get<Record<string, unknown>>(FIX_NSID, key)
    if (rec) await repo.put(FIX_NSID, key, { ...rec.value, ...patch })
  }
  /** Fixes that failed since the service started, by key, for getFix. */
  const fixFailures = new Map<string, string>()

  /**
   * Draft an instruction edit for the checks of `sources`, run the agent as it is and with the edit on
   * those sources' held-out test cases and the regression suite, and propose it in the Inbox if it wins.
   * `revert`: the applied fix for these sources is tested for taking out instead (after it regressed).
   */
  async function fixAgent(name: string, ownerDid: string, opts: { sources: string[]; maxUsd: number; key?: string; revert?: boolean }) {
    const key = opts.key ?? tid()
    const h = await store(name, ownerDid)
    const owner = await ownerActor(ownerDid)
    const evals = await import('./evals.ts')
    const fix = await import('./fix.ts')
    const sleep = await import('./sleep.ts')
    const home = new SpaceRepo(owner, h.entry.space)
    const agentRepo = new SpaceRepo(h.session, h.entry.space)
    const fixes = await home.list<import('./fix.ts').Fix>(FIX_NSID).catch(() => [])
    const applied = opts.revert ? fixes.filter((f) => f.value.status === 'applied' && f.value.kind === 'append' && f.value.sources.some((s) => opts.sources.includes(s))).at(-1) : undefined
    if (opts.revert && !applied) throw invalid('no applied fix for those cases to take out')
    const standing = opts.revert ? undefined : fix.standing(fixes, opts.sources)
    if (standing) return { fix: standing.rkey, status: standing.value.status, why: 'already proposed or applied' }
    const before = h.config.systemPrompt ?? ''
    // The checks: those the sources' practice cases hold. The held-out tests: the sources' test split.
    const agentCases = await agentRepo.list<import('./evals.ts').EvalCase & { tags?: string[] }>(NSID.evalCase)
    const checks = new Map<string, { id: string; description: string }>()
    for (const c of agentCases) if (opts.sources.some((src) => c.rkey.startsWith(`practice-${src}-`))) for (const k of c.value.steps[0]?.checks ?? []) checks.set(k.id, { id: k.id, description: k.description ?? k.id })
    // Up to 20 held-out tests, shared evenly between the sources.
    const allHeld = await evals.agentCases({ owner, agent: h.session }, h.entry, { holdout: true, authors: ['holdout'] })
    const each = Math.ceil(20 / opts.sources.length)
    const held = opts.sources.flatMap((src) => allHeld.filter((c) => c.rkey.startsWith(`test-${src}-`)).slice(0, each))
    if (!held.length) throw invalid(`no held-out test cases for ${opts.sources.join(', ')}: examine them with split test first`)
    if (!checks.size && !opts.revert) throw invalid(`no checks for ${opts.sources.join(', ')}: examine them first`)
    // The regression suite: the repo's `basics` eval cases (copied into the agent's repo once) and the regression cases the sleep
    // pass wrote. The other families (fixture tools, channels, long threads) are for comparing models, not for every fix.
    const suiteDir = path.join(import.meta.dirname, '..', 'evals', 'cases')
    if (fs.existsSync(suiteDir)) {
      const have = new Set(agentCases.map((c) => c.rkey))
      for (const f of evals.readCaseFiles([suiteDir]).filter((x) => ((x.value as { tags?: string[] }).tags ?? []).includes('basics'))) if (!have.has(`suite-${f.rkey}`)) await agentRepo.put(NSID.evalCase, `suite-${f.rkey}`, { ...f.value, tags: [...new Set([...((f.value as { tags?: string[] }).tags ?? []), 'regression', 'suite'])] })
    }
    const regression = (await evals.agentCases({ owner, agent: h.session }, h.entry, { authors: ['agent'] })).filter((c) => ((c.value as { tags?: string[] }).tags ?? []).includes('regression')).slice(0, 24)
    // The edit: drafted by Inkling (within the budget), or for a revert, the applied fix's lines taken out.
    const inkling = h.models.getModel(UPSTREAM_INKLING.provider as never, UPSTREAM_INKLING.id)
    if (!inkling) throw new Error("this service can't call Inkling")
    const ask = sleep.budgeted(async (system, user) => {
      const res = await h.models.streamSimple(inkling, { systemPrompt: system, messages: [{ role: 'user', content: user, timestamp: Date.now() }] } as never, { maxTokens: 16_000 } as never).result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`model call failed: ${res.errorMessage ?? res.stopReason}`)
      return { text: res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join(''), cost: (res.usage as { cost?: { total?: number } } | undefined)?.cost?.total ?? 0 }
    }, opts.maxUsd)
    const lines = opts.revert ? applied!.value.lines : await fix.draftLines(ask, before, [...checks.values()])
    const after = opts.revert ? fix.removeLines(before, lines) : fix.appendLines(before, lines)
    const record: import('./fix.ts').Fix & { $type: string; [k: string]: unknown } = { $type: FIX_NSID, sources: opts.sources, checks: [...checks.values()], kind: opts.revert ? 'revert' : 'append', lines, before, after, status: 'testing', createdAt: new Date().toISOString() }
    await home.put(FIX_NSID, key, { ...record })
    if (!lines.length || after === before) {
      await home.put(FIX_NSID, key, { ...record, status: 'rejected', why: 'no lines to add' })
      return { fix: key, status: 'rejected', why: 'no lines to add' }
    }
    // Both arms, one trial per case, side by side. A trial costs about a cent; the budget caps how many run.
    const perArm = held.length + regression.length
    const estimate = 2 * perArm * 0.012
    if (estimate > opts.maxUsd) throw invalid(`testing it would cost about $${estimate.toFixed(2)}, over the $${opts.maxUsd.toFixed(2)} budget`)
    const cases = [...held, ...regression]
    const run = (changes?: import('./evals.ts').ForkChanges) => withSource('eval', () => evals.evalAgent(readState(), h.entry, cases, { authority: owner, agent: h.session, writer: owner }, { models: h.models, trials: 1, ...(changes ? { changes } : {}) }))
    const [base, cand] = await Promise.all([run(), run({ systemPrompt: after })])
    invalidateWatch(h.entry.name, NSID.evalRun)
    const heldUris = new Set(held.map((c) => c.uri))
    const tally = (r: { results: { value: { case: { uri: string }; passed: boolean; status: string } }[] }) => fix.tally(r.results.map((x) => x.value), heldUris)
    const beforeArm = tally(base)
    const afterArm = tally(cand)
    const v = fix.verdict(beforeArm, afterArm)
    const price = (inkling as { cost?: { input?: number; output?: number } }).cost
    const usage = [...base.results, ...cand.results].reduce((n, r) => n + ((r.value as { usage?: { inputTokens?: number } }).usage?.inputTokens ?? 0) * (price?.input ?? 0.3) + ((r.value as { usage?: { outputTokens?: number } }).usage?.outputTokens ?? 0) * (price?.output ?? 1), 0) / 1e6
    const scored = { ...record, baselineRun: base.uri, candidateRun: cand.uri, scores: { before: beforeArm, after: afterArm, marginPermille: Math.round(v.margin * 1000) }, why: v.why, costUsdMicros: Math.round((usage + ask.spent()) * 1e6) }
    if (!v.propose) {
      await home.put(FIX_NSID, key, { ...scored, status: 'rejected' })
      log(`fix ${key} for ${name}: not proposed (${v.why})`)
      return { fix: key, status: 'rejected', why: v.why }
    }
    // The proposal: the Inbox's Proposed change card, its evidence the candidate run, answered by the owner.
    const runRec = await evals.findRun({ owner, agent: h.session }, h.entry, cand.uri)
    const evidence = evals.evalRunEvidence(runRec!, `${h.config.provider}/${h.config.model}`, h.configRecord()?.cid)
    const fixRec = await home.get(FIX_NSID, key)
    const shown = opts.revert ? undefined : fix.example(base.results.map((r) => r.value as never), cand.results.map((r) => r.value as never), heldUris)
    const summary = opts.revert ? `Take out ${lines.length} line${lines.length === 1 ? '' : 's'}` : `Add ${lines.length} line${lines.length === 1 ? '' : 's'}`
    const request = await h.writeApprovalRequest({
      thread: '',
      call: { uri: fixRec!.uri, cid: fixRec!.cid },
      tool: 'ai.languid.eval.proposeChange',
      arguments: JSON.stringify({ kind: 'eval-change', run: evidence.runKey, summary, evidence, fix: { key, kind: record.kind, lines, scores: scored.scores, checks: record.checks, sources: opts.sources, ...(shown ? { example: shown } : {}) } }),
      intention: summary,
      fix: { uri: fixRec!.uri, cid: fixRec!.cid },
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      createdAt: new Date().toISOString(),
    })
    await home.put(FIX_NSID, key, { ...scored, status: 'proposed', request: request.uri })
    log(`fix ${key} for ${name}: proposed (${v.why})`)
    return { fix: key, status: 'proposed', why: v.why }
  }

  /** The owner's answer to a fix's proposal: apply it (keeping the old instructions for Undo), or mark it declined. */
  async function answerFix(h: Harness, req: NonNullable<ReturnType<Harness['approvalRequest']>>, approved: boolean, by: string, via: string): Promise<{ rule?: undefined; instructions?: boolean }> {
    const owner = await ownerActor(by)
    const key = req.value.fix!.uri.slice(req.value.fix!.uri.lastIndexOf('/') + 1)
    const rec = await new SpaceRepo(owner, h.entry.space).get<import('./fix.ts').Fix>(FIX_NSID, key)
    if (!rec) throw notWaiting('that fix is gone')
    await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, by, via, createdAt: now() })
    if (!approved) {
      await markFix(owner, h, key, { status: 'declined' })
      return {}
    }
    // The fix applies to the instructions as they are now: its lines go in (or out) of today's text.
    const { appendLines, removeLines } = await import('./fix.ts')
    const current = h.config.systemPrompt ?? ''
    const next = rec.value.kind === 'revert' ? removeLines(current, rec.value.lines) : appendLines(current, rec.value.lines)
    const { version } = await setInstructions(h, by, next, { via, fix: rec.uri })
    await markFix(owner, h, key, { status: 'applied', ...(version ? { version } : {}) })
    if (rec.value.kind === 'revert') for (const f of await new SpaceRepo(owner, h.entry.space).list<import('./fix.ts').Fix>(FIX_NSID)) if (f.value.status === 'applied' && f.value.kind === 'append' && f.value.sources.some((s) => rec.value.sources.includes(s))) await markFix(owner, h, f.rkey, { status: 'reverted' })
    log(`${by} applied fix ${key} to ${h.entry.name}'s instructions`)
    return { instructions: true }
  }

  // Try the cheapest fix for some cases' checks now (in the background), or take out an applied one. Owner only.
  procedures['ai.languid.eval.fix'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    const sources = Array.isArray(input?.cases) ? (input.cases as unknown[]).filter((k): k is string => typeof k === 'string' && !!k).slice(0, 10) : []
    if (!sources.length) throw invalid('cases names the cases whose checks to fix')
    const maxUsd = input?.maxUsd === undefined ? 2 : Number(input.maxUsd)
    if (!(maxUsd > 0 && maxUsd <= 10)) throw invalid('maxUsd must be above 0 and at most 10')
    const key = tid()
    void fixAgent(h.entry.name, caller.did, { sources, maxUsd, key, revert: input?.revert === true }).catch(async (e) => {
      const why = e instanceof Error ? e.message : String(e)
      fixFailures.set(key, why)
      log(`fix ${key} for ${h.entry.name} failed: ${why}`)
      await markFix(await ownerActor(caller.did), h, key, { status: 'failed', why: why.slice(0, 500) }).catch(() => undefined)
    })
    return { fix: key, running: true }
  }

  // A fix's record (running until it's scored), or every fix, newest first. Owner only.
  queries['ai.languid.eval.getFix'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    const home = new SpaceRepo(await ownerActor(caller.did), h.entry.space)
    if (typeof input?.fix === 'string' && input.fix) {
      const failed = fixFailures.get(input.fix)
      if (failed) return { fix: input.fix, error: failed }
      const rec = await home.get<Record<string, unknown>>(FIX_NSID, input.fix)
      if (!rec) return { fix: input.fix, running: true }
      const { before: _b, after: _a, ...rest } = rec.value
      return { fix: input.fix, ...rest, ...(rec.value.status === 'testing' ? { running: true } : {}) }
    }
    const list = await home.list<Record<string, unknown>>(FIX_NSID).catch(() => [])
    return { fixes: list.sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).map((r) => ({ fix: r.rkey, sources: r.value.sources, status: r.value.status, lines: r.value.lines, why: r.value.why, scores: r.value.scores })) }
  }

  /** Undo a sleep pass: delete every case it added (tagged sleep:<pass>), here and in the holdout, and mark its record. */
  async function undoSleep(name: string, ownerDid: string, pass: string) {
    const h = await store(name, ownerDid)
    const owner = await ownerActor(ownerDid)
    const evals = await import('./evals.ts')
    const sleep = await import('./sleep.ts')
    const home = new SpaceRepo(owner, h.entry.space)
    // A pass cut short (a restart) may have written cases but no record: its cases go all the same.
    const rec = await home.get<Record<string, unknown>>(sleep.SLEEP_NSID, pass)
    let removed = 0
    for (const repo of [new SpaceRepo(h.session, h.entry.space), new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner)]) {
      const list = await repo.list<{ tags?: string[] }>(NSID.evalCase).catch(() => [])
      for (const c of list) if ((c.value.tags ?? []).includes(`sleep:${pass}`)) (await repo.delete(NSID.evalCase, c.rkey), removed++)
    }
    if (!rec && !removed) throw new XrpcHttpError(404, 'PassNotFound', `no sleep pass ${pass}`)
    if (rec) await home.put(sleep.SLEEP_NSID, pass, { ...rec.value, undoneAt: new Date().toISOString() })
    invalidateWatch(h.entry.name, NSID.evalCase)
    return { pass, removed }
  }

  // Run the sleep-time pass now, undo one, or turn the nightly pass on or off. Owner only.
  procedures['ai.languid.eval.sleep'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    if (typeof input?.undo === 'string' && input.undo) return undoSleep(h.entry.name, caller.did, input.undo)
    if (typeof input?.nightly === 'boolean') {
      const { sleep: _s, ...rest } = h.config.evals ?? {}
      await withLock(h.entry.name, () => h.updateConfig({ evals: input.nightly ? { ...rest, sleep: true } : Object.keys(rest).length ? rest : undefined }))
      return { nightly: input.nightly }
    }
    const hours = input?.hours === undefined ? 24 : Number(input.hours)
    const maxUsd = input?.maxUsd === undefined ? 0.5 : Number(input.maxUsd)
    if (!(hours > 0 && hours <= 24 * 14)) throw invalid('hours must be above 0 and at most 336')
    if (!(maxUsd > 0 && maxUsd <= 5)) throw invalid('maxUsd must be above 0 and at most 5')
    // A pass takes minutes: it goes on in the background, and getSleep reads its record when it's done.
    const pass = tid()
    void askedSleep({ name: h.entry.name, owner: caller.did, hours, maxUsd, pass }).catch((e) => {
      sleepFailures.set(pass, e instanceof Error ? e.message : String(e))
      log(`sleep pass ${pass} for ${h.entry.name} failed: ${e instanceof Error ? e.message : e}`)
    })
    return { pass, running: true }
  }

  /** Passes that failed since the service started, by key, for getSleep. */
  const sleepFailures = new Map<string, string>()
  /** Passes started from the Evals page and still going, by agent. */
  const sleepRunning = new Map<string, string>()
  /** Why the latest pass started from the Evals page failed, by agent, until another starts. */
  const sleepFailedFor = new Map<string, string>()

  // A sleep-time pass's record (or every pass, newest first, without `pass`). Owner only.
  queries['ai.languid.eval.getSleep'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    const owner = await ownerActor(caller.did)
    const sleep = await import('./sleep.ts')
    const home = new SpaceRepo(owner, h.entry.space)
    if (typeof input?.pass === 'string' && input.pass) {
      const failed = sleepFailures.get(input.pass)
      if (failed) return { pass: input.pass, error: failed }
      const rec = await home.get<Record<string, unknown>>(sleep.SLEEP_NSID, input.pass)
      return rec ? { pass: input.pass, ...rec.value } : { pass: input.pass, running: true }
    }
    const list = await home.list<Record<string, unknown>>(sleep.SLEEP_NSID).catch(() => [])
    return { passes: list.sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).map((r) => ({ pass: r.rkey, ...r.value })) }
  }

  // Nightly, around 02:00 Pacific (10:00 UTC): the sleep-time pass for every agent whose owner turned it on, once a day.
  const sleptOn = new Map<string, string>()
  let sleeping = false
  async function sleepNightly() {
    const day = new Date().toISOString().slice(0, 10)
    // In the 10:00 UTC hour (checking every agent's config loads it: not all day). A restart within the hour still makes
    // the day's pass; one already made today is found by its record, below.
    if (sleeping || new Date().getUTCHours() !== 10) return
    sleeping = true
    try {
      const sleep = await import('./sleep.ts')
      for (const [name, entry] of Object.entries(reads.view().agents)) {
        if (sleptOn.get(name) === day || !entry.owner) continue
        sleptOn.set(name, day)
        try {
          const h = await store(name, entry.owner)
          if (!h.config.evals?.sleep) continue
          // After a restart, a pass already made today isn't made again.
          const latest = (await new SpaceRepo(await ownerActor(entry.owner), h.entry.space).list<{ createdAt?: string }>(sleep.SLEEP_NSID).catch(() => [])).map((r) => r.value.createdAt ?? '').sort().at(-1)
          if (latest?.startsWith(day)) continue
          await sleepAgent(name, entry.owner, { hours: 24, maxUsd: 0.5 })
        } catch (e) {
          log(`sleep pass for ${name} failed: ${e instanceof Error ? e.message : e}`)
        }
      }
    } finally {
      sleeping = false
    }
  }

  // One eval result's ATIF trajectory (its blob), for training data. Owner only.
  queries['ai.languid.eval.getResultTrajectory'] = async (input, caller) => {
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const uri = typeof input?.result === 'string' ? input.result : ''
    const p = parseSpaceUri(uri)
    const sameSpace = (s: string) => {
      const q = parseSpaceUri(s)
      return !!q && !!p && q.spaceDid === p.spaceDid && q.spaceType === p.spaceType && q.skey === p.skey
    }
    const space = [h.entry.space, evals.holdoutSpace(h.entry)].find(sameSpace)
    if (!p || !space || p.collection !== NSID.evalResult || !p.rkey || !p.authorDid) throw invalid('result must be an eval result URI in this agent’s space or its holdout')
    const actor = p.authorDid === h.entry.agent.did ? h.session : owner
    const rec = await new SpaceRepo(actor, space, p.authorDid).get<{ trajectory?: { ref?: { $link?: string } | string } }>(NSID.evalResult, p.rkey)
    const ref = rec?.value.trajectory?.ref
    const cid = typeof ref === 'string' ? ref : ref?.$link
    if (!cid) throw new XrpcHttpError(404, 'TrajectoryNotFound', 'that result has no trajectory')
    return { trajectory: await actor.call('com.atproto.space.getBlob', { params: { space, repo: p.authorDid, cid } }) }
  }

  // Inference for outside clients, billed at the provider's list price plus 5%. asap runs on Together
  // through the service's own models and answers in the call; balanced and flex run on Sail Research
  // in the background (sail.ts) and return an id to poll with ai.languid.model.getCompletion.
  const sail = opts.sail ?? new Sail()
  const sailFailed = (e: any): never => {
    if (e instanceof XrpcHttpError) throw e
    if (e instanceof SailError && e.status === 501) throw new XrpcHttpError(501, 'NotConfigured', e.message)
    if (e instanceof SailError && (e.status === 429 || e.status === 503)) throw new XrpcHttpError(503, 'ProviderBusy', 'the model is busy; try again shortly, or use a slower speed')
    if (e instanceof SailError && e.status >= 400 && e.status < 500) throw invalid(e.message)
    log(`inference failed: ${e?.message ?? e}`)
    throw new XrpcHttpError(502, 'InferenceFailed', 'the model call failed; try again')
  }
  /** Bill a finished Sail call once, and answer with what the client sees. */
  const sailFinished = (id: string, job: SailCompletion, r: Awaited<ReturnType<Sail['get']>>) => {
    const done = r.status === 'completed' || r.status === 'incomplete' || r.status === 'failed' || r.status === 'cancelled'
    let costUsd: number | undefined
    if (done) {
      const state = readState()
      const stored = state.completions?.[id]
      if (stored && !stored.billed) {
        if (r.usage) costUsd = chargeInference(state, job.owner, job.agent, job.model, job.speed, r.usage)
        stored.billed = true
        stored.settled = 'billed'
        delete stored.reservedUsd
        pruneCompletions(state)
        saveState(state)
      }
    }
    return {
      id,
      status: r.status,
      model: `sail/${job.model}`,
      speed: job.speed,
      ...(done ? { text: r.text } : {}),
      ...(done && r.usage ? { usage: r.usage } : {}),
      ...(costUsd !== undefined ? { chargedUsd: costUsd, chargedUsdMicros: Math.round(costUsd * 1_000_000) } : {}),
      ...(r.status === 'failed' || r.status === 'incomplete' ? { error: r.error ?? r.status } : {}),
    }
  }
  let sailTimer: ReturnType<typeof setInterval> | undefined
  let creditEmailTimer: ReturnType<typeof setInterval> | undefined
  let sailReconciling: Promise<void> | undefined
  /** Poll Sail for unsettled deferred completions so billing never depends on clients calling getCompletion. */
  const reconcileCompletions = () => {
    if (sailReconciling) return sailReconciling
    sailReconciling = (async () => {
      const pending = Object.entries(reads.view().completions ?? {}).filter(([, c]) => !c.billed)
      if (!pending.length) return
      let expiredChanged = false
      for (const [id, job] of pending) {
        try {
          const r = await sail.get(job.sail)
          sailFinished(id, job, r)
        } catch (e: any) {
          if (e instanceof SailError && e.status === 404) {
            const state = readState()
            const stored = state.completions?.[id]
            if (stored && !stored.billed) {
              const reserved = stored.reservedUsd ?? 0
              stored.billed = true
              stored.settled = 'expired'
              delete stored.reservedUsd
              pruneCompletions(state)
              saveState(state)
              expiredChanged = true
              const msg = `deferred completion ${id} (sail/${job.model}, reserved $${reserved.toFixed(4)}) expired at Sail before billing`
              log(msg)
              ops.event({ level: 'warn', kind: 'other', subject: job.owner, method: 'ai.languid.model.complete', message: msg })
            }
          } else {
            log(`sail reconcile ${id} failed: ${e?.message ?? e}`)
          }
        }
      }
      if (!expiredChanged) {
        const state = readState()
        const before = Object.keys(state.completions ?? {}).length
        pruneCompletions(state)
        if (Object.keys(state.completions ?? {}).length !== before) saveState(state)
      }
    })().finally(() => {
      sailReconciling = undefined
    })
    return sailReconciling
  }
  // Start a ChatGPT or Grok sign-in: the answer carries the device code once the provider sends it.
  // Poll ai.languid.connection.list until it says connected, expired or error.
  // Groups (src/routes/groups.ts): ai.languid.group.{listGroups, getGroup, join, leave, decline, update}.
  {
    const g = groupMethods({ groups, ownAgent, agentDid: (agent) => reads.agent(agent)!.agent.did, store: (agent) => store(agent, null) })
    Object.assign(queries, g.queries)
    Object.assign(procedures, g.procedures)
  }

  procedures['ai.languid.connection.start'] = async (input, caller) => {
    const id = connectionId(input?.provider)
    if (id !== 'chatgpt' && id !== 'grok') throw invalid(`${id} connects with an API key; use ai.languid.connection.setKey`)
    connectionLimit(caller.did)
    const provider = id === 'chatgpt' ? CODEX : XAI
    await chatgpt.start(caller.did, provider)
    // The code comes from the provider within a second or two; answer as soon as it's here.
    for (let i = 0; i < 40; i++) {
      const c = await chatgpt.status(caller.did, provider)
      if (c.status !== 'pending' || c.code) break
      await new Promise((r) => setTimeout(r, 250))
    }
    return { connection: (await connectionList(caller.did)).find((c) => c.id === id) }
  }
  // Save a Claude, OpenRouter, Gemini or Vertex AI API key, after the provider accepts it.
  procedures['ai.languid.connection.setKey'] = async (input, caller) => {
    const id = connectionId(input?.provider)
    if (id === 'chatgpt' || id === 'grok') throw invalid(`${id} signs in with a device code; use ai.languid.connection.start`)
    if (typeof input?.key !== 'string') throw invalid('key must be a string')
    connectionLimit(caller.did)
    try {
      await keyById[id].save(caller.did, input.key, await chatgpt.runtime(caller.did))
    } catch (e) {
      if (e instanceof KeyError) throw invalid(e.message)
      throw e
    }
    return { connection: (await connectionList(caller.did)).find((c) => c.id === id) }
  }
  // Disconnect a plan or remove a key, or cancel a sign-in in progress.
  procedures['ai.languid.connection.remove'] = async (input, caller) => {
    const id = connectionId(input?.provider)
    if (id === 'chatgpt' || id === 'grok') await chatgpt.disconnect(caller.did, id === 'chatgpt' ? CODEX : XAI)
    else await keyById[id].remove(caller.did, await chatgpt.runtime(caller.did))
    return { connection: (await connectionList(caller.did)).find((c) => c.id === id) }
  }
  // Add one of the owner's own Anthropic-compatible model servers, or change one (`server`: its id or
  // name). Languid sends the server a test message first. When changing, no key keeps the saved one.
  procedures['ai.languid.connection.saveServer'] = async (input, caller) => {
    const text = (k: string) => {
      const v = input?.[k]
      if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number') throw invalid(`${k} must be text`)
      return v === undefined || v === null ? undefined : String(v)
    }
    const ref = text('server')
    const existing = ref === undefined ? undefined : customEndpoints.find(caller.did, ref)
    if (ref !== undefined && !existing) throw invalid(`no server named ${ref}`)
    const models = Array.isArray(input?.models) ? input.models.filter((m: unknown) => typeof m === 'string').join(',') : text('models')
    connectionLimit(caller.did)
    const flag = (k: string, was: boolean | undefined) => (input?.[k] === undefined ? !!was : input[k] === true)
    try {
      const saved = await customEndpoints.save(caller.did, {
        name: text('name') ?? existing?.name,
        baseUrl: text('baseUrl') ?? existing?.baseUrl,
        key: text('key'),
        auth: text('auth') ?? existing?.auth,
        models: models ?? existing?.models.map((m) => m.id).join(','),
        contextWindow: text('contextWindow') ?? existing?.contextWindow,
        maxTokens: text('maxTokens') ?? existing?.maxTokens,
        reasoning: flag('reasoning', existing?.reasoning),
        images: flag('images', existing?.images),
      }, await chatgpt.runtime(caller.did), existing?.id)
      log(`${caller.handle ?? caller.did} ${existing ? 'changed' : 'added'} their own model server ${saved.provider} (${saved.models.length} models)`)
      return { server: serverView(saved) }
    } catch (e) {
      if (e instanceof EndpointError) throw invalid(e.message)
      throw e
    }
  }
  procedures['ai.languid.connection.removeServer'] = async (input, caller) => {
    if (typeof input?.server !== 'string') throw invalid('server is the server\'s id or name')
    const found = customEndpoints.find(caller.did, input.server)
    if (!found) throw invalid(`no server named ${input.server}`)
    await customEndpoints.remove(caller.did, found.id, await chatgpt.runtime(caller.did))
    return { removed: serverView(found) }
  }
  procedures['ai.languid.model.complete'] = async (input, caller) => {
    const agent = ownAgent(input?.agent, caller)
    const { system, messages, maxTokens } = input ?? {}
    const speed = input?.speed ?? 'asap'
    if (!SPEEDS.includes(speed)) throw invalid('speed is asap, balanced or flex')
    if (system !== undefined && typeof system !== 'string') throw invalid('system is text')
    if (!Array.isArray(messages) || !messages.length || messages.length > 1000) throw invalid('messages is a list of 1 to 1000 {role, content}')
    for (const m of messages) if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') throw invalid('each message is {role: "user" or "assistant", content: text}')
    if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 1_000_000)) throw invalid('maxTokens is a whole number of tokens')
    if (speed !== 'asap') {
      const model = typeof input?.model === 'string' ? input.model.trim().replace(/^sail\//, '') : undefined
      const sailModels = Object.keys(SAIL_MODELS).filter((m) => SAIL_MODELS[m][speed as SailSpeed])
      if (!model || !SAIL_MODELS[model]?.[speed as SailSpeed]) throw invalid(`at ${speed}, model is one of ${sailModels.join(', ')}`)
      if (!canInfer() && !opts.sail) throw new XrpcHttpError(501, 'NotConfigured', `${speed} isn't set up on this service`)
      const current = reads.view()
      if (pendingCompletions(current, caller.did).length >= MAX_PENDING_COMPLETIONS) {
        throw new XrpcHttpError(429, 'RateLimitExceeded', 'too many deferred model calls waiting; wait for one to finish')
      }
      const effectiveMaxTokens = maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS
      const reservedUsd = estimateReservationUsd(model, speed as SailSpeed, { system, messages, maxTokens: effectiveMaxTokens })
      const refusal = inferenceRefusal(current, caller.did, reservedUsd)
      if (refusal) throw new XrpcHttpError(402, 'BudgetExhausted', refusal)
      const job = { owner: caller.did, agent, model, speed: speed as SailSpeed }
      const r = await sail.create({ ...job, system, maxTokens: effectiveMaxTokens, messages: messages.map((m: any) => ({ role: m.role, content: m.content })) }).catch(sailFailed)
      const id = newCompletionId()
      const state = readState()
      pruneCompletions(state)
      ;(state.completions ??= {})[id] = { ...job, sail: r.id, at: new Date().toISOString(), reservedUsd }
      saveState(state)
      log(`ai.languid.model.complete ${agent} sail/${model} ${speed} queued`)
      return sailFinished(id, state.completions[id], r)
    }
    if (typeof input?.model !== 'string' || !input.model.trim()) throw invalid('model is a Together model id, e.g. deepseek-ai/DeepSeek-V4.1-Flash')
    const asked = input.model.trim()
    const id = asked.replace(/^together\//, '')
    const models = await getModels()
    // Languid's own id for Inkling (languid/inkling-2-small) too; it's called on Together's entry.
    const model = canonicalModelId(asked) === INKLING ? models.getModel(UPSTREAM_INKLING.provider, UPSTREAM_INKLING.id) : models.getModel('together', id)
    if (!model) throw invalid(`${id} isn't a Together model this service knows`)
    /** The model as Languid names it: `languid/inkling-2-small` for Inkling by either id. */
    const name = `${model.provider}/${model.id}`
    if (!(model.cost?.input > 0 || model.cost?.output > 0)) throw invalid(`${id} has no Together price, so it can't be billed`)
    const auth = await models.getAuth('together').catch(() => undefined)
    if (!auth) throw new XrpcHttpError(501, 'NotConfigured', 'inference is not set up on this service')
    const left = budgetLeft(reads.view(), caller.did) ?? Infinity
    if (left <= 0) throw new XrpcHttpError(402, 'BudgetExhausted', 'your credit is used up; add more on Billing')
    // No more output than the credit left can pay for, so one call can't run far past it.
    const perToken = managedPrice((model.cost?.output ?? 0) / 1_000_000)
    let outTokens: number | undefined = maxTokens
    if (Number.isFinite(left) && perToken > 0) {
      const affordable = Math.max(1, Math.floor(left / perToken))
      if (affordable < (outTokens ?? model.maxTokens ?? Infinity)) outTokens = affordable
    }
    // Holds one of the owner's model streams while it runs, like a chat turn.
    const end = limiter ? limiter.startStream(caller.did) : () => {}
    if (!end) throw new XrpcHttpError(429, 'RateLimitExceeded', 'too many model calls at once; try again shortly')
    let r: AssistantMessage
    try {
      const now = Date.now()
      const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
      const ctx = {
        ...(system ? { systemPrompt: system } : {}),
        messages: messages.map((m: any) =>
          m.role === 'user'
            ? { role: 'user' as const, content: m.content, timestamp: now }
            : ({ role: 'assistant', content: [{ type: 'text', text: m.content }], api: model.api, provider: model.provider, model: model.id, usage: zero, stopReason: 'stop', timestamp: now } as AssistantMessage),
        ),
      }
      r = await models.streamSimple(model, ctx as any, { ...(outTokens ? { maxTokens: outTokens } : {}), signal: AbortSignal.timeout(15 * 60_000) }).result()
    } finally {
      end()
    }
    // What the provider billed is charged even when the call failed or was cut off: it still generated those tokens.
    const u = r.usage
    const cost = u?.cost?.total ?? 0
    const state = readState()
    const o = state.owners?.[caller.did]
    const charged = o ? managedPrice(cost) : 0
    if (o) {
      o.spentUsd = (o.spentUsd ?? 0) + charged
      o.providerCostUsd = (o.providerCostUsd ?? 0) + cost
    }
    if (cost > 0 || r.stopReason !== 'error') recordUsage(state, caller.did, { at: new Date().toISOString(), agent, model: name, input: u?.input ?? 0, output: u?.output ?? 0, cached: u?.cacheRead ?? 0, cost, charged, source: 'api' })
    saveState(state)
    if (r.stopReason === 'error' || r.stopReason === 'aborted') {
      log(`ai.languid.model.complete ${agent} ${name} failed: ${r.errorMessage ?? r.stopReason}`)
      throw new XrpcHttpError(502, 'InferenceFailed', 'the model call failed; try again')
    }
    log(`ai.languid.model.complete ${agent} ${name} ${r.stopReason}`)
    return {
      text: r.content.filter((c) => c.type === 'text').map((c: any) => c.text).join(''),
      model: name,
      speed: 'asap',
      stopReason: r.stopReason,
      usage: { inputTokens: u?.input ?? 0, cachedTokens: u?.cacheRead ?? 0, outputTokens: u?.output ?? 0 },
      chargedUsd: charged,
      chargedUsdMicros: Math.round(charged * 1_000_000),
    }
  }

  queries['ai.languid.model.getCompletion'] = async ({ id }: GetCompletionParams, caller) => {
    const completions = reads.view().completions ?? {}
    const job = typeof id === 'string' && Object.hasOwn(completions, id) ? completions[id] : undefined
    if (!job || typeof id !== 'string' || job.owner !== caller.did) throw new XrpcHttpError(404, 'CompletionNotFound', 'no such call of yours, or it has expired')
    const r = await sail.get(job.sail).catch((e) => {
      if (e instanceof SailError && e.status === 404) throw new XrpcHttpError(404, 'CompletionNotFound', 'its answer has expired at the provider (answers last 10 minutes after the first read)')
      return sailFailed(e)
    })
    return sailFinished(id, job, r)
  }

  // The computer methods' old names, still answered for runners and CLIs installed before the
  // rename (Nov 15). Drop them once those have updated.
  for (const [now, old] of Object.entries(LEGACY_METHODS)) {
    if (queries[`ai.languid.computer.${now}`]) queries[old] = queries[`ai.languid.computer.${now}`]
    if (procedures[`ai.languid.computer.${now}`]) procedures[old] = procedures[`ai.languid.computer.${now}`]
  }


  /** Give one of the owner's computers to some of their agents, without re-registering its runner. */
  async function attachComputer(owner: string, name: string, agents: string[]) {
    const state = reads.view()
    const key = runnerKey(state, owner, name)
    const runner = key ? state.runners[key] : undefined
    if (!runner) throw new XrpcHttpError(404, 'ComputerNotFound', `no computer named "${name}"`)
    const mine = agentsOf(state, owner)
    const names = [...new Set<string>(agents)]
    // Validate the whole request before granting any access. Don't reveal other owners' agents.
    for (const agent of names) if (!mine.includes(agent)) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${agent}"`)
    let node: ComputerNode | undefined
    for (const agent of mine) {
      const s = await store(agent, owner)
      // The store's copy covers an old machine.node record it couldn't move yet.
      node = (await s.repo.get<ComputerNode>(NSID.computer, name))?.value ?? s.computers.get(name)?.value
      if (node) break
    }
    if (node) {
      const { $type: _t, ...value } = node as ComputerNode & { $type?: string }
      node = value
    }
    // A runner can have been registered before any agents existed.
    node ??= { name, hostname: name, os: 'unknown', capabilities: ['posix-shell'], createdAt: runner.registeredAt, lastSeenAt: runner.registeredAt }
    let attachedTo = 0
    for (const agent of names) {
      const s = await store(agent, owner)
      await withLock(s.entry.name, async () => {
        const had = await s.repo.get(NSID.computer, name)
        if (!had || !s.controlTrusted({ ...had, collection: NSID.computer, rkey: name } as any)) {
          await s.putComputer(name, { ...node! })
          attachedTo++
        }
        await s.refreshComputers()
      })
    }
    return { name, agents: names, attachedTo }
  }

  /** Take a computer away from some of the owner's agents. Its permissions there go with it. */
  async function detachComputer(owner: string, name: string, agents: string[]) {
    const mine = reads.agentNamesOf(owner)
    const names = [...new Set<string>(agents)]
    for (const agent of names) if (!mine.includes(agent)) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${agent}"`)
    let detachedFrom = 0
    for (const agent of names) {
      const s = await store(agent, owner)
      await withLock(s.entry.name, async () => {
        if (await s.removeComputer(name)) detachedFrom++
        // So another computer given this name later starts with no rules, asking.
        await s.forgetRules(name)
        await s.refreshComputers()
      })
    }
    return { name, agents: names, detachedFrom }
  }

  /** Forget one of the owner's computers: its record in every agent, its runner token, and its queued calls. */
  async function removeComputer(owner: string, name: string) {
    const state = reads.view()
    // Only the owner's own computer by that name: another owner's is left alone.
    const key = runnerKey(state, owner, name)
    const { detachedFrom: removedFrom } = await detachComputer(owner, name, agentsOf(state, owner))
    if (key) {
      const fresh = readState()
      delete fresh.runners[key]
      saveState(fresh)
      hub.forget(key)
    }
    return { removedFrom, hadRunner: !!key }
  }

  /**
   * A code a new computer passes to ai.languid.computer.register. No agents: all of the owner's.
   * Single-use unless `uses` is given (a number, or undefined in `reusable` for unlimited); see src/enroll.ts.
   */
  function inviteComputer(owner: string, agents: string[], minutes: number, more: { reusable?: boolean; uses?: number; labels?: Labels } = {}) {
    const mine = reads.agentNamesOf(owner)
    for (const a of agents) if (!mine.includes(a)) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${a}"`)
    if (!(Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_TTL_MINUTES)) throw invalid(`ttlMinutes is 1-${MAX_TTL_MINUTES} (30 days)`)
    const code = newJoinCode(more.reusable ? 18 : 12)
    const now = new Date()
    const expiresAt = new Date(now.getTime() + minutes * 60_000).toISOString()
    const labels = more.labels && Object.keys(more.labels).length ? more.labels : undefined
    const entry: InviteEntry = {
      expiresAt,
      agents,
      owner,
      createdAt: now.toISOString(),
      ...(more.reusable ? { reusable: true, used: 0, ...(more.uses !== undefined ? { usesLeft: more.uses } : {}) } : {}),
      ...(labels ? { labels } : {}),
    }
    const hash = hashToken(code)
    editInvites((invites) => {
      invites[hash] = entry
    })
    return {
      code,
      id: inviteId(hash),
      expiresAt,
      agents: agents.length ? agents : mine,
      ...(more.reusable ? { reusable: true, ...(more.uses !== undefined ? { uses: more.uses } : {}) } : {}),
      ...(labels ? { labels } : {}),
    }
  }

  /**
   * The invites still usable now: expired and used-up ones are dropped whenever invites are written,
   * and any still kept by the code itself (from before Nov 23) are kept by its hash from then on.
   */
  const openInvites = (state: State) =>
    Object.fromEntries(Object.entries(state.invites ?? {}).filter(([, v]) => inviteOpen(v)).map(([k, v]) => [/^[0-9a-f]{64}$/.test(k) ? k : hashToken(k), v]))
  /** Change the join codes on disk: the one read-modify-write for making and revoking them. Drops spent ones. */
  const editInvites = (change: (invites: Record<string, InviteEntry>) => void) => {
    const state = readState()
    state.invites = openInvites(state)
    change(state.invites)
    saveState(state)
  }

  /** An owner's open reusable join codes, newest first, for `languid computer tokens` and /computers. */
  function joinTokens(owner: string): JoinToken[] {
    return Object.entries(reads.view().invites ?? {})
      .filter(([, v]) => v.owner === owner && v.reusable && !v.sandbox && inviteOpen(v as InviteEntry))
      .map(([hash, v]) => ({
        id: inviteId(hash),
        expiresAt: v.expiresAt,
        ...(v.createdAt ? { createdAt: v.createdAt } : {}),
        used: v.used ?? 0,
        ...(v.usesLeft !== undefined ? { usesLeft: v.usesLeft } : {}),
        agents: [...v.agents],
        labels: { ...v.labels },
      }))
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
  }

  /** Revoke one of the owner's join codes by its id. It stops working at once. */
  function revokeJoinToken(owner: string, id: string) {
    if (typeof id !== 'string' || !/^[0-9a-f]{6,64}$/.test(id)) throw invalid('id is the hex id from languid computer tokens')
    const invites = reads.view().invites ?? {}
    const hits = Object.keys(invites).filter((h) => h.startsWith(id) && invites[h].owner === owner && !invites[h].sandbox)
    if (!hits.length) throw new XrpcHttpError(404, 'TokenNotFound', `no join code with id ${id}`)
    if (hits.length > 1) throw invalid(`more than one join code starts with ${id}; give more of the id`)
    editInvites((all) => {
      delete all[hits[0]]
    })
    return { id: inviteId(hits[0]) }
  }

  /**
   * Register a computer that ran `languid computer join`. The one-time invite code proves the owner sent
   * it. Returns a runner token: the computer keeps it, this service keeps only its hash.
   */
  async function registerComputer(input: any) {
    const { code, name: wanted, hostname, os: osName, capabilities } = input ?? {}
    const state = readState()
    // Invites are kept by the code's hash; ones made before that are kept by the code itself.
    const inviteKey = typeof code !== 'string' || !state.invites ? undefined : [hashToken(code), ...(/^[0-9a-f]{64}$/.test(code) ? [] : [code])].find((k) => Object.hasOwn(state.invites!, k))
    const invite = inviteKey ? state.invites![inviteKey] : undefined
    if (!invite || !inviteOpen(invite)) {
      throw new XrpcHttpError(403, 'InvalidInvite', 'invite code is unknown, used, or expired')
    }
    const host = typeof hostname === 'string' ? hostname : ''
    const asked = typeof wanted === 'string' && wanted ? wanted : host.toLowerCase().split('.')[0].replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '').slice(0, 40)
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(asked)) throw invalid('computer name: lowercase letters, digits, dashes (max 40)')
    // The cloud sandbox's name is the service's to give (ensureSandbox), never a joining computer's.
    if (asked === SANDBOX_COMPUTER && !invite.sandbox) throw invalid(`${SANDBOX_COMPUTER} is reserved; pick another name`)
    const owner = invite.owner ?? installOwner(state)
    // A reusable code joins many computers, often with the same hostname: each gets a name of its own
    // (web, web-2, web-3…) and never replaces one that joined before. A single-use code rejoins.
    const name = invite.reusable ? freeName(asked, (n) => n === SANDBOX_COMPUTER || !!runnerKey(state, owner, n)) : asked
    const labels = invite.labels && Object.keys(invite.labels).length ? { ...invite.labels } : undefined
    // Names are unique per owner. Another owner's computer by this name keeps its key, and this one
    // gets the name and a suffix from the owner's DID.
    const key = runnerKey(state, owner, name) ?? (Object.hasOwn(state.runners, name) ? `${name}~${hashToken(owner).slice(0, 12)}` : name)
    const token = crypto.randomBytes(32).toString('base64url')

    if (spendInvite(invite)) delete state.invites![inviteKey!]
    // Re-joining under an existing name replaces its token; the old runner is cut off. The joining
    // computer may not be the one the owner's rules were for, so its rules start over (asking).
    const rejoined = !!state.runners[key]?.tokenHash
    hub.forget(key)
    state.runners[key] = { name, tokenHash: hashToken(token), registeredAt: new Date().toISOString(), owner, ...(labels ? { labels } : {}) }
    saveState(state)

    const mine = agentsOf(state, owner)
    const agents = invite.agents.length ? invite.agents.filter((a) => mine.includes(a)) : mine
    const t = new Date().toISOString()
    if (rejoined) {
      for (const agent of mine) {
        const s = await store(agent, null)
        await withLock(s.entry.name, () => s.forgetRules(name))
      }
    }
    for (const agent of agents) {
      const s = await store(agent, null)
      await withLock(s.entry.name, async () => {
        const prior = s.computers.get(name)
        await s.putComputer(name, {
          name,
          hostname: oneLine(host, 253) || name,
          os: (typeof osName === 'string' && oneLine(osName, 200)) || 'unknown',
          capabilities: Array.isArray(capabilities)
            ? capabilities.filter((c): c is string => typeof c === 'string' && /^[a-z0-9][a-z0-9:._-]{0,63}$/i.test(c)).slice(0, 32)
            : ['posix-shell'],
          ...(labels ? { labels } : {}),
          createdAt: prior?.value.createdAt ?? t,
          lastSeenAt: t,
        })
        await s.refreshComputers()
      })
    }
    return { name, token, agents }
  }

  const RUNNER_METHODS = new Set(['poll', 'result', 'jobDone', 'report'].map((m) => `/xrpc/ai.languid.runner.${m}`))
  /** Body caps per runner method. A result may carry screenshots, so it keeps the large cap; the rest are small. */
  const RUNNER_BODY: Record<string, number> = {
    'ai.languid.runner.poll': 4 * 1024 * 1024,
    'ai.languid.runner.jobDone': 256 * 1024,
    'ai.languid.runner.report': 64 * 1024,
  }

  /** Runner endpoints (poll, result, jobDone, report) authenticate with the runner's own token, not the owner's. */
  async function runnerRequest(nsid: string, req: http.IncomingMessage, res: http.ServerResponse, send: (status: number, body: unknown) => void, ip: string) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
    const key = token ? hub.authenticate(token) : undefined
    if (!key) {
      if (token) limit('authFailures', ip)
      return send(401, { error: 'AuthRequired', message: 'unknown runner token' })
    }
    const retry = limit('runner', key)
    if (retry) return tooMany(res, retry)
    let input: any
    try {
      input = await readJson(req, RUNNER_BODY[nsid] ?? MAX_BODY.runner)
    } catch (e: any) {
      return send(e.status ?? 400, { error: e.error ?? 'InvalidRequest', message: e.message })
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return send(400, { error: 'InvalidRequest', message: 'expected a JSON object' })
    if (nsid === 'ai.languid.runner.poll') {
      const closed = new AbortController()
      res.on('close', () => closed.abort())
      const wasOnline = hub.online(key)
      const running = Array.isArray(input.running) ? input.running.slice(0, 1000).filter((id: unknown): id is string => typeof id === 'string' && id.length <= 200) : []
      const pending = hub.poll(key, String(input.session ?? ''), running, closed.signal, input.skills, input.desktop, input.mcp)
      if (!wasOnline) log(`computer ${hub.label(key)} connected`)
      return send(200, await pending)
    }
    if (nsid === 'ai.languid.runner.jobDone') return send(...(await jobDone(key, input)))
    if (nsid === 'ai.languid.runner.report') {
      // A computer's runner, tray or setup hit an error: into the ops log (errors and metadata only).
      const state = reads.view()
      const ev = computerEvent(input, runnerOwner(state, key), state.runners[key]?.name)
      if (!ev) return send(400, { error: 'InvalidRequest', message: 'a report needs source and message' })
      ops.event(ev)
      return send(200, {})
    }
    const ok = hub.result(key, String(input.id ?? ''), input)
    return ok ? send(200, {}) : send(404, { error: 'JobNotFound', message: 'no such job (it may have timed out)' })
  }

  const JOB_PATHS = new Set(JOB_METHODS.map((m) => `/xrpc/ai.languid.job.${m}`))
  /** Job workers (remote-jobs.ts, job-worker.ts): claim a trial or a replay, call back under its lease, post the result. */
  async function jobWorkerRequest(method: string, req: http.IncomingMessage, send: (status: number, body: unknown) => void, ip: string) {
    if (!remoteJobsQueue || !workerAuthorized(req.headers.authorization, stepSecret)) {
      if (req.headers.authorization) limit('authFailures', ip)
      return send(401, { error: 'AuthRequired', message: 'unknown worker secret' })
    }
    let input: Record<string, unknown> | undefined
    try {
      input = await readJson(req, method === 'claim' ? 4 * 1024 : 16 * 1024 * 1024)
    } catch (e) {
      const err = e as { status?: number; error?: string; message?: string }
      return send(err.status ?? 400, { error: err.error ?? 'InvalidRequest', message: err.message })
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return send(400, { error: 'InvalidRequest', message: 'expected a JSON object' })
    const closed = new AbortController()
    const onClose = () => closed.abort()
    req.socket.once('close', onClose)
    try {
      const [status, body] = await jobRequest(remoteJobsQueue, method, input, closed.signal)
      return send(status, body)
    } finally {
      req.socket.off('close', onClose)
    }
  }

  const STEP_METHODS = new Set(['claim', 'events', 'complete'].map((m) => `/xrpc/ai.languid.step.${m}`))
  /** Remote step workers (remote-steps.ts, step-worker.ts): claim a step, post its reply. Shared-secret auth. */
  async function stepWorkerRequest(nsid: string, req: http.IncomingMessage, send: (status: number, body: unknown) => void, ip: string) {
    if (!remoteSteps || !workerAuthorized(req.headers.authorization, stepSecret)) {
      if (req.headers.authorization) limit('authFailures', ip)
      return send(401, { error: 'AuthRequired', message: 'unknown worker secret' })
    }
    let input: Record<string, unknown> | undefined
    try {
      input = await readJson(req, nsid === 'ai.languid.step.claim' ? 4 * 1024 : 8 * 1024 * 1024)
    } catch (e) {
      const err = e as { status?: number; error?: string; message?: string }
      return send(err.status ?? 400, { error: err.error ?? 'InvalidRequest', message: err.message })
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return send(400, { error: 'InvalidRequest', message: 'expected a JSON object' })
    if (nsid === 'ai.languid.step.claim') {
      const worker = typeof input.worker === 'string' ? input.worker.slice(0, 100) : 'worker'
      // Workers keep their connection alive across polls: take the listener off again, or they pile up on the socket.
      const closed = new AbortController()
      const onClose = () => closed.abort()
      req.socket.once('close', onClose)
      try {
        return send(200, (await remoteSteps.claim(worker, POLL_MS, closed.signal)) ?? {})
      } finally {
        req.socket.off('close', onClose)
      }
    }
    const lease = String(input.lease ?? '')
    const ok =
      nsid === 'ai.languid.step.events'
        ? remoteSteps.events(lease, input.events)
        : typeof input.error === 'string'
          ? remoteSteps.fail(lease, input.error)
          : remoteSteps.complete(lease, input.message, input.events)
    return ok ? send(200, {}) : send(409, { error: 'LeaseGone', message: 'the lease lapsed or is unknown; the step runs elsewhere' })
  }

  /** A runner's background job ended. Only the agent whose call started it, on that computer, takes the report. */
  async function jobDone(key: string, report: any): Promise<[number, unknown]> {
    const notFound: [number, unknown] = [404, { error: 'JobNotFound', message: 'no such background job' }]
    const agent = report?.origin?.agent
    if (typeof report?.id !== 'string' || typeof agent !== 'string') return notFound
    const state = reads.view()
    const computer = state.runners[key]?.name
    if (!computer || !Object.hasOwn(state.agents, agent) || (state.agents[agent].owner ?? installOwner(state)) !== runnerOwner(state, key)) return notFound
    const s = await store(agent, null)
    const ok = await s.finishJob(computer, report)
    if (ok) log(`job ${report.id} on ${computer} ${report.status}`)
    return ok ? [200, {}] : notFound
  }

  /** A Pi tool execution that can ask about individual methods. Disconnecting never grants permission. */
  async function streamTool(req: http.IncomingMessage, res: http.ServerResponse, caller: Caller) {
    if (caller.via !== 'session' && caller.via !== 'token') throw new XrpcHttpError(403, 'OwnerSessionRequired', 'sign in with languid login')
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    const { agent, callId, ref: recorded } = await readJson(req, 16 * 1024) ?? {}
    if (typeof callId !== 'string') throw invalid('callId is required')
    const h = await store(agent, caller.did)
    const call = h.getCall(callId)
    if (!call || call.uri !== recorded?.uri || call.cid !== recorded?.cid || !asksForMethods(call.value.tool)) {
      throw invalid('record a method tool call before starting its interactive execution')
    }
    await h.hydrateTail(call.value.thread)
    const current = () => !threadState.shuttingDown && h.getCall(callId) === call && h.liveMessages(call.value.thread).at(-1)?.rkey === call.value.message
      && !h.results.some((r) => r.value.call === call.rkey) && !runs.busy(h.entry.name, call.value.thread)
    if (!current()) throw new XrpcHttpError(409, 'ToolNotCurrent', 'this recorded tool call is no longer current')
    const blocked = h.callProblem(callId, call.value.tool)
    if (blocked) throw invalid(blocked)
    if (externalToolCalls.has(call.uri)) throw new XrpcHttpError(409, 'ToolBusy', 'this recorded call is already executing')
    if (abort.signal.aborted) return
    externalToolCalls.claim(call.uri)
    const push = (event: ToolStreamEvent) => {
      if (!res.destroyed) res.write(JSON.stringify(event) + '\n')
    }
    const approve: ScriptApproval = async (n, tool, argumentsJson, signal) => {
      if (n > 32) return 'too many approval requests in one tool execution'
      if (Buffer.byteLength(argumentsJson) > 100_000) return 'the arguments are too large to save for approval'
      if (signal.aborted || !current()) return 'the execution stopped'
      const expires = approvalExpiry()
      const always = alwaysRuleFor(tool, argumentsJson)
      const rec = await writeCallRequest(h, call, { tool, argumentsJson }, always, expires, n).catch((e: any) => {
        log(`${h.entry.name}: could not write tool approval request: ${e?.message ?? e}`)
        return undefined
      })
      if (!rec) return 'the approval request could not be saved'
      if (signal.aborted || !current()) return 'the execution stopped'
      if (Date.now() >= expires) return NO_ANSWER
      return new Promise<true | string>((resolve) => {
        const finish = (approved: true | string) => {
          if (!approvalWaiters.dropStream(rec.uri)) return
          clearTimeout(timer)
          signal.removeEventListener('abort', stop)
          push({ type: 'decision', request: rec.uri })
          resolve(approved)
        }
        const stop = () => finish('the execution stopped')
        const timer = expiryTimer(expires, () => finish(NO_ANSWER))
        signal.addEventListener('abort', stop, { once: true })
        approvalWaiters.addStream(rec.uri, (approved) => {
          if (signal.aborted || !current()) return stop()
          finish(Date.now() >= expires ? NO_ANSWER : approved ? true : 'the owner denied it')
        })
        push({ type: 'approval', request: rec.uri, tool, arguments: argumentsJson, ...(always ? { always } : {}), expiresAt: rec.value.expiresAt })
      })
    }
    // Keep the stream open through HTTP intermediaries while the owner decides.
    const heartbeat = setInterval(() => { if (!res.destroyed) res.write('\n') }, 15_000)
    heartbeat.unref?.()
    try {
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.flushHeaders()
      // Run the recorded arguments, not new client input. Policy and the method's own checks still
      // apply, and any write takes its own lock only after the owner answers.
      const r = await h.executeTool(call.value.tool, callId, JSON.parse(call.value.argumentsJson), abort.signal, undefined, approve)
      push({ type: 'result', result: { output: r.text, isError: r.isError, content: r.content, details: r.details, computer: r.computer } })
    } catch (e: any) {
      push({ type: 'result', result: { output: e?.message ?? String(e), isError: true } })
    } finally {
      abort.abort()
      clearInterval(heartbeat)
      externalToolCalls.release(call.uri)
      res.end()
    }
  }

  /**
   * One model call for an agent, streamed as NDJSON pi-ai events. The service compiles the context from
   * the agent's records and calls the model named in its config record, with the service's credentials:
   * clients (pi) never call a model provider themselves and need no model keys.
   * Text and thinking deltas omit `partial` (clients apply the delta to the previous partial), so a long
   * response doesn't resend the whole message for every token.
   */
  async function streamModel(req: http.IncomingMessage, res: http.ServerResponse, send: (status: number, body: unknown) => void, caller: Caller) {
    let input: any
    try {
      input = await readJson(req, MAX_BODY.owner)
    } catch (e: any) {
      return send(e.status ?? 400, { error: e.error ?? 'InvalidRequest', message: e.message })
    }
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    let s: Harness
    let model
    let messages
    let stream: ReturnType<Models['streamSimple']>
    let contextOf: Promise<StepContext | undefined> | undefined
    let heldThread: string | undefined
    const requestAt = Date.now()
    try {
      s = await store(input.agent, caller.did)
      await refreshRunners(s)
      const thread = requireThread(s, input.thread)
      await s.prepareThread(thread)
      busyThread(s, thread)
      try {
        model = s.model()
      } catch (e: any) {
        throw new XrpcHttpError(400, 'ModelUnavailable', e.message)
      }
      const auth = await s.models.getAuth(model.provider as any).catch(() => undefined)
      if (!auth) throw new XrpcHttpError(400, 'NoCredentials', `no credentials for ${model.provider} on the service host`)
      // Near the context window: summarize older messages first. A failed compaction doesn't block the call.
      try {
        const c = await withSource('compaction', () => s.compactIfNeeded(thread, abort.signal))
        if (c?.compacted) log(`compacted ${s.entry.name} thread ${thread}: ~${c.tokensBefore} -> ~${c.tokensAfter} tokens`)
      } catch (e: any) {
        log(`compaction of ${s.entry.name} thread ${thread} failed: ${e?.message ?? e}`)
      }
      // Tools added to the server after client 1.1.0; omitted when an older client does not send input.tools.
      const POST_1_1_0_TOOLS = new Set(['web_search', 'web_fetch', 'notify', 'feedback_triage', 'ops_log', 'product_analytics', ...DESKTOP_TOOLS])
      // MCP tools run only in service-run chats, where approvals reach the owner.
      await s.prepareColibri()
      const offered = s.agentTools(thread).filter((t) => !isMcpName(t.name))
      let tools = offered
      if (input.tools !== undefined) {
        if (!Array.isArray(input.tools) || input.tools.length > 200 || !input.tools.every((x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 128)) {
          throw invalid('tools must be a list of tool names')
        }
        const supported = new Set<string>(input.tools)
        tools = offered.filter((t) => supported.has(t.name))
        // Incompatible: the client knows none of the service's tools. (Knowing only computer tools while the agent has no computer isn't.)
        if (offered.length > 0 && tools.length === 0 && !input.tools.some((n: string) => specByName.has(n))) {
          throw new XrpcHttpError(400, 'IncompatibleClient', 'this client does not support any tools offered by the service; run `languid update` and restart pi')
        }
      } else {
        tools = offered.filter((t) => !POST_1_1_0_TOOLS.has(t.name))
      }
      const notices = await s.turnNotices(thread)
      await s.restorePrompt(thread).catch((e) => log(`restoring the prompt of ${thread} failed: ${e?.message ?? e}`))
      const session = { ...sessionOf(s, input), ...(notices.length ? { notices } : {}) }
      const compiled = s.compileRequest(thread, tools, session)
      messages = compiled.messages
      // The app runs this turn and reports the reply itself, so nothing records the update: kept from now on, in memory.
      compiled.prompt.commit(s.liveMessages(thread).at(-1)?.rkey)
      // What this call is sent (the prompt and the exact tools), stored while it streams and kept for the
      // reply the client records (ai.languid.message.record), as a service-run reply's is (src/harness.ts).
      const first = messages[0]?.role === 'system' ? messages[0] : undefined
      const { update, base, sections } = compiled.prompt
      const h = s
      contextOf = h.stepContext(first, session).then((c) => {
        if (update) c.update = update
        if (update || base) c.prompt = { base, sections }
        return c
      }, (e: unknown) => {
        log(`ai.languid.model.stream ${h.entry.name}: the step's context wasn't stored: ${e instanceof Error ? e.message : String(e)}`)
        return undefined
      })
      heldThread = thread
      const [m, msgs] = [model, messages]
      stream = withSource('pi', () => s.models.streamSimple(m, { messages: msgs } as any, {
        signal: abort.signal,
        reasoning: typeof input.reasoning === 'string' ? input.reasoning : undefined,
        identity: input.identity,
        ...s.cacheSession(thread, m),
        // A client's turn (pi in a terminal) steps here instead of through advance(): a step all the same (meter.ts).
        [STEP_OPTION]: true,
      } as any))
    } catch (e: any) {
      if (e instanceof BudgetError) return send(402, { error: 'BudgetExhausted', message: e.message })
      if (e instanceof FairUseError) return send(429, { error: 'FairUseLimit', message: e.message })
      if (e instanceof XrpcHttpError) return send(e.status, { error: e.error, message: e.message })
      log(`ai.languid.model.stream failed: ${e?.stack ?? e}`)
      reportError(input?.agent, 'service', e, { method: 'ai.languid.model.stream' })
      return send(500, { error: 'InternalServerError', message: e?.message ?? String(e) })
    }
    const started = Date.now()
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
    let stop = ''
    for await (const event of stream) {
      if (res.destroyed) break
      const out: any = { ...event }
      if (event.type === 'text_delta' || event.type === 'thinking_delta') delete out.partial
      if (event.type === 'done' || event.type === 'error') stop = event.type === 'done' ? event.reason : `${event.reason}: ${event.error.errorMessage ?? ''}`
      // Held before the client hears the reply is done, so its record finds the context (store.takeStepContext).
      if ((event.type === 'done' || event.type === 'error') && contextOf && heldThread) {
        const final = event.type === 'done' ? event.message : event.error
        const context = await contextOf
        if (context) {
          const requested = `${model.provider}/${model.id}`
          if (final.provider && final.model && `${final.provider}/${final.model}` !== requested) context.env = { ...context.env, requested }
          s.holdStepContext(heldThread, final.timestamp, { context, requestAt, latencyMs: Date.now() - requestAt })
        }
      }
      if (event.type === 'error' && event.reason === 'error') {
        const err = Object.assign(new Error(event.error.errorMessage ?? 'the model call failed'), { name: 'ModelError', stack: undefined })
        reportError(s.entry.name, 'model', err, { method: 'ai.languid.model.stream', provider: model.provider, model: model.id })
      }
      res.write(JSON.stringify(out) + '\n')
    }
    res.end()
    log(`ai.languid.model.stream ${s.entry.name} ${model.provider}/${model.id} ${stop} ${Date.now() - started}ms`)
  }

  // Sign-in with an atproto account. Needs an address an authorization server accepts as a client.
  const where = opts.url ? oauthOrigin(opts.url) : { reason: 'the service has no URL configured' }
  /** Agents' sites: on their own host (LANGUID_SITES_HOST), and at /_sites/ when the service is only on loopback. */
  const sitesHost = sitesHostname()
  const sitesOnPath = !opts.url || ('loopback' in where && where.loopback)
  const siteHost = new SiteHost({
    pds: () => reads.pds(),
    lookup: (who) => {
      const id = who.toLowerCase()
      for (const e of Object.values(reads.view().agents)) if (e.agent.did === who || e.agent.handle.toLowerCase() === id) return e.agent.did
      return undefined
    },
    log,
  })
  /** did:web of this service, which PDSes forward app calls to; none without a public HTTPS address. */
  const appDid = 'origin' in where && !where.loopback ? serviceDid(where.origin) : undefined
  const signingKeys = new Map<string, { key: string | undefined; at: number }>()
  const serviceAuth = appDid
    ? new ServiceAuth({
        did: appDid,
        resolveKey: async (did, fresh) => {
          const hit = signingKeys.get(did)
          if (hit && !fresh && Date.now() - hit.at < 10 * 60_000) return hit.key
          const key = await atprotoSigningKey(did, reads.pds())
          if (signingKeys.size >= 10_000) signingKeys.clear()
          signingKeys.set(did, { key, at: Date.now() })
          return key
        },
      })
    : undefined
  let logins: Logins | undefined
  if ('origin' in where) {
    const state = reads.view()
    protocol =
      opts.oauth ??
      atprotoProtocol({
        origin: where.origin,
        loopback: where.loopback,
        dir: `${home()}/oauth`,
        resolver: state.pds,
        plc: process.env.LANGUID_PLC,
        allowHttp: state.pds.startsWith('http:'),
        // Signing keys make Languid a confidential client, whose sign-ins last far longer (oauth.ts oauthKeysFromEnv).
        keys: oauthKeysFromEnv(),
        declared: declaredScopes,
      })
    if (!opts.oauth) {
      // Which kind of OAuth client this is, by key ids only (never key material).
      const kids = (protocol.jwks?.().keys ?? []).map((k) => String(k.kid))
      log(kids.length ? `oauth: confidential client, signing keys ${kids.join(', ')}` : `oauth: public client${process.env.LANGUID_OAUTH_KEYS === undefined ? '' : ` (LANGUID_OAUTH_KEYS is set, ${process.env.LANGUID_OAUTH_KEYS.length} characters, but holds no keys)`}`)
    }
    logins = new Logins({
      protocol,
      origin: where.origin,
      // A self-hosted install's LAN address serves the same pages, so their forms post from there too.
      ...(lanOrigin() ? { extraOrigins: [lanOrigin()!] } : {}),
      // Invite-only: the installation owner, invited owners, owners of existing agents, and allowedDids.
      allowed: (did) => {
        const st = reads.view()
        return did === installOwner(st) || isAdmin(did, installOwner(st)) || !!st.owners?.[did] || Object.values(st.agents).some((a) => a.owner === did) || (st.allowedDids ?? []).includes(did)
      },
      // Open sign-in (LANGUID_OPEN_SIGNIN=1): anyone whose PDS supports Spaces comes in as an owner
      // with OPEN_SIGNIN_CREDIT_USD to start (none by default): the welcome page asks them to buy credit or connect a model first.
      ...(OPEN_SIGNIN
        ? {
            admit: ({ did, handle }: { did: string; handle: string }) => {
              updateState(readState(), (s) => {
                if (s.owners?.[did]) return
                s.owners = { ...s.owners, [did]: { handle, createdAt: new Date().toISOString(), budgetUsd: OPEN_SIGNIN_CREDIT_USD, spentUsd: 0, open: true } }
              })
              log(`sign-up (open sign-in): ${handle} (${did})`)
              funnelStep('signed-up', did)
              return true
            },
          }
        : {}),
      // Owners on other PDSes grant what running their own account as an agent needs in their first sign-in.
      agentScope: (did) => runsAsAgent(did) || onOtherPds(did),
      extraScopes: extraScopesOf,
      declared: declaredScopes,
      homePds: reads.view().pds,
      selfAgent: runSelfAgent,
      linkAgent: async (who, owner, setup) => makeLinkedAgent(who, owner, setup?.prompt),
      moveAgent: moveAgentTo,
      spaceGrant: answerSpaceRequest,
      // A sign-in as an agent's account: whatever waited on what it now grants goes ahead (resumeGranted).
      knownHandle: knownHandleOf,
      // A Familiar's or a linked account's own sign-in, as an owner: turned away (Cameron, 2026-12-08). An account that runs
      // as its own agent (agent and owner one DID) is a person's own account and signs in as usual.
      agentOwner: (did) => {
        const st = reads.view()
        if (st.owners?.[did] || did === installOwner(st)) return undefined
        const a = Object.values(st.agents).find((e) => e.agent.did === did && e.owner !== did)
        return a ? { agent: displayNameOf(a), owner: knownHandleOf(a.owner) ?? a.owner } : undefined
      },
      granted: (did, scope) => void resumeGranted(did, scope).catch((e: unknown) => log(`resuming after ${did}'s sign-in failed: ${e instanceof Error ? e.message : String(e)}`)),
      // Owners, and accounts run as agents: a Space owner's sign-in that is one of these stays.
      kept: (did) => {
        const st = reads.view()
        return did === installOwner(st) || !!st.owners?.[did] || Object.values(st.agents).some((a) => a.owner === did || (a.self && a.agent.did === did))
      },
      mint: (did, handle, kind) => {
        const token = `lgs_${crypto.randomBytes(32).toString('base64url')}`
        const st = readState()
        const now = Date.now()
        const live = Object.fromEntries(Object.entries(st.sessions ?? {}).filter(([, v]) => Date.parse(v.expiresAt) > now))
        const expiresAt = new Date(now + SESSION_TTL_MS).toISOString()
        st.sessions = { ...live, [hashToken(token)]: { did, handle, createdAt: new Date(now).toISOString(), expiresAt, ...(kind === 'web' ? { kind } : {}) } }
        saveState(st)
        log(`sign-in${kind === 'web' ? ' (web)' : ''}: ${handle} (${did})`)
        return { token, expiresAt }
      },
      file: `${home()}/oauth/logins.json`,
      onEvent: (e) => {
        const did = e.did ?? ownerByHandle(e.handle)
        if (e.type === 'started') funnelStep('sign-in-started', did, { detail: e.kind })
        else if (e.type === 'signed-in') funnelStep('signed-in', did, { detail: e.kind })
        else {
          log(`sign-in failed${e.handle ? ` for ${e.handle}` : ''}: ${e.reason}`)
          funnelStep('sign-in-failed', did, { detail: e.reason })
        }
      },
      // Adding an account: the one signed in stays, behind it. A second sign-in as the same account replaces it.
      keep: (cookieHeader, did) => {
        const was = [webSession(cookieHeader), ...otherAccounts(cookieHeader)].filter((s) => !!s)
        const stale = was.filter((s) => s.did === did)
        if (stale.length) {
          const st = readState()
          for (const s of stale) delete st.sessions?.[s.key]
          saveState(st)
        }
        const kept = was.filter((s) => s.did !== did).slice(0, MAX_OTHER_ACCOUNTS)
        if (!kept.length && cookie(cookieHeader, ACCOUNTS_COOKIE) === undefined) return []
        return [logins!.accountsCookie(kept.map((s) => s.token), SESSION_TTL_MS / 1000)]
      },
    })
  } else {
    log(`sign-in with an atproto account is off: ${where.reason}`)
  }

  const signIn: { origin: string } | { reason: string } = logins && 'origin' in where ? { origin: where.origin } : { reason: 'reason' in where ? where.reason : 'it is off' }

  const isHttps = ('origin' in signIn ? signIn.origin : opts.url ?? '').startsWith('https:')
  /**
   * The welcome page's Credit step sends the owner to /billing or /settings/models with next=/ (Cameron, 2026-12-07):
   * kept in a cookie for an hour, so it survives Stripe Checkout, the ChatGPT sign-in and OpenRouter's round trip. Once
   * those pages see the owner no longer needs credit or a model, they send them on to it. Only a path on this site
   * (returnPath), never another host. Without next or the cookie, the pages behave as before.
   */
  const creditReturn = async (req: http.IncomingMessage, url: URL, did: string): Promise<{ location?: string; cookie?: string; waiting?: boolean }> => {
    const asked = returnPath(url.searchParams.get('next'))
    let held: string | undefined
    try {
      held = returnPath(decodeURIComponent(cookie(req.headers.cookie, CREDIT_RETURN_COOKIE) ?? ''))
    } catch {
      held = undefined
    }
    const next = asked ?? held
    if (!next) return {}
    const attrs = `Path=/; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
    if (!(await needsCreditOrModel(did))) return { location: next, cookie: `${CREDIT_RETURN_COOKIE}=; Max-Age=0; ${attrs}` }
    return { waiting: true, ...(asked && asked !== held ? { cookie: `${CREDIT_RETURN_COOKIE}=${encodeURIComponent(asked)}; Max-Age=3600; ${attrs}` } : {}) }
  }
  /** Sends the owner on (303) when creditReturn says to; true if it did. Otherwise adds its cookie, if any, to the page. */
  const followCreditReturn = (res: http.ServerResponse, r: { location?: string; cookie?: string }, p?: Page): boolean => {
    if (r.location) {
      res.writeHead(303, { location: r.location, ...(r.cookie ? { 'set-cookie': r.cookie } : {}), 'cache-control': 'no-store' })
      res.end()
      return true
    }
    if (r.cookie && p) p.headers = { ...p.headers, 'set-cookie': [...[p.headers['set-cookie'] ?? []].flat(), r.cookie] }
    return false
  }
  /** The cookie that keeps next for creditReturn, for a form that leaves this site straight away (OpenRouter's sign-in). */
  const holdCreditReturn = (next: string) => `${CREDIT_RETURN_COOKIE}=${encodeURIComponent(next)}; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
  type SandboxBilling = NonNullable<BillingEntry['sandbox']> & { startedAt?: string }
  // Cloud sandboxes (sandboxes.ts): offered when Modal is configured and the service has a public URL.
  // The computer is registered when its owner subscribes, and woken by the hub when a call is sent to it.
  const sandboxes: SandboxProvider | undefined =
    opts.sandboxes ?? (modalConfigured() && 'origin' in signIn ? new ModalSandboxes(signIn.origin, process.env.FLY_IMAGE_REF ?? 'dev', log) : undefined)
  /** Owners whose sandbox is starting right now, so two calls start one sandbox. */
  const sandboxStarting = new Map<string, Promise<void>>()
  const sandboxRunning = new Set<string>()
  const thisMonth = () => new Date().toISOString().slice(0, 7)
  const addSandboxSeconds = (sb: SandboxBilling, seconds: number) => {
    const month = thisMonth()
    if (sb.usedMonth !== month) {
      sb.usedMonth = month
      sb.usedSeconds = 0
    }
    sb.usedSeconds = (sb.usedSeconds ?? 0) + Math.max(0, Math.round(seconds))
  }
  const sandboxHours = (b?: BillingEntry) => {
    const sb = b?.sandbox as SandboxBilling | undefined
    if (!sb) return 0
    const base = sb.usedMonth === thisMonth() ? (sb.usedSeconds ?? 0) : 0
    const live = sb.startedAt ? Math.max(0, (Date.now() - Date.parse(sb.startedAt)) / 1000) : 0
    return (base + (Number.isFinite(live) ? live : 0)) / 3600
  }
  /** Reconcile any sandboxes left marked running from before a service restart so billing isn't lost. */
  const reconcileSandboxUsage = () => {
    if (!sandboxes) return
    const state = readState()
    let changed = false
    const nowMs = Date.now()
    for (const [did, b] of Object.entries(state.billing ?? {})) {
      const sb = b.sandbox as SandboxBilling | undefined
      if (!sb?.startedAt || sandboxRunning.has(did)) continue
      const startedMs = Date.parse(sb.startedAt)
      if (Number.isFinite(startedMs) && startedMs <= nowMs) {
        addSandboxSeconds(sb, (nowMs - startedMs) / 1000)
        meterSandbox(state, did, (nowMs - startedMs) / 1000)
      }
      delete sb.startedAt
      changed = true
    }
    if (changed) saveState(state)
  }
  const sandboxOwnerOf = (state: StateView, key: string) => {
    const r = state.runners[key]
    return r?.name === SANDBOX_COMPUTER ? (r.owner ?? installOwner(state)) : undefined
  }
  const sandboxUsable = (state: StateView, did: string) => isActive(state.billing?.[did]?.sandbox) && sandboxHours(state.billing?.[did]) < INCLUDED_HOURS
  if (sandboxes) {
    if (sandboxes instanceof ModalSandboxes) sandboxes.prewarm().catch(() => {})
    hub.waker = {
      can: (key) => {
        const state = peekState()
        const did = sandboxOwnerOf(state, key)
        return !!did && sandboxUsable(state, did)
      },
      wake: (key) => {
        const state = reads.view()
        const did = sandboxOwnerOf(state, key)
        if (!did) throw new Error('not a cloud sandbox')
        const b = state.billing?.[did]
        if (!isActive(b?.sandbox)) throw new Error('no cloud sandbox subscription; see /billing')
        if (sandboxHours(b) >= INCLUDED_HOURS) throw new Error(`this month's ${INCLUDED_HOURS} sandbox hours are used up`)
        const already = sandboxStarting.get(did)
        if (already) return already
        const starting = (async () => {
          // A fresh runner token for each start: the sandbox gets it in its environment, and nothing keeps it.
          const token = crypto.randomBytes(32).toString('base64url')
          const fresh = readState()
          if (!fresh.runners[key]) throw new Error('the computer was removed')
          fresh.runners[key].tokenHash = hashToken(token)
          saveState(fresh)
          hub.forget(key)
          const run = await sandboxes.start({ did, serviceUrl: (signIn as { origin: string }).origin, token, volume: isActive(fresh.billing?.[did]?.volume) })
          sandboxRunning.add(did)
          const startedAtIso = new Date(run.startedAt).toISOString()
          const startedState = readState()
          const startedSb = startedState.billing?.[did]?.sandbox as SandboxBilling | undefined
          if (startedSb) {
            startedSb.startedAt = startedAtIso
            saveState(startedState)
          }
          log(`cloud sandbox for ${did} started`)
          void run.done.then(() => {
            sandboxRunning.delete(did)
            const after = readState()
            const sb = after.billing?.[did]?.sandbox as SandboxBilling | undefined
            // Its uptime, whether or not it's paid for: what Modal bills Languid (meter.ts).
            meterSandbox(after, did, (Date.now() - run.startedAt) / 1000)
            if (sb) {
              addSandboxSeconds(sb, (Date.now() - run.startedAt) / 1000)
              if (sb.startedAt === startedAtIso) delete sb.startedAt
            }
            saveState(after)
            log(`cloud sandbox for ${did} stopped`)
          })
        })().finally(() => sandboxStarting.delete(did))
        sandboxStarting.set(did, starting)
        return starting
      },
    }
  }
  /** Bring an owner's sandbox in line with what they pay for: register its computer, or stop it. */
  async function afterBilling(did: string) {
    const state = readState()
    const b = state.billing?.[did]
    if (isActive(b?.sandbox)) {
      if (runnerKey(state, did, SANDBOX_COMPUTER)) return
      const code = newJoinCode(18)
      state.invites = { ...state.invites, [hashToken(code)]: { expiresAt: new Date(Date.now() + 600_000).toISOString(), agents: [], owner: did, sandbox: true } }
      saveState(state)
      await registerComputer({ code, name: SANDBOX_COMPUTER, hostname: 'Languid cloud', os: 'Linux (cloud sandbox)', capabilities: ['posix-shell', 'os:linux'] })
      log(`cloud sandbox computer registered for ${did}`)
    } else if (sandboxes && sandboxRunning.has(did)) {
      await sandboxes.stop(did)
    }
  }
  /** Volumes whose subscription ended over 14 days ago are deleted. */
  const VOLUME_KEEP_MS = 14 * 86_400_000
  const volumeSweep = sandboxes
    ? setInterval(async () => {
        const state = reads.view()
        for (const [did, b] of Object.entries(state.billing ?? {})) {
          if (!b.volume?.endedAt || b.volumeDeletedAt || isActive(b.volume) || Date.now() - Date.parse(b.volume.endedAt) < VOLUME_KEEP_MS) continue
          try {
            await sandboxes.deleteVolume(did)
            const after = readState()
            after.billing![did].volumeDeletedAt = new Date().toISOString()
            saveState(after)
            log(`deleted the sandbox volume of ${did}`)
          } catch (e: any) {
            log(`deleting the sandbox volume of ${did} failed: ${e?.message ?? e}`)
          }
        }
      }, 3600_000)
    : undefined
  volumeSweep?.unref()

  /** What each agent is doing, for the shell beside it: waiting on its owner, running, or how its last run ended in the past hour. */
  /** A thread's state as the shell draws it: a run going on there, waiting on the owner, or one that failed in the last hour. */
  function threadShell(agent: string, thread: string): { state?: 'running' | 'waiting' | 'failed' } {
    const active = runs.activeFor(agent, thread)
    if (active) return { state: runs.approvalsWaiting(active.id) > 0 ? 'waiting' : 'running' }
    const { state } = agentState([], runs.list().findLast((r) => r.agent === agent && r.thread === thread))
    return state === 'failed' ? { state } : {}
  }

  function agentStates(names: string[]): Record<string, { state: AgentState; thread?: string }> {
    const out: Record<string, { state: AgentState; thread?: string }> = {}
    for (const name of names) {
      let last: Run | undefined
      for (const r of runs.list()) if (r.agent === name && (!last || r.startedAt > last.startedAt)) last = r
      out[name] = agentState(runs.active(name).map((c) => ({ thread: c.thread, approvals: runs.approvalsWaiting(c.id) })), last)
    }
    return out
  }

  function writePage(req: http.IncomingMessage, res: http.ServerResponse, p: Page) {
    let body = p.body
    let headers = p.headers
    // A page that runs scripts, for an owner who shares usage: report its errors (src/client-errors.ts).
    const csp = String(headers['content-security-policy'] ?? '')
    if (logins && csp.includes("script-src 'self'") && csp.includes("connect-src 'self'")) {
      const who = webSession(req.headers.cookie)
      const route = who && sharesUsage(who.did) ? routeTemplate('GET', new URL(req.url ?? '/', 'http://x').pathname, 'text/html') : undefined
      if (route) body = body.replace('<meta charset="utf-8">', () => `<meta charset="utf-8"><script src="/errors.js" data-route="${esc(route)}"></script>`)
    }
    // An app page's rail shows the signed-in owner's agents; filled here so each page needn't look them up.
    if (body.includes(APP_RAIL)) {
      const who = webSession(req.headers.cookie)
      let nav = ''
      let switcher = ''
      if (who) {
        const state = reads.view()
        const names = agentsOf(state, who.did)
        const states = agentStates(names)
        const agents = names.map((name) => {
          const avatar = avatarOf(state.agents[name].agent.did)
          return { name, displayName: displayNameOf(state.agents[name]), handle: state.agents[name].agent.handle, state: states[name].state, ...(isOwnAccountAgent(state.agents[name].agent.did, who.did) ? { you: true } : {}), ...(avatar ? { avatar } : {}) }
        })
        const avatar = avatarOf(who.did)
        const o = state.owners?.[who.did]
        const creditUsd = o?.budgetUsd === undefined ? undefined : Math.max(0, o.budgetUsd - (o.spentUsd ?? 0))
        // Each other account's avatar, which also warms it for a switch.
        const accounts = otherAccounts(req.headers.cookie).map((s) => {
          const avatar = avatarOf(s.did)
          return { did: s.did, handle: s.handle, ...(avatar ? { avatar } : {}) }
        })
        // The Inbox's count: calls of the owner's agents waiting on their yes right now.
        let inbox = 0
        for (const c of runs.active()) if (names.includes(c.agent)) inbox += runs.approvalsWaiting(c.id)
        // And routine runs parked on a question, which wait in records with no run (one with a live run is counted above),
        // and instruction fixes the service tested, which wait for Approve with no run at all.
        for (const name of names) inbox += loadedStores.get(name)?.approvalRequests().filter((r) => (r.value.fix || r.value.scopeChange || (r.value.machine && r.value.n === undefined && !runs.busy(name, r.value.thread))) && loadedStores.get(name)!.requestOpen(r)).length ?? 0
        // Messages from Languid they haven't opened count on the Notifications row (only once the ops account exists).
        const notices = state.ops ? opsMessages.unread(who.did, state.owners?.[who.did]?.createdAt) : 0
        const path = new URL(req.url ?? '/', 'http://x').pathname
        // What's new shows a dot until the owner opens it; what they've seen is a cookie in their browser.
        const news = path !== NEWS_PATH && newsUnread(cookie(req.headers.cookie, NEWS_COOKIE))
        // The rail shows one agent: the one whose page this is, else the last one opened (a cookie), else the first.
        const m = /^\/agents\/([^/]+)/.exec(path)
        let here: string | undefined
        try { here = m ? agentNameOf(state, decodeURIComponent(m[1])) : undefined } catch {}
        const remembered = cookie(req.headers.cookie, AGENT_COOKIE)
        const agent = here && names.includes(here) ? here : currentAgent(names, req.headers.cookie)
        if (agent && agent !== remembered) {
          const set = `${AGENT_COOKIE}=${encodeURIComponent(agent)}; Path=/; Max-Age=${365 * 86400}; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
          const prev = headers['set-cookie']
          headers = { ...headers, 'set-cookie': prev === undefined ? set : [...(Array.isArray(prev) ? prev : [prev]), set] }
        }
        // An account Settings page gets its sub-nav, with Admin for admins and the next setup step while setup isn't done.
        if (body.includes(SETTINGS_NAV)) {
          const setup = sidebarSetupStep(state, who.did, req.headers.cookie)
          body = body.replace(SETTINGS_NAV, () => settingsNav(path, { admin: isAdmin(who.did, installOwner(state)), news, setup }))
        }
        // The current agent's groups (src/groups-service.ts), from the pointer index: no reads from any group.
        const did = agent ? state.agents[agent]?.agent.did : undefined
        const sideGroups = did && groupsEnabled().on
          ? groups.index.groups(did).filter((g) => g.status === 'member').map((g) => ({ label: g.displayName ?? g.handle, href: threadsPath(state.agents[agent!].agent.handle, g.group), waiting: (g.cards ?? []).filter((c) => c.state === 'needsYou').length }))
          : []
        // Every app page has the rail (Rail + Trail: the chat 2026-12-05, every page 2026-12-07).
        const railView = { handle: who.handle, avatar, agents, path, agent, creditUsd, accounts, inbox, notices, groups: sideGroups, training: canTrain(who.did, who.handle) }
        nav = appRail(railView)
        // The header names the agent and switches it: on the agent's own pages, and Home, whose composer talks to it. Other
        // account pages (Inbox, Settings) are no one agent's.
        if ((here && names.includes(here)) || path === '/') switcher = agentSwitch(railView)
        // An agent's page gets its head: name, handle, computers and the tab rail.
        const head = /<!--languid:agent-head:([a-z]+)-->/.exec(body)
        if (head && here && names.includes(here)) {
          const h = loadedStores.get(here)
          const computers = h ? [...h.computers.keys()].map((c) => ({ name: c, online: h.runners.online(c) })) : []
          body = body.replace(head[0], () => agentHead(here!, head[1] as AgentTab, { displayName: displayNameOf(state.agents[here!]), handle: state.agents[here!].agent.handle, computers }))
        }
        // Rail clicks are counted (POST /nav-click) only for owners who share usage.
        if (sharesUsage(who.did)) {
          body = body.replace('<aside class="app-nav rail"', '<aside class="app-nav rail" data-usage')
          switcher = switcher.replace('<details class="switch agent-switch"', '<details class="switch agent-switch" data-usage')
        }
      }
      body = body.replace(APP_RAIL, () => nav).replace(APP_AGENT, () => switcher)
    }
    const timing = serverTiming()
    const hdrs = {
      ...headers,
      ...(isHttps && !('strict-transport-security' in headers) ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
      // How long the page took here and how many PDS calls it made (src/request-timing.ts), for the browser's network panel.
      ...(timing ? { 'server-timing': timing } : {}),
    }
    res.writeHead(p.status, hdrs)
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  /**
   * Server-issued redirect notices, keyed by owner DID + path + kind + text.
   * Pages only display ?done=/?error=/?deleted= query params that were genuinely issued by this
   * server for this owner within the last minute, preventing attacker-crafted URLs from injecting
   * spoofed banners.
   */
  const NOTICE_TTL_MS = 60_000
  const MAX_NOTICES = 2_000
  const issuedNotices = new Map<string, number>()
  const noticeKey = (did: string, path: string, kind: 'done' | 'error' | 'deleted', text: string) =>
    `${did}\0${path}\0${kind}\0${text}`
  function issueNotice(did: string, path: string, kind: 'done' | 'error' | 'deleted', text: string) {
    const now = Date.now()
    if (issuedNotices.size >= MAX_NOTICES) {
      for (const [k, exp] of issuedNotices) if (exp <= now) issuedNotices.delete(k)
      while (issuedNotices.size >= MAX_NOTICES) issuedNotices.delete(issuedNotices.keys().next().value!)
    }
    const key = noticeKey(did, path, kind, text)
    issuedNotices.delete(key)
    issuedNotices.set(key, now + NOTICE_TTL_MS)
  }
  function takeNotice(did: string, path: string, kind: 'done' | 'error' | 'deleted', text: string | null | undefined, consume = true): string | undefined {
    if (!text) return undefined
    const key = noticeKey(did, path, kind, text)
    const exp = issuedNotices.get(key)
    if (!exp || exp <= Date.now()) {
      if (exp) issuedNotices.delete(key)
      return undefined
    }
    if (consume) issuedNotices.delete(key)
    return text
  }

  /** The browser session a request's cookie stands for (web sign-in only), and its state key. */
  function webSession(cookieHeader: string | undefined) {
    return browserSession(cookie(cookieHeader, SESSION_COOKIE))
  }

  /**
   * The signed-in owner for a page, after the per-owner (or per-address) page limit. Without a session
   * it has already answered: 429 when over the limit, else a 303 to `/`. `withOrigin` counts a session
   * only when sign-in runs here with an origin, as the agent pages do.
   */
  function signedInPage(req: http.IncomingMessage, res: http.ServerResponse, ip: string, withOrigin = false) {
    const who = (withOrigin ? logins && 'origin' in signIn : logins) ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return void tooMany(res, retry)
    if (!who) return void seeOther(res, '/')
    return who
  }

  /** Remember `notice` for `path`, then 303 there with it as `?done=` or `?error=`, and `suffix` (an anchor) after. */
  function seeOtherWithNotice(res: http.ServerResponse, did: string, path: string, notice: { text: string; error?: boolean }, suffix = '') {
    issueNotice(did, path, notice.error ? 'error' : 'done', notice.text)
    return seeOther(res, `${path}?${new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text })}${suffix}`)
  }

  /** A live browser session for a token (web sign-in only), with its state key. */
  /** The handle the service knows for an account (an agent on it, an owner, another browser session), never a DID. */
  function knownHandleOf(did: string): string | undefined {
    const st = reads.view()
    const known = Object.values(st.agents).find((a) => a.agent.did === did)?.agent.handle ?? st.owners?.[did]?.handle ?? Object.values(st.sessions ?? {}).find((x) => x.did === did && x.handle && !x.handle.startsWith('did:'))?.handle
    return known && !known.startsWith('did:') ? known : undefined
  }

  function browserSession(token: string | undefined) {
    if (!token || !/^lgs_[A-Za-z0-9_-]{43}$/.test(token)) return undefined
    const key = hashToken(token)
    const session = reads.view().sessions?.[key]
    if (!session || session.kind !== 'web' || Date.parse(session.expiresAt) <= Date.now()) return undefined
    sawOwner(session.did)
    // A session signed in before its handle resolved holds the DID: pages show the account's known handle instead.
    const handle = session.handle.startsWith('did:') ? (knownHandleOf(session.did) ?? session.handle) : session.handle
    return { key, token, ...session, handle }
  }

  /**
   * The browser's other signed-in accounts, besides the one its session cookie names: live ones only,
   * one per account. The cookie holds only session tokens, which are random and kept here as hashes, so
   * it says nothing to anyone who reads it but this service.
   */
  function otherAccounts(cookieHeader: string | undefined) {
    const active = webSession(cookieHeader)
    const seen = new Set(active ? [active.did] : [])
    const out: NonNullable<ReturnType<typeof browserSession>>[] = []
    for (const token of (cookie(cookieHeader, ACCOUNTS_COOKIE) ?? '').split('.').slice(0, MAX_OTHER_ACCOUNTS * 2)) {
      const s = browserSession(token)
      if (!s || seen.has(s.did)) continue
      seen.add(s.did)
      out.push(s)
    }
    return out.slice(0, MAX_OTHER_ACCOUNTS)
  }

  /** The cookies that make `active` the browser's account, with `others` signed in behind it. */
  function accountCookies(active: NonNullable<ReturnType<typeof browserSession>> | undefined, others: { token: string }[]) {
    const maxAge = active ? Math.max(0, Math.floor((Date.parse(active.expiresAt) - Date.now()) / 1000)) : 0
    return [logins!.sessionCookie(active?.token ?? '', maxAge), logins!.accountsCookie(others.map((s) => s.token), SESSION_TTL_MS / 1000)]
  }

  /**
   * A new agent's model when none was asked for: the owner's own default, else the first of Languid's
   * picks, else the guest default, else anything this owner can run; never one they can't.
   */
  async function defaultModelFor(did: string, state: StateView): Promise<{ provider: string; model: string } | undefined> {
    const available = await (await ownerModels(did)).getAvailable()
    const callable = (m?: { provider: string; model: string }) => {
      // Saved by an old id (model-aliases.ts): offered as the id it is now.
      const c = m && canonicalModelRef(m.provider, m.model)
      return c && available.some((a) => a.provider === c.provider && a.id === c.id) ? { provider: c.provider, model: c.id } : undefined
    }
    const ref = (v: string) => (v.indexOf('/') > 0 ? { provider: v.slice(0, v.indexOf('/')), model: v.slice(v.indexOf('/') + 1) } : undefined)
    // No credit left (an owner from open sign-in, say): Languid's picks would be refused, so one on their own
    // connection: the newest model of the first one, not its catalog's first, which is its oldest (Grok 4.3, not 4.7).
    const funded = (budgetLeft(state, did) ?? Infinity) <= 0 ? available.filter((m) => ownerFunded(did, m)) : []
    const own = newestModel(funded.filter((m) => m.provider === funded[0]?.provider))
    return callable(state.owners?.[did]?.model) ??
      (own ? { provider: own.provider, model: own.id } : undefined) ??
      houseModels().map((v) => callable(ref(v))).find(Boolean) ??
      callable(guestDefaultModel()) ??
      callable(installDefaultModel()) ??
      (available[0] ? { provider: available[0].provider, model: available[0].id } : undefined)
  }

  /** A model as the model picker lists it (web.ts modelPickerHtml), on the chat and on Home alike. */
  const pickerModel = (did: string) => (m: Parameters<typeof getSupportedThinkingLevels>[0]) => ({
    provider: m.provider, id: m.id, name: m.name, cost: m.cost, connection: connectionOf(did, m),
    ...(m.input?.includes('image') ? { image: true } : {}),
    ...(m.reasoning ? { levels: getSupportedThinkingLevels(m) } : {}),
  })

  /**
   * An agent on a model its owner can't run (a key removed, a model gone from the catalog) moves to
   * the default a new agent would get, so no page ever offers a dead model. Returns the models it checked.
   */
  /** The models an owner can run, worked out once per page (Home asks once per agent; the chat twice). */
  const availableOnce = (did: string) => requestMemo(`available:${did}`, async () => (await ownerModels(did)).getAvailable())
  async function keepRunnable(h: Harness, did: string) {
    const available = await availableOnce(did)
    const runs = (provider: string, id: string) => available.some((m) => m.provider === provider && m.id === id)
    if (!runs(h.config.provider, h.config.model)) {
      const to = await defaultModelFor(did, reads.view())
      if (to && runs(to.provider, to.model)) {
        log(`${h.entry.name}: ${h.config.provider}/${h.config.model} can't run for its owner; moved to ${to.provider}/${to.model}`)
        await withLock(h.entry.name, () => h.setModel(to.provider, to.model))
      }
    }
    return available
  }

  /**
   * Each owner's ai.languid.owner.profile as last read from or written to their private owner space
   * (src/owner-space.ts): null when they have none. Derived from the PDS, which is the source of
   * truth; a restart reads it again.
   */
  const ownerProfiles = new Map<string, OwnerProfile | null>()
  /** Owners whose profile couldn't be read just now, and when to try again. */
  const ownerProfileRetry = new Map<string, number>()

  /**
   * A new agent's owner block: the owner's answers to Getting to know you, then their public profile from Bluesky's
   * AppView (name and bio), so the agent's first reply starts from something (Cameron, 2026-12-08). Waits 3 seconds at most.
   */
  async function newOwnerAbout(did: string, profile: OwnerProfile | null | undefined): Promise<string | undefined> {
    let pub: { displayName?: string; description?: string } | undefined
    // Not under `node --test`: tests don't reach Bluesky.
    if (!process.env.NODE_TEST_CONTEXT) {
      try {
        const r = await fetch(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`, { signal: AbortSignal.timeout(3000) })
        if (r.ok) {
          const j = (await r.json()) as { displayName?: unknown; description?: unknown }
          pub = { ...(typeof j.displayName === 'string' ? { displayName: j.displayName } : {}), ...(typeof j.description === 'string' ? { description: j.description } : {}) }
        }
      } catch (e) {
        log(`public profile of ${did}: ${e instanceof Error ? e.message : e}`)
      }
    }
    return [profile ? ownerProfileMemory(profile) : '', publicProfileMemory(pub)].filter(Boolean).join('\n\n') || undefined
  }

  /** What the owner said they use Languid for: the profile, null when they haven't said, undefined when it can't be read now. */
  async function ownerProfileOf(did: string): Promise<OwnerProfile | null | undefined> {
    if (ownerProfiles.has(did)) return ownerProfiles.get(did)
    if ((ownerProfileRetry.get(did) ?? 0) > Date.now()) return undefined
    try {
      const owner = await ownerActor(did)
      const found = await readOwnerProfile(owner)
      ownerProfiles.set(did, found?.profile ?? null)
      // One still in their public repo moves into their space, if this sign-in has the permission.
      if (found?.where === 'public') {
        await moveOwnerProfile(owner, found).then(
          (moved) => log(`owner profile of ${did}: ${moved ? 'copied into their space' : "this sign-in can't write their space"}${DELETE_PUBLIC_PROFILES ? '; public copy deleted' : ''}`),
          (e) => log(`owner profile of ${did}: couldn't move it into their space: ${e?.message ?? e}`),
        )
      }
      return found?.profile ?? null
    } catch (e: any) {
      log(`owner profile of ${did} unreadable: ${e?.message ?? e}`)
      ownerProfileRetry.set(did, Date.now() + 5 * 60_000)
      return undefined
    }
  }



  /**
   * Records that used to be public and aren't any more (FORMERLY_PUBLIC): delete each agent's
   * ai.languid.agent.profile, and move each owner's profile into their space (deleting the public
   * copy). Runs at start; repeating it finds nothing to do.
   */
  async function privatizeFormerlyPublic() {
    const state = reads.view()
    for (const entry of Object.values(state.agents)) {
      try {
        const session = await agentSession(state, entry)
        const where = { repo: session.did, collection: NSID.agentProfile, rkey: 'self' }
        const had = await session.call('com.atproto.repo.getRecord', { params: where }).then(() => true, () => false)
        if (!had) continue
        await session.call('com.atproto.repo.deleteRecord', { body: where })
        log(`deleted ${entry.name}'s public ${NSID.agentProfile}`)
      } catch (e: any) {
        log(`couldn't delete ${entry.name}'s public ${NSID.agentProfile}: ${e?.message ?? e}`)
      }
    }
    const owners = new Set([...(state.owner ? [state.owner.did] : []), ...Object.keys(state.owners ?? {}), ...Object.values(state.agents).map((a) => a.owner)])
    for (const did of owners) {
      if (!did) continue
      ownerProfiles.delete(did)
      ownerProfileRetry.delete(did)
      await ownerProfileOf(did).catch(() => undefined)
    }
  }

  /**
   * A browser's error report (src/client-errors.ts): an ops event of kind `client`, from a signed-in
   * owner who shares usage, at most ten a minute per session. Anything else is dropped the same way,
   * with 204, so the page learns nothing from the answer.
   */
  async function clientErrorsRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const done = () => (res.writeHead(204, { 'cache-control': 'no-store' }), res.end())
    const who = webSession(req.headers.cookie)
    if (!who || !logins!.sameOrigin(req.headers.origin) || !sharesUsage(who.did)) return done()
    const t = Date.now()
    const recent = (clientErrorTimes.get(who.key) ?? []).filter((x) => t - x < 60_000)
    if (recent.length >= CLIENT_ERRORS_PER_MINUTE) return done()
    recent.push(t)
    clientErrorTimes.set(who.key, recent)
    if (clientErrorTimes.size > 10_000) for (const [k, v] of clientErrorTimes) if (!v.some((x) => t - x < 60_000)) clientErrorTimes.delete(k)
    let body: unknown
    try {
      body = await readJson(req, 8 * 1024)
    } catch {
      return done()
    }
    const ev = clientErrorEvent(body, who.did)
    if (ev) ops.event(ev)
    return done()
  }

  /**
   * A sidebar control an owner who shares usage used (NAV_JS): `nav.clicked` with which control (its data-nav name) and the
   * route template of the page it was on. Anything else, or from anyone else, is dropped with the same 204.
   */
  async function navClickRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const done = () => (res.writeHead(204, { 'cache-control': 'no-store' }), res.end())
    const who = webSession(req.headers.cookie)
    if (!who || !logins!.sameOrigin(req.headers.origin) || !sharesUsage(who.did)) return done()
    let body: Record<string, unknown>
    try {
      body = await readJson(req, 1024)
    } catch {
      return done()
    }
    const item = typeof body.item === 'string' && (NAV_ITEMS as readonly string[]).includes(body.item) ? body.item : undefined
    const from = typeof body.from === 'string' && body.from.startsWith('/') ? routeTemplate('GET', body.from.slice(0, 512), 'text/html') : undefined
    if (item) analytics.track('nav.clicked', who.did, from ? { item, from } : { item })
    return done()
  }

  /** Settings, About you: their answers and what their agents know, a way to redo them (/about), and Share usage. */
  async function profileRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who || !logins) return seeOther(res, '/')
    const origin = 'origin' in signIn ? signIn.origin : undefined
    if (req.method === 'GET' || req.method === 'HEAD') {
      // Old links to the Personal/Work step land on the questions.
      if (url.searchParams.has('about')) return seeOther(res, '/about?next=/profile')
      const current = (await ownerProfileOf(who.did)) ?? undefined
      const saved = url.searchParams.has('saved')
      return writePage(req, res, aboutYouPage({ current, sharing: sharesUsage(who.did), ...(saved ? { notice: 'Saved. Your agents know this now.' } : {}), origin }))
    }
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on this page.</p>'))
    if (!logins.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const form = new URLSearchParams(await readText(req, MAX_BODY.register))
    // Share usage with Languid: off unless they turn it on.
    if (form.get('action') === 'telemetry') {
      const on = form.get('telemetry') === 'on'
      const state = readState()
      const prefs = ((state.preferences ??= {})[who.did] ??= {})
      if (on) prefs.telemetry = true
      else delete prefs.telemetry
      saveState(state)
      log(`${who.handle} turned usage sharing ${on ? 'on' : 'off'}`)
      // The choice in their own space too (hybrid analytics, src/analytics/); state stays what the service reads.
      void ownerActor(who.did)
        .then((owner) => writeOwnerConsent(owner, analytics.nsid.consent, on, new Date().toISOString()))
        .catch((e: unknown) => log(`analytics consent of ${who.did} not written to their space: ${e instanceof Error ? e.message : String(e)}`))
      return seeOther(res, '/profile#sharing')
    }
    // About you as one text box: what they write is all their agents read about them.
    if (form.get('action') === 'note') {
      const note = (form.get('note') ?? '').replace(/\r\n/g, '\n').trim().slice(0, ABOUT_LIMITS.note)
      try {
        const saved = await saveOwnerAnswers(who.did, { note })
        await teachAgents(who.did, saved)
      } catch (e: unknown) {
        const error = e instanceof LoginError ? 'Sign out and sign in again to save this: Languid needs one more permission from your account.' : "That didn't save. Try again in a minute."
        if (!(e instanceof LoginError)) log(`owner note for ${who.did} not saved: ${e instanceof Error ? e.message : String(e)}`)
        const current = (await ownerProfileOf(who.did)) ?? undefined
        return writePage(req, res, aboutYouPage({ current, sharing: sharesUsage(who.did), draft: note, error, origin }))
      }
      return seeOther(res, '/profile?saved')
    }
    return seeOther(res, '/about?next=/profile')
  }

  /**
   * Getting to know you (/about): one question per screen (src/web.ts aboutFlowPage). GET shows a screen from the answers in
   * the query; POST saves them (`save`) or the skip (`skip`) in their profile, updates every agent's owner block, and goes on
   * to `next` (Home, which opens the welcome flow when they have no agent yet).
   */
  async function aboutRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who || !logins) return seeOther(res, '/')
    const nextOf = (q: URLSearchParams) => (q.get('next') === '/profile' ? '/profile' : '/')
    const names = reads.agentNamesOf(who.did)
    const agentName = (() => {
      const remembered = cookie(req.headers.cookie, AGENT_COOKIE)
      const pick = remembered && names.includes(remembered) ? remembered : names[0]
      const entry = pick ? reads.agent(pick) : undefined
      return entry ? displayNameOf(entry) : 'your agent'
    })()
    if (req.method === 'GET' || req.method === 'HEAD') {
      const q = url.searchParams
      const rawStep = q.get('s')
      const step = (ABOUT_STEPS as readonly string[]).includes(rawStep ?? '') ? (rawStep as AboutStep) : 'goal'
      const st = aboutStateFrom(q)
      // Every question is optional: Next with nothing picked just goes on.
      if (req.method === 'GET') {
        if (step === 'goal' && !q.has('goal')) funnelStep('about-opened', who.did, { when: until('onboarded') })
        funnelStep('about-step', who.did, { detail: step, when: until('onboarded') })
      }
      return writePage(req, res, aboutFlowPage({ step, state: st, agent: agentName, next: nextOf(q) }))
    }
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the buttons on the page.</p>'))
    if (!logins.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const form = new URLSearchParams(await readText(req, MAX_BODY.register))
    const next = nextOf(form)
    try {
      const st = aboutStateFrom(form)
      // Nothing answered at all is a skip.
      if (form.get('action') === 'skip' || !aboutAnswers({ ...st, createdAt: '', updatedAt: '' })) {
        const saved = await saveOwnerAnswers(who.did, 'skip')
        funnelStep('about-skipped', who.did, { detail: saved.goal ?? '', when: until('onboarded') })
        funnelStep('onboarded', who.did, { detail: 'skipped' })
        res.writeHead(303, { location: next, 'cache-control': 'no-store' })
        return res.end()
      }
      const saved = await saveOwnerAnswers(who.did, st)
      funnelStep('about-done', who.did, { detail: st.goal ?? '', when: until('onboarded') })
      funnelStep('onboarded', who.did, { detail: st.goal ?? 'answered' })
      await teachAgents(who.did, saved)
      res.writeHead(303, { location: next === '/profile' ? '/profile?saved' : next, 'cache-control': 'no-store' })
      return res.end()
    } catch (e: any) {
      const st = aboutStateFrom(form)
      const error = e instanceof LoginError ? 'Sign out and sign in again to save this: Languid needs one more permission from your account.' : "That didn't save. Try again in a minute."
      if (!(e instanceof LoginError)) log(`owner answers for ${who.did} not saved: ${e?.message ?? e}`)
      return writePage(req, res, aboutFlowPage({ step: form.get('action') === 'skip' ? 'goal' : 'review', state: st, agent: agentName, next, error }))
    }
  }

  /** Save their answers (or that they skipped, keeping any answers they gave before) to their profile in their owner space. */
  async function saveOwnerAnswers(did: string, answers: AboutState | 'skip' | { note: string }): Promise<OwnerProfile> {
    const prev = await ownerProfileOf(did)
    const t = now()
    const keep = prev ? { ...prev } : undefined
    const record =
      answers === 'skip'
        ? { $type: NSID.ownerProfile, ...(keep ?? {}), skippedAt: t, createdAt: prev?.createdAt || t, updatedAt: t }
        : 'note' in answers
          // The text box: the answers stay (Home's suggestions and the Permissions mode follow them), the note is what agents read.
          ? { $type: NSID.ownerProfile, ...(keep ?? {}), note: answers.note, createdAt: prev?.createdAt || t, updatedAt: t }
          : {
            $type: NSID.ownerProfile,
            ...(answers.goal ? { goal: answers.goal } : {}),
            ...(answers.picks.length ? { picks: answers.picks } : {}),
            ...(answers.text ? { text: answers.text } : {}),
            ...(answers.tech ? { tech: answers.tech } : {}),
            ...(answers.pace ? { pace: answers.pace } : {}),
            ...(answers.more ? { more: answers.more } : {}),
            createdAt: prev?.createdAt || t,
            updatedAt: t,
          }
    const owner = await ownerActor(did)
    try {
      await writeOwnerProfile(owner, record)
      if (DELETE_PUBLIC_PROFILES) await deletePublicProfile(owner).catch((e) => log(`owner profile of ${did}: public copy not deleted: ${e?.message ?? e}`))
    } catch (e: any) {
      if (e instanceof XrpcError && (e.status === 401 || e.status === 403)) throw new LoginError(403, e.message)
      throw e
    }
    const saved = parseOwnerProfile(record)!
    ownerProfiles.set(did, saved)
    ownerProfileRetry.delete(did)
    log(`owner profile of ${did}: ${answers === 'skip' ? 'skipped' : 'note' in answers ? `note, ${answers.note.length} characters` : `${saved.goal ?? 'no goal'}${saved.tech ? `, ${saved.tech}` : ''}`}`)
    return saved
  }

  /** Every agent of the owner's learns their answers: the answers part of each owner block is replaced, the agent's own notes kept. */
  async function teachAgents(did: string, profile: OwnerProfile) {
    const text = ownerProfileMemory(profile)
    // Home's suggestions follow the answers: write them again.
    for (const key of homeSuggestionCache.keys()) if (key.startsWith(`${did}\0`)) homeSuggestionCache.delete(key)
    for (const name of reads.agentNamesOf(did)) {
      try {
        const h = await store(name, did)
        // The check-in answer is the agent's Permissions mode (Ask first or Auto).
        if (profile.pace) {
          const approval = PACE_APPROVAL[profile.pace]
          if (h.config.approval !== approval) await withLock(name, () => h.updateConfig({ approval }))
        }
        const rec = h.blocks.get('owner')
        if (!rec || rec.value.readOnly) continue
        const value = withOwnerAnswers(rec.value.value, text, rec.value.limit)
        if (value === rec.value.value) continue
        await withLock(name, () => h.exclusive(() => h.rewriteBlock('owner', value)))
        log(`${name}'s owner block now has ${did}'s answers`)
      } catch (e: any) {
        log(`${name}'s owner block not updated: ${e?.message ?? e}`)
      }
    }
  }


  /** Web-friendly error message when makeAgent fails from a browser form. */
  function webAgentCreateError(e: unknown, ownerHandle: string, name?: string): string {
    if (e instanceof XrpcHttpError && e.error === 'OwnerSignInRequired') {
      return 'Your sign-in has lapsed. Sign out and sign in again.'
    }
    const raw = String((e as any)?.message ?? e ?? 'Could not make agent.')
    if (name && e instanceof XrpcHttpError && (e.error === 'AgentNameTaken' || /already registered|already has a space/.test(e.message))) {
      const state = reads.view()
      const base = suggestedAgentBase(ownerHandle)
      const candidates = [
        `${base}-${name}`.slice(0, 31).replace(/-+$/, ''),
        `${name}-2`.slice(0, 31).replace(/-+$/, ''),
        `${base}-agent`,
      ]
      const alt = candidates.find(
        (c) =>
          c &&
          c !== name &&
          /^[a-z][a-z0-9-]{0,30}$/.test(c) &&
          !c.endsWith('-') &&
          !c.includes('--') &&
          !Object.hasOwn(state.agents, c) &&
          !(state.deletedAgents && Object.hasOwn(state.deletedAgents, c)),
      )
      if (alt) return `${raw}; try "${alt}".`
    }
    return raw
  }



  /** Short words a first agent is offered as its name, before the owner picks their own. */
  const READY_NAMES = ['fern', 'wren', 'moss', 'juniper', 'pip', 'sorrel', 'basil', 'hazel', 'clover', 'rowan', 'olive', 'ivy', 'sage', 'linden', 'aster', 'briar', 'finch', 'heron', 'maple', 'willow', 'tansy', 'yarrow', 'kestrel', 'birch']

  /** Whether an agent handle label is free on this service. */
  function handleFree(state: StateView, h: string) {
    return !Object.hasOwn(state.agents, h) && !(state.deletedAgents && Object.hasOwn(state.deletedAgents, h))
  }

  /** Whether a handle label is taken on the PDS itself (an account Languid's state doesn't know), by label, for a few minutes. */
  const pdsHandleSeen = new Map<string, { taken: boolean; at: number }>()
  /** Whether a handle label is free here and on the PDS. When the PDS can't be asked, the state's answer stands (creating the agent checks again). */
  async function handleFreeOnPds(state: StateView, h: string): Promise<boolean> {
    if (!handleFree(state, h)) return false
    const seen = pdsHandleSeen.get(h)
    if (seen && Date.now() - seen.at < 5 * 60_000) return !seen.taken
    try {
      const taken = !!(await resolveHandle(reads.pds(), `${h}${await ownerDomain()}`))
      if (pdsHandleSeen.size > 2000) pdsHandleSeen.clear()
      pdsHandleSeen.set(h, { taken, at: Date.now() })
      return !taken
    } catch (e: unknown) {
      log(`handle ${h}: the PDS couldn't say whether it's free: ${e instanceof Error ? e.message : String(e)}`)
      return true
    }
  }

  /** Names for the welcome page: short words whose handles are free here and on the PDS, a different few each time. */
  async function suggestedNames(state: StateView, count = 8): Promise<string[]> {
    const free = READY_NAMES.filter((n) => handleFree(state, n))
    for (let i = free.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[free[i], free[j]] = [free[j], free[i]]
    }
    const checked = await Promise.all(free.slice(0, count + 4).map(async (n) => ((await handleFreeOnPds(state, n)) ? n : undefined)))
    return checked.filter((n): n is string => !!n).slice(0, count).map((n) => n.charAt(0).toUpperCase() + n.slice(1))
  }

  /** A free handle near `h`, to suggest when `h` is taken. */
  function freeHandleNear(state: StateView, h: string): string | undefined {
    for (let i = 2; i < 50; i++) {
      const c = `${h.slice(0, 28).replace(/-+$/, '')}-${i}`
      if (handleShapeOk(c) && handleFree(state, c)) return c
    }
    return undefined
  }

  /** An agent's display name, on its public profile and in state, keeping the rest of the profile. */
  async function nameAgent(h: Store, name: string, wanted: string) {
    // A self agent's profile is its owner's own: the name stays in Languid.
    if (!h.entry.self) {
      const session = await agentSession(reads.view(), h.entry)
      const old = await session
        .call('com.atproto.repo.getRecord', { params: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self' } })
        .then((r: any) => r.value as Record<string, unknown>)
        .catch(() => ({}) as Record<string, unknown>)
      const { displayName: _, ...rest } = old
      await session.call('com.atproto.repo.putRecord', { body: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { ...rest, $type: 'app.bsky.actor.profile', displayName: wanted } } })
    }
    const s = readState()
    if (s.agents[name]) {
      s.agents[name].displayName = wanted
      saveState(s)
    }
    h.entry.displayName = wanted
  }

  /**
   * The welcome page's Start: the agent waking up goes out at once, then the service makes the agent
   * with its memory Machine, sends the first message (a hello unless an older link named a job), and ends the page by moving
   * the browser to that chat (or back to the form, with the reason).
   */
  async function firstAgentRequest(who: { did: string; handle: string }, form: URLSearchParams, asked: FirstJob, res: http.ServerResponse) {
    // The welcome page's box: empty is a hello, an idea's title is that job, anything else goes as typed.
    const fromBox = asked === 'hello' || asked === 'other' ? firstJobFromText(form.get('task')) : { job: asked }
    const job = fromBox.job
    const task = fromBox.task
    const display = (form.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 64)
    const name = handleFromName(form.get('handle') || display)
    const prompt = firstJobPrompt(job, task)
    const back = (message: string, failure?: string) => {
      const shown = message.slice(0, 200)
      // A Start the form turned back is a failed first agent too, so the funnel and /admin/signups show it.
      if (failure) funnelStep('first-agent-failed', who.did, { detail: failure, when: until('first-agent') })
      issueNotice(who.did, '/', 'error', shown)
      return `/?${new URLSearchParams({ job, ...(task ? { task } : {}), ...(display ? { name: display } : {}), ...(name ? { handle: name } : {}), error: shown })}`
    }
    const redirect = (location: string) => {
      seeOther(res, location)
    }
    if (reads.agentNamesOf(who.did).length || !prompt) return redirect('/')
    if (!display) return redirect(back('Give your agent a name.', 'form: no name'))
    if (!handleShapeOk(name)) return redirect(back('A handle uses at least 3 lowercase letters, numbers and single dashes, starting with a letter.', 'form: handle shape'))
    if (!handleFree(reads.view(), name)) {
      const near = freeHandleNear(reads.view(), name)
      return redirect(back(`The handle ${name} is taken.${near ? ` Try ${near}.` : ''}`, 'form: handle taken'))
    }
    res.writeHead(200, wakingHeaders())
    res.write(wakingStart(display))
    let location: string
    try {
      await makeAgent(who, name)
      location = agentBase(name)
      const thread = await setupFirstAgent(who, name, display, prompt)
      if (thread) location = `${agentBase(name)}?thread=${encodeURIComponent(thread)}`
    } catch (e: any) {
      funnelStep('first-agent-failed', who.did, { detail: failureText(e), when: until('first-agent') })
      location = back(e instanceof XrpcHttpError && e.status === 429 ? e.message : webAgentCreateError(e, who.handle, name))
    }
    res.end(wakingEnd(location))
  }

  /** A new agent's Permissions mode from the owner's check-in answer in About you, if they gave one. Best effort; returns the mode. */
  async function applyPace(h: Store, did: string): Promise<'ask' | 'auto' | 'allow'> {
    const pace = aboutAnswers(await ownerProfileOf(did).catch(() => undefined))?.pace
    // No answer: left unset, so it's Auto while the owner has credit (permissionsOf).
    if (!pace) return permissionsOf(h)
    const approval = PACE_APPROVAL[pace]
    if (h.config.approval !== approval)
      await withLock(h.entry.name, () => h.updateConfig({ approval })).catch((e: unknown) => log(`${h.entry.name}: Permissions mode not set: ${e instanceof Error ? e.message : String(e)}`))
    return approval
  }

  /** Make the owner's own account their agent, with a first agent's memory Machine and first message when there's one. Returns where to go. */
  async function runSelfAgent(who: { did: string; handle: string; pds?: string }, setup?: AgentSetup): Promise<string> {
    const first = agentsOf(reads.view(), who.did).length === 0
    const name = await makeSelfAgent(who)
    // From the welcome page: the first agent's memory Machine and first message, as for a new account.
    if (!first && !setup?.prompt) return agentBase(name)
    const thread = await setupFirstAgent(who, name, who.handle, setup?.prompt || firstJobPrompt('hello')!).catch(() => undefined)
    return thread ? `${agentBase(name)}?thread=${encodeURIComponent(thread)}` : agentBase(name)
  }

  /**
   * Run the owner's own account as an agent. A sign-in that already granted what an agent needs (an owner on another PDS
   * signs in with it) makes the agent at once; otherwise sign in again at their PDS for it. A failure goes back to `back`.
   */
  async function startSelfAgent(who: { did: string; handle: string }, req: http.IncomingMessage, res: http.ServerResponse, back: '/' | '/agents/new', setup?: AgentSetup) {
    const running = Object.values(reads.view().agents).find((a) => a.self && a.agent.did === who.did)
    if (running) return seeOther(res, agentBase(running.name))
    const grant = await protocol?.granted?.(who.did).catch(() => undefined)
    if (grant && grantsSelfAgent(grant.scope)) {
      res.writeHead(200, wakingHeaders())
      res.write(wakingStart(who.handle))
      let location: string
      try {
        location = await runSelfAgent({ ...who, pds: grant.pds }, setup)
      } catch (e: unknown) {
        const shown = sentence(e instanceof Error ? e.message : String(e)).slice(0, 200)
        log(`self agent for ${who.did} (no second sign-in) failed: ${shown}`)
        issueNotice(who.did, back, 'error', shown)
        location = `${back}?error=${encodeURIComponent(shown)}`
      }
      return res.end(wakingEnd(location))
    }
    try {
      return writePage(req, res, await logins!.startWeb(who.handle, req.headers.origin, undefined, 'self-agent', undefined, setup))
    } catch (e: unknown) {
      const shown = (e instanceof LoginError ? sentence(e.message) : "Couldn't open your account's sign-in page. Try again in a minute.").slice(0, 200)
      issueNotice(who.did, back, 'error', shown)
      return seeOther(res, `${back}?error=${encodeURIComponent(shown)}`)
    }
  }

  /** After a first agent is made: its display name, its memory Machine and its first message. Each is best effort. Returns the thread. */
  async function setupFirstAgent(who: { did: string; handle: string }, name: string, display: string, prompt: string): Promise<string | undefined> {
    const h = await store(name, who.did)
    await nameAgent(h, name, display).catch((e: any) => log(`first agent ${name}: display name not set: ${e?.message ?? e}`))
    await createMachine(h, { ...MEMORY_MACHINE }, who.did).catch((e: any) => log(`first agent ${name}: memory after conversations not made: ${e?.message ?? e}`))
    const mode = await applyPace(h, who.did)
    try {
      const started = await startRun({ did: who.did, handle: who.handle, via: 'session' }, { agent: name, prompt, via: 'web' }, mode)
      return started.thread
    } catch (e: any) {
      log(`first agent ${name}: first message not sent: ${e?.message ?? e}`)
      return undefined
    }
  }

  /** Why the owner may not make another agent here now, if they may not. The installation owner never hits a limit. */
  function newAgentRefusal(did: string, state: StateView = reads.view(), hostedHere = true) {
    if (did === installOwner(state)) return undefined
    const deletedCount = Object.values(state.deletedAgents ?? {}).filter((a) => a.owner === did).length
    return agentRefusal({ hosted: hostedAgentsOf(state, did).length, total: agentsOf(state, did).length + deletedCount, free: FREE_HOSTED_AGENTS, max: MAX_AGENTS_PER_OWNER, hostedHere, ...(familiarsOf(did, state) ? { familiars: familiarsOf(did, state)! } : {}) })
  }

  /** Writes for Familiars: a seat bought, a checkout read back, the free ones kept at start. */
  const changeBilling = (change: (s: State) => void) => updateState(readState(), change)

  /** What a new Familiar costs this owner, for its card: undefined when it's free (a free one left, an unused seat, or Familiars not paid here). */
  function familiarPrice(did: string): string | undefined {
    return newAgentRefusal(did)?.error === 'FamiliarPlan' ? `$${PLANS.familiar.usd} a month` : undefined
  }

  /**
   * Before making a Familiar that needs paying for: an owner with a live plan gets one more seat, charged now (prorated),
   * and undefined (go ahead); anyone else goes to Stripe Checkout, which comes back to the form with the name kept.
   * Returns where to send them instead, or undefined to make the agent.
   */
  async function familiarSeat(who: { did: string; handle: string }, form: URLSearchParams, first: boolean): Promise<string | undefined> {
    if (newAgentRefusal(who.did)?.error !== 'FamiliarPlan') return undefined
    const stripe = stripeConfig()
    if (!stripe) return undefined
    const page = first ? '/' : '/agents/new'
    const keep = new URLSearchParams([['where', 'new'], ...(['name', 'handle'] as const).flatMap((k) => (form.get(k) ? [[k, form.get(k)!.slice(0, 64)]] : []))])
    const fail = (text: string) => {
      issueNotice(who.did, page, 'error', text)
      return `${page}?${new URLSearchParams([...keep, ['error', text]])}`
    }
    const state = reads.view()
    const live = state.billing?.[who.did]?.familiar
    try {
      if (isActive(live) && live!.id !== 'comp' && live!.status !== 'past_due') {
        const sub = await setSeats(stripe, live!.id, (live!.seats ?? 1) + 1)
        changeBilling((s) => applySubscription(s, sub))
        log(`${who.handle} added an agent account seat (${(live!.seats ?? 1) + 1} now)`)
        return undefined
      }
      if (live?.status === 'past_due') return fail('Your last payment for agent accounts failed. Update your card on Billing first.')
      const origin = 'origin' in signIn ? signIn.origin : ''
      const back = `${page}?${keep}`
      const session = await createSubscriptionCheckout(stripe, {
        did: who.did, handle: who.handle, plan: 'familiar', origin, customer: customerOf(state, who.did),
        back: { success: `${back}&familiar_session={CHECKOUT_SESSION_ID}`, cancel: back },
      })
      log(`${who.handle} started an agent account checkout (${session.id})`)
      return session.url
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e)
      log(`familiar seat for ${who.handle} failed: ${message}`)
      return fail(`Stripe didn't take that: ${message}`.slice(0, 200))
    }
  }

  /**
   * Coming back from an agent account checkout: read the session from Stripe (the webhook may not have come yet) and, when it's
   * theirs and complete, record the plan as the webhook would. Returns a line to show, or undefined.
   */
  async function familiarCheckoutBack(did: string, id: string | null): Promise<string | undefined> {
    const stripe = stripeConfig()
    if (!id || !stripe || !/^cs_[A-Za-z0-9_]+$/.test(id)) return undefined
    try {
      const auth = { authorization: `Bearer ${stripe.secretKey}` }
      const session = (await (await fetch(`https://api.stripe.com/v1/checkout/sessions/${id}`, { headers: auth })).json()) as { client_reference_id?: string; metadata?: { kind?: string }; status?: string; subscription?: unknown }
      if (session?.client_reference_id !== did || session?.metadata?.kind !== 'familiar' || session?.status !== 'complete') return undefined
      const sub = typeof session.subscription === 'string' ? ((await (await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(session.subscription)}`, { headers: auth })).json()) as { id?: string }) : undefined
      changeBilling((s) => {
        applyStripeEvent(s, { type: 'checkout.session.completed', data: { object: session } })
        if (sub?.id) applySubscription(s, sub)
      })
      return 'Your plan is on. Press the button again to make your agent.'
    } catch (e: unknown) {
      log(`familiar checkout ${id}: not read back: ${e instanceof Error ? e.message : String(e)}`)
      return undefined
    }
  }

  /** Where Familiars are paid (Stripe on): the owner's free ones from before, and the seats they pay for now. */
  function familiarsOf(did: string, state: StateView = reads.view()): { free: number; seats: number } | undefined {
    if (!stripeConfig()) return undefined
    const sub = state.billing?.[did]?.familiar
    // Free: the ones kept from before, and the agent accounts a supporter plan includes.
    return { free: (state.owners?.[did]?.freeFamiliars ?? 0) + supportAgentAccounts(state, did), seats: isActive(sub) && sub!.status !== 'past_due' ? (sub!.seats ?? 1) : 0 }
  }

  /**
   * The owner's paused Familiars (src/agent-tier.ts pausedFamiliars): only once a Familiar plan they had has ended. None
   * for owners who never had one, where Familiars aren't paid, or for the installation owner.
   */
  function pausedOf(did: string, state: StateView = reads.view()): string[] {
    if (!stripeConfig() || did === installOwner(state)) return []
    const sub = state.billing?.[did]?.familiar
    const support = state.billing?.[did]?.support
    if (!sub && !support) return []
    return pausedFamiliars(state, did, { free: (state.owners?.[did]?.freeFamiliars ?? 0) + supportAgentAccounts(state, did), seats: isActive(sub) ? (sub!.seats ?? 1) : 0 })
  }

  /** Why this agent can't run now: a Familiar whose plan ended. Checked wherever a run starts. */
  function pausedRefusal(entry: { name: string; owner: string }): string | undefined {
    if (!pausedOf(entry.owner).includes(entry.name)) return undefined
    return `${entry.name} is paused because the plan for its account ended. Start the plan again on Billing to wake it.`
  }

  /** Make an agent for an owner: its account on this PDS, its space under the owner's own DID. The CLI and the Home page both come here. */
  function makeAgent(caller: { did: string; handle?: string }, name: string, model?: { provider: string; model: string }, makeOpts?: { skipRateLimit?: boolean }) {
    if (!makeOpts?.skipRateLimit) {
      const retry = limit('createAgent', caller.did)
      if (retry) {
        const err = new XrpcHttpError(429, 'RateLimitExceeded', `too many requests; try again in ${retry}s`) as XrpcHttpError & { retryAfter?: number }
        err.retryAfter = retry
        return Promise.reject(err)
      }
    }
    // One at a time per owner (their agent count) and per name; different owners' run side by side.
    // createAgent saves the new entry with updateState, so concurrent ones don't overwrite each other.
    return withLock(`agent.create:${caller.did}`, () => withLock(name, async () => {
      const state = readState()
      const own = caller.did === installOwner(state)
      // One agent on this PDS free (src/agent-tier.ts); the cap on all of them guards the PLC directory.
      const refused = newAgentRefusal(caller.did, state)
      if (refused) throw new XrpcHttpError(refused.status, refused.error, refused.message)
      if (Object.hasOwn(state.agents, name) || (state.deletedAgents && Object.hasOwn(state.deletedAgents, name))) {
        throw new XrpcHttpError(409, 'AgentNameTaken', `the agent name "${name}" is taken on this service`)
      }
      let owner: { did: string; handle: string; call: PdsCall } | undefined
      if (!own) {
        if (!protocol) throw new XrpcHttpError(400, 'SignInOff', 'this service has sign-in off, so it cannot create a space as you')
        try {
          owner = { did: caller.did, handle: caller.handle ?? caller.did, call: await protocol.act(caller.did) }
        } catch (e: any) {
          if (e instanceof LoginError) throw new XrpcHttpError(401, 'OwnerSignInRequired', e.message)
          throw e
        }
      }
      let entry
      try {
        const profile = await ownerProfileOf(caller.did)
        const ownerAbout = await newOwnerAbout(caller.did, profile)
        // Every new agent walks their owner through setup (onboardingMemory), then unpins the block;
        // an owner's later agents check whether setup is done first.
        const first = agentsOf(state, caller.did).length === 0
        const onboarding = !own && 'origin' in signIn ? onboardingMemory({ origin: signIn.origin, install: installCommand(signIn.origin), sandboxes: !!sandboxes, first }) : undefined
        entry = await createAgent(state, name, {
          model: model ?? (await defaultModelFor(caller.did, state)),
          owner,
          ...(ownerAbout ? { ownerAbout } : {}),
          ...(onboarding ? { onboarding } : {}),
        })
      } catch (e: any) {
        log(`agent.create ${name} for ${caller.did} failed: ${e?.message ?? e}`)
        throw new XrpcHttpError(400, 'AgentNotCreated', e?.message ?? String(e))
      }
      log(`agent ${entry.name} (${entry.agent.did}) created for ${caller.did} in ${entry.space}`)
      funnelStep('first-agent', caller.did, { detail: entry.name })
      return { name: entry.name, did: entry.agent.did, handle: entry.agent.handle, space: entry.space }
    }))
  }

  /**
   * Run a signed-in owner's own account as an agent (Run this account as an agent): its space under
   * their DID on their PDS, written through their OAuth sign-in, which must carry SELF_AGENT_SCOPE.
   * Returns the agent's name; an account that already runs as one gets that one.
   */
  function makeSelfAgent(caller: { did: string; handle: string; pds?: string }) {
    return withLock(`agent.create:${caller.did}`, async () => {
      const state = readState()
      const existing = Object.values(state.agents).find((a) => a.self && a.agent.did === caller.did)
      if (existing) return existing.name
      if (!protocol?.agent) throw new XrpcHttpError(400, 'SignInOff', 'this service has sign-in off, so it cannot act as your account')
      // The owner's own account: counts toward the cap, never uses up a free agent (src/agent-tier.ts).
      const refused = newAgentRefusal(caller.did, state, false)
      if (refused) throw new XrpcHttpError(refused.status, refused.error, refused.message)
      // Its name is its key here and its space's key on the owner's PDS; the handle stays theirs.
      const base = selfAgentName(caller.handle)
      let name = base
      for (let i = 2; Object.hasOwn(state.agents, name) || Object.hasOwn(state.deletedAgents ?? {}, name); i++) name = `${base.slice(0, 28).replace(/-+$/, '')}-${i}`
      return withLock(name, async () => {
        let entry
        try {
          const session = await protocol!.agent!(caller.did)
          const profile = await ownerProfileOf(caller.did)
          const ownerAbout = await newOwnerAbout(caller.did, profile)
          const first = agentsOf(state, caller.did).length === 0
          const onboarding = 'origin' in signIn ? onboardingMemory({ origin: signIn.origin, install: installCommand(signIn.origin), sandboxes: !!sandboxes, first }) : undefined
          entry = await createSelfAgent(state, name, {
            owner: { did: caller.did, handle: caller.handle },
            session,
            ...(caller.pds ? { pds: caller.pds } : {}),
            model: await defaultModelFor(caller.did, state),
            ...(ownerAbout ? { ownerAbout } : {}),
            ...(onboarding ? { onboarding } : {}),
          })
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e)
          log(`self agent ${name} for ${caller.did} failed: ${message}`)
          if (e instanceof LoginError || e instanceof XrpcHttpError) throw e.status === 401 || e instanceof LoginError ? new XrpcHttpError(401, 'OwnerSignInRequired', message) : e
          throw new XrpcHttpError(400, 'AgentNotCreated', message)
        }
        log(`self agent ${entry.name} (${entry.agent.did}) made for ${caller.handle} in ${entry.space}`)
        funnelStep('first-agent', caller.did, { detail: entry.name })
        return entry.name
      })
    })
  }

  /**
   * An account the owner already has, on any PDS, run as their agent (the link-agent sign-in's end): its space under the
   * owner's DID, written by the agent through its own OAuth sign-in. A first agent gets the welcome's memory Machine and
   * hello. Returns where to go: the chat.
   */
  /**
   * The end of a move-agent sign-in: owner `from` gives agent `name` to the account that just signed in (src/transfer.ts).
   * Both have signed in here: `from` started it while signed in, `who` just finished signing in. Returns where to go.
   */
  async function moveAgentTo(who: { did: string; handle: string }, from: string, name: string): Promise<string> {
    return withLock(name, async () => {
      const state = readState()
      const refused = transferRefusal(state, name, from, who.did)
      if (refused) throw new LoginError(400, refused)
      const fromHandle = state.owners?.[from]?.handle ?? (from === state.owner?.did ? state.owner.handle : from)
      let fromActor: Actor
      try {
        fromActor = await ownerActor(from)
      } catch (e: unknown) {
        throw new LoginError(401, `Sign out and sign in again as ${fromHandle}, then move ${name}. ${e instanceof Error ? e.message : ''}`.trim())
      }
      const toActor = await ownerActor(who.did)
      const agentDid = state.agents[name].agent.did
      // Only a proof the service made in the old space is made again; anything else moves as it is (and counts for nothing).
      const resign = (oldSpace: string, newSpace: string) => (old: Record<string, unknown>, next: Record<string, unknown>, collection: string, rkey: string) => {
        if (!validChatProof(chatProof(recoverySecret, oldSpace, agentDid), collection, rkey, old as { serviceProof?: string })) return next
        const { serviceProof: _old, ...body } = next
        return { ...body, serviceProof: chatProof(recoverySecret, newSpace, agentDid)(collection, rkey, body) }
      }
      // Stop its runs first, so nothing writes to the old space while it's copied.
      for (const r of runs.list()) if (r.agent === name && r.status === 'running') await runs.controls(r.id)?.stop(true)
      const report = await transferAgent(state, name, { from: fromActor, to: { ...toActor, handle: who.handle }, resign })
      workIndex.purge(report.oldSpace)
      stores.delete(name)
      loadedStores.delete(name)
      storeSpaces.delete(name)
      log(`agent ${name} moved from ${from} to ${who.did}: ${JSON.stringify({ agent: report.agentRecords, owner: report.ownerRecords, skipped: report.ownerSkipped, blobs: report.blobs })}`)
      approverActors.delete(from)
      return agentBase(name)
    })
  }

  async function makeLinkedAgent(agent: { did: string; handle: string; pds?: string }, ownerDid: string, prompt?: string): Promise<string> {
    const state = reads.view()
    const ownerHandle = state.owners?.[ownerDid]?.handle ?? (ownerDid === state.owner?.did ? state.owner.handle : ownerDid)
    const existing = Object.values(state.agents).find((a) => a.agent.did === agent.did)
    if (existing) {
      if (existing.owner !== ownerDid) throw new LoginError(403, `${agent.handle} already runs as someone else’s agent.`)
      return agentBase(existing.name)
    }
    if (state.owners?.[agent.did] || agent.did === state.owner?.did) throw new LoginError(400, `${agent.handle} signs in to Languid as an owner. Pick an account that doesn’t.`)
    if (!protocol?.agent) throw new LoginError(400, "this service has sign-in off, so it can't act as another account")
    const name = await withLock(`agent.create:${ownerDid}`, async () => {
      const st = readState()
      // An account they own uses up a free agent only when it lives on this service's PDS (src/agent-tier.ts).
      const refused = newAgentRefusal(ownerDid, st, !!agent.pds && sameHost(agent.pds, st.pds))
      if (refused) throw new LoginError(refused.status, sentence(refused.message).replace(/([^.])$/, '$1.'))
      const base = selfAgentName(agent.handle)
      let n = base
      for (let i = 2; Object.hasOwn(st.agents, n) || Object.hasOwn(st.deletedAgents ?? {}, n); i++) n = `${base.slice(0, 28).replace(/-+$/, '')}-${i}`
      return withLock(n, async () => {
        let ownerCall: PdsCall
        try {
          ownerCall = await protocol!.act(ownerDid)
        } catch (e: unknown) {
          throw new LoginError(401, `Sign out and sign in again as ${ownerHandle}, then add the account. ${e instanceof Error ? e.message : ''}`.trim())
        }
        const session = await protocol!.agent!(agent.did)
        const profile = await ownerProfileOf(ownerDid)
        const ownerAbout = await newOwnerAbout(ownerDid, profile)
        const first = agentsOf(st, ownerDid).length === 0
        const onboarding = 'origin' in signIn ? onboardingMemory({ origin: signIn.origin, install: installCommand(signIn.origin), sandboxes: !!sandboxes, first }) : undefined
        const entry = await createLinkedAgent(st, n, {
          owner: { did: ownerDid, handle: ownerHandle, call: ownerCall },
          agent: { did: agent.did, handle: agent.handle },
          session,
          ...(agent.pds ? { pds: agent.pds } : {}),
          model: await defaultModelFor(ownerDid, st),
          ...(ownerAbout ? { ownerAbout } : {}),
          ...(onboarding ? { onboarding } : {}),
        }).catch((e: unknown) => {
          const message = e instanceof Error ? e.message : String(e)
          log(`linked agent ${n} (${agent.did}) for ${ownerDid} failed: ${message}`)
          // Seen without the host's log: the owner's timeline and /admin/signups, and Error triage (2026-12-08: a
          // tester's scope error showed only in the log, which had rolled over by the time we looked).
          funnelStep('first-agent-failed', ownerDid, { detail: `another account (${agent.handle}): ${failureText(e)}`, when: until('first-agent') })
          ops.event({ level: 'error', kind: 'other', subject: ownerDid, message: `linking ${agent.handle} (${agent.did}) as an agent failed: ${message}`.slice(0, 500) })
          throw new LoginError(400, sentence(message))
        })
        log(`linked agent ${entry.name} (${agent.did}, ${agent.handle}) made for ${ownerDid} in ${entry.space}`)
        funnelStep('first-agent', ownerDid, { detail: entry.name })
        return entry.name
      })
    })
    const first = agentsOf(reads.view(), ownerDid).length === 1
    if (!first && !prompt) return agentBase(name)
    // Its name is the account's own display name, else its handle.
    const display = await protocol.agent(agent.did)
      .then((s) => s.call<{ value?: { displayName?: unknown } }>('com.atproto.repo.getRecord', { params: { repo: agent.did, collection: 'app.bsky.actor.profile', rkey: 'self' } }))
      .then((r) => (typeof r.value?.displayName === 'string' && r.value.displayName.trim() ? r.value.displayName.trim().slice(0, 64) : agent.handle))
      .catch(() => agent.handle)
    const thread = await setupFirstAgent({ did: ownerDid, handle: ownerHandle }, name, display, prompt || firstJobPrompt('hello')!).catch(() => undefined)
    return thread ? `${agentBase(name)}?thread=${encodeURIComponent(thread)}` : agentBase(name)
  }

  /** The calls an owner's agents wait on their yes for, newest first: the Inbox, and the top of Home. */
  /** The signed-in owner's agents, as the Groups pages list them. */
  function groupAgentsOf(owner: string) {
    const state = reads.view()
    return agentsOf(state, owner).map((name) => ({ name, did: state.agents[name].agent.did, handle: state.agents[name].agent.handle, ...(displayNameOf(state.agents[name]) ? { displayName: displayNameOf(state.agents[name]) } : {}) }))
  }

  /** Invites waiting for the owner's agents, for the Inbox: pointers from the index, the message and what the role offers read from the group's host. */
  async function ownerInvites(owner: string): Promise<InviteCard[]> {
    if (!groupsEnabled().on) return []
    const out: InviteCard[] = []
    for (const agent of groupAgentsOf(owner)) {
      for (const inv of Object.values(groups.index.of(agent.did).invites)) {
        const [message, view] = await Promise.all([groups.inviteMessage(agent.name, inv.group).catch(() => undefined), groups.preview(agent.name, inv.group).catch(() => undefined)])
        out.push({ agent, group: inv.group, handle: inv.handle, ...(inv.displayName ? { displayName: inv.displayName } : {}), ...(message ? { message } : {}), ...(view ? { roles: view.roles, spaces: view.spaces } : {}), createdAt: inv.createdAt })
      }
    }
    return out
  }

  /**
   * Approvals for record writes with their card (src/record-card.ts): the posts they point at read from Bluesky first, and
   * a lexicon's description for a collection without words of its own. Waits at most a couple of seconds for either.
   */
  async function withRecordCards<T extends { tool: string; arguments: string }>(list: T[], who: (a: T) => { who: string; handle?: string }): Promise<(T & { record?: CardNode })[]> {
    const writes = list.map((a) => recordWrite(a.tool, a.arguments))
    const batches = list.map((a) => ACCOUNT_WRITE_TOOLS.has(a.tool))
    if (!writes.some(Boolean) && !batches.some(Boolean)) return list
    const urls = [...new Set(writes.flatMap(postsToRead))]
    const posts = new Map<string, PostEmbed>()
    const timeout = <V,>(p: Promise<V>) => Promise.race([p, new Promise<undefined>((r) => setTimeout(r, 2500))])
    await Promise.all([
      ...urls.map(async (u) => {
        const p = await timeout(postEmbeds.get(u))
        if (p) posts.set(u, p)
      }),
      ...[...new Set(writes.flatMap((w) => (w ? [w.collection] : [])))].map((c) => learnLexicon(c, (nsid) => lexiconDoc(nsid, reads.view().pds, AbortSignal.timeout(5000)))),
    ])
    return list.map((a, i) => {
      if (!writes[i] && !batches[i]) return a
      const record = recordCard({ ...who(a), tool: a.tool, argumentsJson: a.arguments, posts })
      return record ? { ...a, record } : a
    })
  }

  /** Who a card's question names (agentAskLabel): the handle for the owner's own account, else the agent's name. */
  function askerOf(h: Harness, did: string): { who: string; handle?: string } {
    return { who: agentAskLabel({ name: h.entry.name, displayName: displayNameOf(h.entry), handle: h.entry.agent.handle, you: isOwnAccountAgent(h.entry.agent.did, did) }), handle: h.entry.agent.handle }
  }

  async function ownerApprovals(did: string): Promise<PendingApproval[]> {
    const state = reads.view()
    const items: PendingApproval[] = []
    for (const name of agentsOf(state, did)) {
      try {
        const h = await store(name, did)
        for (const r of pendingRequests(h)) {
          items.push({
            uri: r.uri,
            agent: name,
            agentName: displayNameOf(state.agents[name]),
            ...(isOwnAccountAgent(state.agents[name].agent.did, did) ? { askName: state.agents[name].agent.handle } : {}),
            thread: r.value.thread,
            threadTitle: h.threadName(r.value.thread),
            ...(r.value.machine ? { machine: { rkey: r.value.machine.uri.slice(r.value.machine.uri.lastIndexOf('/') + 1), name: h.recordsOf<Machine>(NSID.machine).find((m) => m.uri === r.value.machine!.uri)?.value.name } } : {}),
            tool: r.value.method ?? r.value.tool,
            arguments: r.value.arguments,
            ...(r.value.computer ? { computer: r.value.computer } : {}),
            ...(r.value.always ? { always: r.value.always } : {}),
            ...(r.value.mcp ? { mcp: r.value.mcp } : {}),
            ...(r.value.elicitation ? { elicitation: r.value.elicitation } : {}),
            createdAt: r.value.createdAt,
          })
        }
      } catch (e: any) {
        log(`approvals: ${name}'s not read: ${e?.message ?? e}`)
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  const SETUP_HIDDEN_COOKIE = 'languid_setup_hidden'

  /** The owner's computers, online first: Home lists them, and one is setup's first step. */
  function ownerComputers(state: StateView, did: string): HomeView['computers'] {
    return Object.entries(state.runners)
      .filter(([key]) => runnerOwner(state, key) === did)
      .map(([key, r]) => ({ name: r.name, online: hub.online(key) }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  }
  /** The owner's connected tools: Home lists them, and any one is setup's second step. */
  function ownerTools(state: StateView, did: string): HomeView['tools'] {
    const models = [chatgpt.has(did, CODEX) ? 'ChatGPT plan' : '', chatgpt.has(did, XAI) ? 'Grok plan' : '', claude.has(did) ? 'Claude' : '', openrouter.has(did) ? 'OpenRouter' : '', gemini.has(did) ? 'Gemini' : '', vertex.has(did) ? 'Vertex AI' : '', ...customEndpoints.list(did).map((e) => e.name)].filter(Boolean)
    const mcp = Object.values(state.sessions ?? {}).some((x) => x.did === did && (x.kind === 'mcp' || x.kind === 'mcp-refresh'))
    return { mcp, discord: discord.list(did).length > 0, telegram: telegram.list(did).some((b) => b.linked), models }
  }
  /**
   * The setup step the Settings sub-nav links to: Home's next step (src/home-page.ts nextSetupStep), from the same facts, so
   * the two can't disagree. None once both are done, or once the owner hid setup on Home.
   */
  function sidebarSetupStep(state: StateView, did: string, cookies: string | undefined): SetupStep | undefined {
    if (cookie(cookies, SETUP_HIDDEN_COOKIE) !== undefined) return undefined
    try {
      return nextSetupStep(setupSteps({ computers: ownerComputers(state, did), tools: ownerTools(state, did) }), aboutAnswers(ownerProfiles.get(did))?.tech === 'plain')
    } catch {
      return undefined
    }
  }

  /**
   * Home (src/home-page.ts) for an owner with agents, about one agent: the one the sidebar shows (the last one opened, else
   * the most recently active). Agents come back most recently active first.
   */
  /**
   * Home's three suggestions for an agent (src/home-suggest.ts): the ones the house model wrote today, else static ones.
   * Once a day per agent (in the owner's time zone) the model is asked in the background, from the agent's memory and
   * recent thread titles; the answer is kept in memory only, so a restart asks again.
   */
  const homeSuggestionCache = new Map<string, { day: string; items?: Suggestion[]; asking?: boolean }>()
  function homeSuggestions(h: Harness, did: string, zone: string, now: number): Suggestion[] {
    const name = displayNameOf(h.entry)
    const threads = h.threadList()
    const first = threads[0]
    const age = first ? ago(first.updatedAt, now) : ''
    const answers = aboutAnswers(ownerProfiles.get(did))
    // The owner's own account with no display name goes unnamed, as in Home's box.
    const unnamed = h.entry.agent.did === did && !h.entry.displayName?.trim()
    const fallback = staticSuggestions({ name: unnamed ? '' : name, ...(answers?.goal ? { goal: answers.goal } : {}), ...(first ? { latest: { rkey: first.rkey, name: first.name, ago: age === 'now' ? 'just now' : /^\d/.test(age) ? `${age} ago` : age } } : {}) })
    let day = new Date(now).toISOString().slice(0, 10)
    try { day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(now)) } catch {}
    // Turned off: the fixed ideas, with no request to a model.
    if (reads.preferences(did)?.homeIdeas === false) return fallback
    const key = `${did}\0${h.entry.name}`
    const cached = homeSuggestionCache.get(key)
    if (cached?.day === day) return settle(cached.items, fallback)
    if (homeSuggestionCache.size > 5_000) homeSuggestionCache.clear()
    homeSuggestionCache.set(key, { day, asking: true })
    const memory = [...h.blocks.values()]
      .map((b) => `${b.value.label}: ${b.value.value}`)
      .join('\n')
    const owner = ownerProfiles.get(did)
    void withSource('home', () => writeSuggestions(h.models, { agent: name, memory, titles: threads.slice(0, 12).map((t) => t.name), ...(owner && aboutAnswers(owner) ? { owner: ownerProfileMemory(owner) } : {}) }))
      .then((items) => homeSuggestionCache.set(key, { day, ...(items ? { items } : {}) }))
      .catch(() => homeSuggestionCache.set(key, { day }))
    return fallback
  }

  async function homeView(req: http.IncomingMessage, did: string, handle: string, names: string[], origin: string): Promise<{ view: HomeView; order: string[]; agent: string }> {
    const state = reads.view()
    // Their answers (Getting to know you) shape the suggestions and setup: read them into the cache first.
    await ownerProfileOf(did).catch(() => undefined)
    const now = Date.now()
    const latest = new Map<string, string>()
    for (const name of names) {
      try {
        const h = await store(name, did)
        const first = h.threadList()[0]
        if (first) latest.set(name, first.updatedAt)
      } catch (e: any) {
        log(`home: ${name} not read: ${e?.message ?? e}`)
      }
    }
    const order = [...names].sort((a, b) => (latest.get(b) ?? '').localeCompare(latest.get(a) ?? ''))
    const remembered = cookie(req.headers.cookie, AGENT_COOKIE)
    const agent = remembered && names.includes(remembered) ? remembered : order[0]
    // The owner's time of day, from the zone their browser told us (the same cookie Machines read).
    const cookieZone = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    let zone = 'UTC'
    try { if (cookieZone && validZone(decodeURIComponent(cookieZone))) zone = decodeURIComponent(cookieZone) } catch {}
    let suggestions: Suggestion[] = []
    let picker: ModelPickerView | undefined
    let approval: HomeView['approval']
    let activity: HomeView['log']
    try {
      const h = await store(agent, did)
      suggestions = homeSuggestions(h, did, zone, now)
      // What the agent did lately: the threads they worked in, by their run records, and the runs going on now.
      try {
        const placeholder = /^(run|thread|chat) \d{4}-\d\d-\d\dT/
        const routines = new Map(h.recordsOf<Machine>(NSID.machine).map((m) => [m.rkey, m.value.name]))
        activity = homeLog(h.runRecords().slice(0, 400).map((r) => r.value), {
          agent,
          active: runs.active(agent).map((c) => c.thread),
          title: (thread) => {
            const name = h.threadName(thread)
            return name && !placeholder.test(name) ? name : undefined
          },
          routine: (rkey) => routines.get(rkey),
          zone,
          now,
        })
      } catch (e) {
        log(`home: ${agent}'s log not read: ${e instanceof Error ? e.message : e}`)
      }
      // The picker under Home's box is the chat's: the same models (tuned ones too) and the same choices around them.
      const available = await offeredTo(did, agent, await keepRunnable(h, did).catch(() => []))
      let reasoning: ModelPickerView['reasoning']
      try {
        reasoning = h.reasoning()
      } catch {
        reasoning = 'off'
      }
      picker = {
        model: `${h.config.provider}/${h.config.model}`,
        reasoning,
        models: available.map(pickerModel(did)),
        favoriteModels: canonicalModelIds(state.preferences?.[did]?.favoriteModels),
        recentModels: canonicalModelIds(state.preferences?.[did]?.recentModels),
        houseModels: houseModels(),
      }
      approval = permissionsOf(h)
    } catch (e: any) {
      log(`home: ${agent} not read: ${e?.message ?? e}`)
    }
    const computers = ownerComputers(state, did)
    const pending = await ownerApprovals(did)
    return {
      order,
      agent,
      view: {
        os: osOf(req.headers['user-agent']),
        install: { sh: installCommand(computersOrigin()), ps1: installCommandWindows(computersOrigin()) },
        mcpUrl: `${origin}/mcp`,
        computers,
        tools: ownerTools(state, did),
        waiting: pending.length,
        needs: groupApprovals(pending).map(({ item: a, uris }): HomeNeed => {
          const who = a.askName ?? a.agentName
          let title = callIntention(a.arguments) ?? `${who} would like to run ${a.mcp?.tool ?? a.tool}`
          let simple = true
          if (a.elicitation) (title = `${a.mcp?.where ?? a.tool} has a question`), (simple = false)
          else if (a.tool === MESSAGE_METHOD) {
            let m: { from?: string; handle?: string } = {}
            try {
              m = JSON.parse(a.arguments)
            } catch {
              // Not JSON: Someone.
            }
            title = `${m.handle ? `@${m.handle}` : (m.from ?? 'Someone')} wants to talk to ${who}`
            simple = false
          } else if (isFixProposal(a.tool, a.arguments)) (title = `A change to ${a.agentName}’s instructions`), (simple = false)
          else if (a.tool === REQUEST_SCOPES || CHANGE_CARD_TOOLS.has(a.tool)) simple = false
          const base = agentBase(a.agent)
          return {
            uris,
            agent: a.agent,
            title,
            sub: a.machine ? `${a.agentName} · ${a.machine.name || 'Routine'}` : `${a.agentName} · ${a.threadTitle || 'Untitled thread'}`,
            href: a.machine ? `${base}/routines/${encodeURIComponent(a.machine.rkey)}` : `${base}?thread=${encodeURIComponent(a.thread)}`,
            simple,
          }
        }),
        ...(activity ? { log: activity } : {}),
        greeting: `${partOfDay(now, zone)}, ${ownerName(handle)}`,
        suggestions,
        ...(picker ? { picker } : {}),
        ...(approval ? { approval } : {}),
        ...(aboutAnswers(ownerProfiles.get(did))?.tech === 'plain' ? { plain: true } : {}),
        setupHidden: cookie(req.headers.cookie, SETUP_HIDDEN_COOKIE) !== undefined,
        now,
      },
    }
  }

  /** POST `/home`: Home's composer (a new thread with a message, then its chat) and hiding the setup card. */
  async function homePost(req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const go = (location: string, extra: Record<string, string> = {}) => {
      res.writeHead(303, { location, 'cache-control': 'no-store', ...extra })
      res.end()
    }
    if (!who) return go('/')
    if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
    const form = new URLSearchParams(await readText(req, 64 * 1024))
    if (form.get('action') === 'hide-setup') {
      const secure = 'origin' in signIn && signIn.origin.startsWith('https:')
      return go('/', { 'set-cookie': `${SETUP_HIDDEN_COOKIE}=1; Path=/; Max-Age=${365 * 86400}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}` })
    }
    if (form.get('action') !== 'send') return go('/')
    const fail = (text: string) => {
      issueNotice(who.did, '/home', 'error', text)
      go(`/?senderror=${encodeURIComponent(text)}`)
    }
    const agent = form.get('agent') ?? ''
    const known = reads.agent(agent)
    if (!known || known.owner !== who.did) return fail('No such agent.')
    const text = (form.get('text') ?? '').trim()
    if (!text) return fail('Write a message first.')
    const modelRetry = limit('model', who.did)
    if (modelRetry) return tooMany(res, modelRetry)
    try {
      // The agent's own Permissions mode, as the chat would send it.
      const mode = permissionsOf(await store(agent, who.did))
      const started = await startRun({ did: who.did, handle: who.handle, via: 'session' }, { agent, prompt: text, via: 'web' }, mode)
      log(`home: ${who.handle} -> ${agent} (run ${started.run})`)
      return go(`${agentBase(agent)}?thread=${encodeURIComponent(started.thread)}`)
    } catch (e: any) {
      if (!(e instanceof XrpcHttpError)) log(`home send to ${agent} failed: ${e?.stack ?? e}`)
      return fail(sentence(e?.message ?? 'That failed. Try again.'))
    }
  }

  /** `/`: the landing page, or the signed-in page for a browser with a session. */
  async function frontPage(req: http.IncomingMessage, res: http.ServerResponse) {
    // Sign-in is tied to one origin (the OAuth client and the Origin checks). A browser on another
    // name is sent there when that's safe: on loopback (localhost:<port> to 127.0.0.1), and from
    // www.<origin host>. Anywhere else (a tailnet address, or behind a proxy that rewrites Host, where
    // a redirect could loop) the page links to the origin instead of showing the form.
    // A self-hosted install's LAN address (lanOrigin) serves these pages too; there a sign-in link signs people in.
    const lan = lanOrigin()
    if ('origin' in signIn && req.headers.host !== new URL(signIn.origin).host && !(lan && req.headers.host === new URL(lan).host)) {
      const originHost = new URL(signIn.origin).host
      const loopback = 'loopback' in where && where.loopback
      if (loopback || req.headers.host === `www.${originHost}`) {
        res.writeHead(loopback ? 302 : 301, { location: `${signIn.origin}/`, 'cache-control': 'no-store' })
        return res.end()
      }
      return writePage(req, res, landingPage({ elsewhere: signIn.origin }))
    }
    const who = webSession(req.headers.cookie)
    // atproto sign-in can't finish on a plain LAN address: a link from the server signs people in there.
    if (!who && lan && 'origin' in signIn && req.headers.host === new URL(lan).host && lan !== signIn.origin) {
      return writePage(req, res, simplePage(200, 'Sign in', `<p>On the computer that runs Languid, run this, then open the link it prints:</p><pre><code>docker exec languid languid admin sign-in-link</code></pre><p>An admin adds their handle at the end. Or open <a href="${esc(signIn.origin)}/">${esc(signIn.origin)}</a> on that computer.</p>`, { 'cache-control': 'no-store' }))
    }
    // "Add another account" from the account menu: the sign-in form, while this one stays signed in.
    if (who && 'origin' in signIn && new URL(req.url ?? '/', 'http://x').searchParams.has('add')) return writePage(req, res, landingPage(signIn, { add: true }))
    if (who && 'origin' in signIn) {
      const state = reads.view()
      const query = new URL(req.url ?? '/', 'http://x').searchParams
      const consume = req.method === 'GET'
      const deleted = takeNotice(who.did, '/', 'deleted', query.get('deleted')?.slice(0, 80), consume)
      const failed = takeNotice(who.did, '/', 'error', query.get('error')?.slice(0, 200), consume)
      const names = agentsOf(state, who.did)
      // Getting to know you (/about) is never on the way in (Cameron, 2026-12-01: "a super intimidating first page to get
      // after signing in"): it's in Settings, About you.
      // No agent yet: only the welcome page, full screen: name the agent, then straight into its first chat.
      if (!names.length) {
        // No credit and no model connection (open sign-in): buy credit or connect a model first.
        if (await needsCreditOrModel(who.did, state)) {
          // A connection in progress, in the card (connect=…): a plan's device code, Claude's key field, OpenRouter's sign-in.
          const openrouterOn = !!('origin' in signIn ? signIn.origin : opts.url)
          const asked = query.get('connect')
          const connecting: CreditConnecting | undefined =
            asked === 'chatgpt' || asked === 'grok' ? { provider: asked, ...(await chatgpt.status(who.did, asked === 'grok' ? XAI : CODEX)) }
            : asked === 'claude' || (asked === 'openrouter' && openrouterOn) ? { provider: asked }
            : undefined
          return writePage(req, res, welcomePage({ name: '', creditStep: true, openrouter: openrouterOn, ...(connecting ? { connecting } : {}), ...(failed ? { error: failed } : {}) }))
        }
        const rawJob = query.get('job')
        const job = isFirstJob(rawJob) ? rawJob : undefined
        // An older "Something else" link's text, sent as the first message.
        const task = job === 'other' ? (query.get('task') ?? '').slice(0, FIRST_TASK_MAX) || undefined : undefined
        const rawWhere = query.get('where')
        const where = isAgentHome(rawWhere) ? rawWhere : undefined
        // Only another account they own carries a handle: a hosted name never rides along with it.
        const account = where === 'existing' ? (query.get('account') ?? '').trim().replace(/^@/, '').slice(0, 253) : ''
        const linkOffer = !!protocol?.agent
        const suggestions = await suggestedNames(state)
        // The name starts filled in with a free one, so Start works with no typing.
        const name = (query.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 64) || suggestions[0] || ''
        const handle = handleFromName(query.get('handle') || name)
        const domain = await ownerDomain().catch(() => '')
        if (req.method === 'GET') funnelStep('first-agent-form-opened', who.did, { when: until('first-agent') })
        const paid = await familiarCheckoutBack(who.did, query.get('familiar_session'))
        return writePage(req, res, welcomePage({
          ...(familiarPrice(who.did) ? { familiarPrice: familiarPrice(who.did)! } : {}),
          ...(paid ? { notice: paid } : {}),
          name, handle, domain, suggestions, linkOffer,
          ...(where ? { where } : {}),
          ...(account ? { account } : {}),
          ...(job ? { job } : {}),
          ...(task ? { task } : {}),
          ...(failed ? { error: failed } : {}),
          ...(deleted ? { notice: `Deleted ${deleted}. Its account can be restored for ${DELETE_GRACE_DAYS} days; ask the Languid maintainer.` } : {}),
          ...(selfAgentOffer(who) ? { selfHandle: who.handle } : {}),
        }))
      }
      // The onboarding step: until they say what they use Languid for (or skip it), and whenever they come back to it.
      // What they use Languid for is asked in About you (/profile), never on Home: a card here broke the centered column.
      const sendError = takeNotice(who.did, '/home', 'error', query.get('senderror')?.slice(0, 200), consume)
      const home = await homeView(req, who.did, who.handle, names, signIn.origin)
      // What an answer from Home's waiting list (posted to the Inbox, sent back here) did.
      const done = takeNotice(who.did, '/', 'done', query.get('done')?.slice(0, 200), consume)
      return writePage(req, res, accountPage({
        home: home.view, homeAgent: home.agent, showSetup: query.get('setup') === 'show', ...(sendError ? { sendError } : {}), ...(query.get('draft') ? { draft: query.get('draft')!.slice(0, 2000) } : {}),
        ...(done && !deleted ? { notice: done } : {}),
        handle: who.handle, did: who.did, agents: home.order,
        ...(deleted ? { notice: `Deleted ${deleted}. Its account can be restored for ${DELETE_GRACE_DAYS} days; ask the Languid maintainer.` } : {}),
        ...(failed ? { error: failed } : {}),
        // The owner's own account with no display name of its own goes unnamed on Home ("What should we work on?").
        displayNames: Object.fromEntries(names.map((n) => [n, isOwnAccountAgent(state.agents[n].agent.did, who.did) && !state.agents[n].displayName?.trim() ? '' : displayNameOf(state.agents[n])])),
      }))
    }
    const landingQuery = req.method === 'GET' ? new URL(req.url ?? '/', 'http://x').searchParams : undefined
    const note = landingQuery?.get('signin') === 'cancelled' ? 'Sign-in cancelled.' : landingQuery?.get('reset') === 'done' ? 'Password changed. Sign in with your new password.' : undefined
    // From /plans: back there once signed in.
    const next = returnPath(landingQuery?.get('next'))
    const page = landingPage(signIn, { ...(note ? { note } : {}), ...(next?.startsWith('/plans') ? { next } : {}) })
    // Signed out, the front page is the same for everyone at one URL: cacheable at the edge like the docs (a Cloudflare
    // cache rule for / without any languid_ cookie), and revalidated by ETag.
    if (req.method === 'GET' && signedOut(req) && !req.headers.authorization && edgeCached(req, res, page)) return
    writePage(req, res, page)
  }

  /** Messages the chat page shows of a thread, at most. */
  const CHAT_ITEMS_SHOWN = 200

  /** A task's result message (deliverTask), as the chat page shows it: how it ended, and its reply. */
  function taskResult(h: Harness, thread: string, text: string): NonNullable<Extract<ChatItem, { role: 'user' }>['task']> {
    const [head = '', ...rest] = text.split('\n\n')
    const body = rest.filter((p) => !/^Task thread: [a-z0-9]+$/.test(p.trim())).join('\n\n')
    const outcome = /\) finished\./.test(head) ? 'finished' : /was stopped/.test(head) ? 'stopped' : 'failed'
    const title = h.threads.find((t) => t.rkey === thread)?.value.title ?? /\("(.*)"\)/.exec(head)?.[1] ?? thread
    const why = outcome === 'failed' ? /failed: (.*?)\.(?: This is what| ?$)/.exec(head)?.[1] : undefined
    return { thread, title, outcome, reply: body, ...(why ? { why } : {}) }
  }

  /** A thread's messages as the chat page shows them, with each assistant turn's tool calls and results. */
  /**
   * A thread as apps draw it (ai.languid.thread.getItems, src/app-view.ts): a routine's start is its name and goal,
   * not the prompt the agent got; the agent's tool calls fold into a count on the reply that follows them.
   */
  function appItems(h: Harness, thread: string, viewer: string): { items: AppItem[]; hidden: number } {
    // This thread's calls by message, each with its result: one pass over each.
    const mine = new Set<string>()
    for (const m of h.messages) if (m.value.thread === thread && m.value.role !== 'user') mine.add(m.rkey)
    const calls = new Map<string, AppStep[]>()
    const resultOf = new Map<string, Harness['results'][number]>()
    for (const r of h.results) if (!resultOf.has(r.value.call)) resultOf.set(r.value.call, r)
    for (const c of [...h.calls].filter((c) => mine.has(c.value.message)).sort((a, b) => a.value.index - b.value.index)) {
      const r = resultOf.get(c.rkey)
      const list = calls.get(c.value.message) ?? []
      list.push(appStep(c.value.tool, c.value.argumentsJson, r?.value.computer ?? c.value.assignedComputer, r ? { output: r.value.output, isError: r.value.isError } : undefined))
      calls.set(c.value.message, list)
    }
    const wakeups = new Map(h.recordsOf<Wakeup>(NSID.wakeup).map((w) => [w.uri, w]))
    const machines = new Map(h.recordsOf<Machine>(NSID.machine).map((m) => [m.uri, m]))
    const all: AppItem[] = []
    let steps: AppStep[] = []
    let last = ''
    for (const m of h.messages) {
      if (m.value.thread !== thread) continue
      const text = m.value.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim()
      const at = m.value.createdAt
      last = at
      if (m.value.role === 'user') {
        const w = m.value.wakeup ? wakeups.get(m.value.wakeup.uri) : undefined
        const machine = w ? machines.get(w.value.source.uri) : undefined
        if (w) all.push({ kind: 'routine', name: machine?.value.name || 'Routine', goal: w.value.prompt, at })
        else if (m.value.task) {
          const t = taskResult(h, m.value.task, text)
          all.push({ kind: 'task', title: t.title, outcome: t.outcome, reply: t.reply, at })
        } else {
          const images = m.value.parts.filter((p) => p.type === 'image').length
          all.push({ kind: 'you', text, at, ...(images ? { images } : {}), ...(m.value.author === viewer ? {} : { from: h.handles.get(m.value.author) ?? m.value.author }) })
        }
        steps = []
        continue
      }
      // A message's words come before its own tool calls, so those count toward what it says next.
      const error = m.value.stopReason === 'aborted' ? 'stopped' : m.value.stopReason === 'error' ? (m.value.errorMessage ?? 'the model call failed') : undefined
      if (text || error) {
        all.push({ kind: 'reply', text, at, steps: steps.length, calls: steps, ...(error ? { error } : {}) })
        steps = []
      }
      steps.push(...(calls.get(m.rkey) ?? []))
    }
    // Steps after the last thing it said (a run that ended on a tool call): a reply with no words.
    if (steps.length) all.push({ kind: 'reply', text: '', at: last, steps: steps.length, calls: steps })
    const hidden = Math.max(0, all.length - CHAT_ITEMS_SHOWN)
    return { items: all.slice(hidden), hidden }
  }

  function chatItems(h: Harness, thread: string, viewer: string): { items: ChatItem[]; hidden: number } {
    const all: ChatItem[] = []
    // This thread's calls by message, and their results by call: one pass over each, not one per message and call.
    const mine = new Set<string>()
    for (const m of h.messages) if (m.value.thread === thread && m.value.role !== 'user') mine.add(m.rkey)
    const callsOf = new Map<string, Harness['calls']>()
    for (const c of h.calls) {
      if (!mine.has(c.value.message)) continue
      const list = callsOf.get(c.value.message)
      if (list) list.push(c)
      else callsOf.set(c.value.message, [c])
    }
    const wanted = new Set<string>()
    for (const list of callsOf.values()) for (const c of list) wanted.add(c.rkey)
    const resultOf = new Map<string, Harness['results'][number]>()
    // The first result for a call wins, as find() did.
    for (const r of h.results) if (wanted.has(r.value.call) && !resultOf.has(r.value.call)) resultOf.set(r.value.call, r)
    for (const m of h.messages) {
      if (m.value.thread !== thread) continue
      const text = m.value.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim()
      if (m.value.role === 'user') {
        const from = m.value.author === viewer ? undefined : (h.handles.get(m.value.author) ?? m.value.author)
        const images = m.value.parts.flatMap((p) => {
          const id = p.type === 'image' ? AgentStore.imageId(p) : undefined
          return id ? [`${agentBase(h.entry.name)}/images/${id}`] : []
        })
        const task = m.value.task ? taskResult(h, m.value.task, text) : undefined
        const channel = task ? undefined : channelPost(text, m.value.via)
        all.push({ role: 'user', text, at: m.value.createdAt, ...(from ? { from } : {}), ...(images.length ? { images } : {}), ...(task ? { task } : {}), ...(channel ? { channel } : {}) })
        continue
      }
      const calls = [...(callsOf.get(m.rkey) ?? [])]
        .sort((a, b) => a.value.index - b.value.index)
        .map((c) => {
          const r = resultOf.get(c.rkey)
          return {
            id: c.value.callId,
            tool: c.value.tool,
            arguments: c.value.argumentsJson,
            computer: r?.value.computer ?? c.value.assignedComputer,
            ...(r ? { output: r.value.output, isError: r.value.isError } : {}),
          }
        })
      const error = m.value.stopReason === 'aborted' ? 'stopped' : m.value.stopReason === 'error' ? (m.value.errorMessage ?? 'the model call failed') : undefined
      all.push({ role: 'assistant', text, at: m.value.createdAt, calls, ...(text ? { rkey: m.rkey } : {}), ...(error ? { error } : {}) })
    }
    const hidden = Math.max(0, all.length - CHAT_ITEMS_SHOWN)
    return { items: all.slice(hidden), hidden }
  }

  /**
   * The chat: `/agents/<name>` (the page), and the calls its script makes, all authenticated by the
   * browser's session cookie, never a bearer token. Calls that change anything must come from this
   * service's own pages (the Origin header) and be JSON, which a cross-site form can't send; the
   * cookie is SameSite=Lax as well. Paths under /agents/<name>:
   *   POST send {text, thread?, computer?, approval?}
   *                                         start a run (a new thread without one); approval is
   *                                         "ask" (default) or "allow"
   *   POST resume {thread, computer?, approval?}
   *                                         pick up a thread a restart cut off (resumeRun)
   *   POST threads/rename {thread, title}   name a thread
   *   POST threads/archive {thread, archived}
   *                                         archive a thread, or bring it back
   *   POST threads/delete {thread}          delete an archived thread
   *   GET  threads/search?q=                threads whose name or messages match, for the switcher
   *   GET  runs/<id>?since=n                its events, as agent.getRun
   *   POST runs/<id>/mode {approval}       ask or allow for the rest of the run; allow answers yes to what waits
   *   POST runs/<id>/approve {id, approved, always?}
   *                                         answer an approval; always saves "always allow this
   *                                         tool on this computer" for the agent
   *   POST approvals/revoke {computer, tool} remove an always-allow rule
   *   POST runs/<id>/stop                   stop it
   */
  async function chatRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, send: (status: number, body: unknown) => void, ip: string) {
    const parts = url.pathname.split('/').slice(2)
    let name: string
    try {
      name = decodeURIComponent(parts[0] ?? '')
    } catch {
      name = ''
    }
    const rest = parts.slice(1)
    const isPage = rest.length === 0 && (req.method === 'GET' || req.method === 'HEAD')
    const who = logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    // Without a session, limited per address; a signed-in browser's pages and calls (it polls a run
    // twice a second) per owner, like XRPC calls.
    if (!who) {
      const retry = limit('pages', ip)
      if (retry) return isPage ? writePage(req, res, withRetry(simplePage(429, 'Slow down', `<p>Too many requests from this address. Try again in ${retry} seconds.</p>`), retry)) : tooMany(res, retry)
    }
    if (!who) {
      if (isPage) {
        return seeOther(res, '/')
      }
      return send(401, { error: 'AuthRequired', message: 'sign in again: your browser session has ended' })
    }
    const caller: Caller = { did: who.did, handle: who.handle, via: 'session' }
    const ownerRetry = limit('owner', caller.did)
    if (ownerRetry) return tooMany(res, ownerRetry)
    try {
      // The page was made for another account (a sign-in in another tab since): say who's signed in now.
      const viewer = req.headers['x-languid-viewer']
      if (!isPage && typeof viewer === 'string' && viewer && viewer !== caller.did) throw new XrpcHttpError(409, 'AccountChanged', `you're signed in as ${caller.handle} now`)
      if (isPage) return writePage(req, res, await chatView(name, caller, url, zoneOf(req)))
      if (req.method === 'POST') {
        if (!logins!.sameOrigin(req.headers.origin)) throw new XrpcHttpError(403, 'Forbidden', "this request didn't come from this service's own page")
        if (!/^application\/json(;|$)/i.test(req.headers['content-type'] ?? '')) throw invalid('send JSON')
      }
      const own = () => {
        const known = reads.agent(name)
        if (!known || known.owner !== caller.did) throw new XrpcHttpError(404, 'AgentNotFound', `no agent named "${name}"`)
      }
      // The chat page, idle, waits for tasks started in its thread: how many are left, and the run a result woke.
      if (req.method === 'GET' && rest.length === 1 && rest[0] === 'tasks') {
        own()
        const th = url.searchParams.get('thread') ?? ''
        const pending = (reads.view().tasks ?? []).filter((t) => t.agent === name && t.parent === th).length
        const live = runs.activeFor(name, th)
        return send(200, { pending, run: live?.id ?? '' })
      }
      // A bsky.app post link on its own line in a reply, drawn as the post (src/bsky-embed.ts).
      if (req.method === 'GET' && rest.length === 1 && rest[0] === 'bsky-post') {
        own()
        const post = await postEmbeds.get((url.searchParams.get('url') ?? '').slice(0, 400))
        return post ? send(200, post) : send(404, { error: 'NotFound', message: 'no such Bluesky post' })
      }
      // A Web Tile's at:// URI on its own line in a reply, run by the chat from its files (src/tiles.ts).
      if (req.method === 'GET' && rest.length === 1 && rest[0] === 'tile') {
        own()
        const tile = await tileReader.get((url.searchParams.get('uri') ?? '').slice(0, 800))
        return tile ? send(200, tile) : send(404, { error: 'NotFound', message: 'no such tile' })
      }
      // The model menu's rows behind Show all, which the chat page leaves out (web.ts modelMenuRest).
      if (req.method === 'GET' && rest.length === 1 && rest[0] === 'model-rows') {
        own()
        const h = await store(name, caller.did)
        const available = await offeredTo(caller.did, name, await availableOnce(caller.did))
        const prefs = reads.view().preferences?.[caller.did]
        const asked = (url.searchParams.get('model') ?? '').slice(0, 512)
        return send(200, {
          groups: modelMenuRest({
            model: asked.includes('/') ? asked : `${h.config.provider}/${h.config.model}`,
            models: available.map(pickerModel(caller.did)),
            favoriteModels: canonicalModelIds(prefs?.favoriteModels),
            houseModels: houseModels(),
          }),
        })
      }
      // The thread switcher: this agent's threads whose name or messages match q (recent ones for an empty q).
      if (req.method === 'GET' && rest.length === 2 && rest[0] === 'threads' && rest[1] === 'search') {
        own()
        const q = (url.searchParams.get('q') ?? '').slice(0, 200)
        const h = await store(name, caller.did)
        const threads = (await h.searchAllThreads(q)).map((t) => ({ thread: t.rkey, name: t.name, updatedAt: t.updatedAt, archived: t.archived, excerpt: t.excerpt }))
        return send(200, { threads })
      }
      // An image sent in one of this agent's threads, by its blob CID (or an older image's sha256).
      if (req.method === 'GET' && rest.length === 2 && rest[0] === 'images') {
        own()
        const id = rest[1]
        const h = await store(name, caller.did)
        let part: Extract<MessagePart, { type: 'image' }> | undefined
        for (const m of h.messages) {
          part = m.value.parts.find((p): p is Extract<MessagePart, { type: 'image' }> => p.type === 'image' && AgentStore.imageId(p) === id)
          if (part) break
        }
        // A stubbed thread's messages keep no parts (stubIdle): look for it on the PDS, newest first.
        if (!part && h.stubbedThreads().length) part = await h.findImagePart(id)
        const data = part && (await h.imageData(part))
        if (!part || !data) throw new XrpcHttpError(404, 'ImageNotFound', 'no such image')
        const bytes = Buffer.from(data, 'base64')
        res.writeHead(200, {
          'content-type': IMAGE_TYPES.has(part.mimeType) ? part.mimeType : 'application/octet-stream',
          'content-length': bytes.length,
          // The id is the content's hash, so the bytes never change; only this owner may see them.
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        })
        return res.end(bytes)
      }
      // The mic: a recording in, its text out, for the owner to edit and send. Billed like a model call.
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'transcribe') {
        own()
        const modelRetry = limit('model', caller.did)
        if (modelRetry) return tooMany(res, modelRetry)
        if (!canTranscribe()) throw new XrpcHttpError(501, 'NotConfigured', 'voice messages are not set up on this service')
        return send(200, await transcribeFor(name, caller, await readJson(req, MAX_BODY.chat)))
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'send') {
        own()
        const modelRetry = limit('model', caller.did)
        if (modelRetry) return tooMany(res, modelRetry)
        const { text, thread, computer, approval = 'ask', clientMessageId, images, model: pickedModel, reasoning: pickedReasoning, queue } = await readJson(req, MAX_BODY.chat)
        // The page's permissions pill: ask before each change (the default), allow them all, as
        // `languid run --yes` does, or Auto (src/auto-approve.ts).
        if (approval !== 'ask' && approval !== 'allow' && approval !== 'auto') throw invalid('approval must be "ask", "allow" or "auto"')
        // The computer picked in the page: computer tools run there unless the agent names another.
        let model: { provider: string; id: string; reasoning?: string } | undefined
        if (pickedModel !== undefined && pickedModel !== '') {
          if (typeof pickedModel !== 'string' || pickedModel.indexOf('/') < 1) throw invalid('model is provider/id')
          const at = pickedModel.indexOf('/')
          const reasoning = reasoningOf(pickedReasoning)
          model = { provider: pickedModel.slice(0, at), id: pickedModel.slice(at + 1), ...(reasoning ? { reasoning } : {}) }
          const available = await (await ownerModels(caller.did)).getAvailable()
          if (!available.some((m) => m.provider === model!.provider && m.id === model!.id)) throw invalid(`this service can't call ${pickedModel}`)
        }
        const started = await startRun(caller, { agent: name, prompt: text, thread: thread || undefined, computer: computer || undefined, via: 'web', clientMessageId, model, queue: queue === true, ...(images === undefined ? {} : { images }) }, approval)
        log(`chat: ${who.handle} -> ${name} (run ${started.run}${started.queued ? ', queued' : ''})`)
        return send(200, started)
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'queued') {
        // Edit or remove a message queued during a run, until the run takes it.
        own()
        const { thread, id, text, remove } = await readJson(req, MAX_BODY.chat)
        if (typeof thread !== 'string' || typeof id !== 'string') throw invalid('thread and id are required')
        const h = await store(name, caller.did)
        const key = runKey(h.entry.name, requireThread(h, thread))
        const m = queues.find(key, id)
        if (!m) throw new XrpcHttpError(409, 'AlreadySent', 'that message is in the thread already')
        if (remove === true || (typeof text === 'string' && !text.trim() && !m.images.length)) {
          queues.remove(key, m)
          return send(200, { removed: true })
        }
        if (typeof text !== 'string' || text.length > 100_000) throw invalid('text is required')
        m.text = text.trim()
        return send(200, { id, text: m.text })
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'resume') {
        own()
        const modelRetry = limit('model', caller.did)
        if (modelRetry) return tooMany(res, modelRetry)
        const { thread, computer, approval = 'ask' } = await readJson(req, MAX_BODY.chat)
        if (approval !== 'ask' && approval !== 'allow' && approval !== 'auto') throw invalid('approval must be "ask", "allow" or "auto"')
        const started = await resumeRun(caller, name, thread, approval, 'web', computer || undefined)
        log(`chat: ${who.handle} picks up ${name}/${started.thread} (run ${started.run})`)
        return send(200, started)
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'approval-mode') {
        // The chat's Permissions menu: saved on the agent, so every browser and its Settings agree.
        own()
        const { approval } = await readJson(req, MAX_BODY.register)
        if (approval !== 'ask' && approval !== 'allow' && approval !== 'auto') throw invalid('approval must be "ask", "allow" or "auto"')
        const h = await store(name, caller.did)
        if (h.config.approval !== approval) await withLock(name, () => h.updateConfig({ approval }))
        return send(200, { approval })
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'model-favorite') {
        own()
        const { value: asked, favorite } = await readJson(req, MAX_BODY.register)
        if (typeof asked !== 'string' || !asked.includes('/') || asked.length > 512 || typeof favorite !== 'boolean') throw invalid('a model value and favorite boolean are required')
        const value = canonicalModelId(asked)
        if (favorite) {
          const available = await (await ownerModels(caller.did)).getAvailable()
          if (!available.some((m) => `${m.provider}/${m.id}` === value)) throw invalid(`this service can't call ${value}`)
        }
        // Re-read after awaiting the catalog: another browser may have saved a different favorite.
        const state = readState()
        const preferences = (state.preferences ??= {})
        const prefs = (preferences[caller.did] ??= {})
        const models = new Set(canonicalModelIds(prefs.favoriteModels))
        if (favorite) models.add(value)
        else models.delete(value)
        if (models.size > 200) throw invalid('at most 200 favorite models')
        prefs.favoriteModels = [...models]
        saveState(state)
        return send(200, { favoriteModels: prefs.favoriteModels })
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'model') {
        // With a thread: that thread's model, saved on its thread record. Without: the agent's model,
        // saved to its config record (the default for threads that pick none; pi and languid run use it too).
        own()
        const { provider, model, thread, reasoning: level } = await readJson(req, MAX_BODY.register)
        if (typeof provider !== 'string' || typeof model !== 'string') throw invalid('provider and model are required')
        const reasoning = reasoningOf(level)
        const available = await (await ownerModels(caller.did)).getAvailable()
        if (!available.some((m) => m.provider === provider && m.id === model)) throw invalid(`this service can't call ${provider}/${model}`)
        const h = await store(name, caller.did)
        if (thread !== undefined && thread !== '') {
          const th = requireThread(h, thread)
          // A level not given keeps the thread's (or, picking its first model, the agent's).
          const keep = h.threads.find((t) => t.rkey === th)?.value.model?.reasoning ?? h.config.reasoning
          await withLock(h.entry.name, () => h.setThreadModel(th, { provider, id: model, ...((reasoning ?? keep) ? { reasoning: reasoning ?? keep } : {}) }))
          log(`chat: ${who.handle} set ${name}/${th}'s model to ${provider}/${model}`)
        } else {
          await withLock(h.entry.name, () => h.setModel(provider, model))
          if (reasoning !== undefined) await withLock(h.entry.name, () => h.setReasoning(reasoning))
          log(`chat: ${who.handle} set ${name}'s model to ${provider}/${model}`)
        }
        noteRecentModel(caller.did, `${provider}/${model}`)
        return send(200, { model: { provider, id: model } })
      }
      if (req.method === 'POST' && rest.length === 2 && rest[0] === 'threads' && rest[1] === 'rename') {
        own()
        const { thread, title } = await readJson(req, MAX_BODY.register)
        if (typeof thread !== 'string') throw invalid('a thread is required')
        const clean = threadTitle(title)
        const h = await store(name, caller.did)
        const th = requireThread(h, thread)
        const rec = await withLock(h.entry.name, () => h.renameThread(th, clean))
        log(`chat: ${who.handle} named ${name}'s thread ${th} "${rec.value.title}"`)
        return send(200, { thread: th, title: rec.value.title })
      }
      if (req.method === 'POST' && rest.length === 2 && rest[0] === 'threads' && rest[1] === 'archive') {
        own()
        const { thread, archived } = await readJson(req, MAX_BODY.register)
        if (typeof archived !== 'boolean') throw invalid('archived must be true or false')
        const h = await store(name, caller.did)
        const th = requireThread(h, thread)
        await withLock(h.entry.name, () => h.setThreadArchived(th, archived))
        log(`chat: ${who.handle} ${archived ? 'archived' : 'restored'} ${name}'s thread ${th}`)
        return send(200, { thread: th, archived })
      }
      // Only an archived thread can be deleted, and not while a run is going in it.
      if (req.method === 'POST' && rest.length === 2 && rest[0] === 'threads' && rest[1] === 'delete') {
        own()
        const { thread } = await readJson(req, MAX_BODY.register)
        const h = await store(name, caller.did)
        const th = requireThread(h, thread)
        if (!h.threads.find((t) => t.rkey === th)?.value.archivedAt) throw invalid('archive the thread before deleting it')
        await deleteArchivedThread(h, th)
        log(`chat: ${who.handle} deleted ${name}'s thread ${th}`)
        return send(200, { thread: th, deleted: true })
      }
      if (req.method === 'POST' && rest.length === 2 && rest[0] === 'evals' && rest[1] === 'save') {
        // 👍/👎 under a reply: that moment, saved as a case in the owner's repo in the agent's space
        // (or the holdout space, which the agent can't read).
        own()
        const { thread, message, verdict, note, holdout } = await readJson(req, MAX_BODY.register * 4)
        if (verdict !== 'good' && verdict !== 'bad') throw invalid('verdict must be "good" or "bad"')
        if (note !== undefined && (typeof note !== 'string' || note.length > 2000)) throw invalid('the note is at most 2,000 characters')
        if (typeof message !== 'string') throw invalid('a message is required')
        const h = await store(name, caller.did)
        const th = requireThread(h, thread)
        await h.hydrate(th)
        const evals = await import('./evals.ts')
        const { SpaceRepo } = await import('./atproto/space.ts')
        const threadRec = h.threads.find((t) => t.rkey === th)!
        const blocks = new Map([...h.blocks.values()].map((b) => [b.rkey, b.cid]))
        let saved
        try {
          saved = evals.caseFromThread(threadRec, h.messages, blocks, { at: message, verdict, note: note || undefined, by: caller.did })
        } catch (e: any) {
          throw invalid(e.message)
        }
        const owner = await ownerActor(caller.did)
        const space = holdout === true ? await evals.openHoldout(owner, h.entry) : h.entry.space
        await new SpaceRepo(owner, space).put(NSID.evalCase, saved.rkey, saved.value)
        if (holdout !== true) invalidateWatch(name, NSID.evalCase)
        log(`chat: ${who.handle} saved ${name}'s message ${message} as ${holdout === true ? 'a held-out ' : 'a '}case (${verdict})`)
        return send(200, { case: saved.rkey, holdout: holdout === true, changedBlocks: saved.changedBlocks })
      }
      if (req.method === 'POST' && rest.length === 2 && rest[0] === 'evals' && rest[1] === 'delete') {
        // Undo under a reply: delete the case the owner just saved from it (only a saved one, by its key).
        own()
        const { case: key, holdout } = await readJson(req, MAX_BODY.register)
        if (typeof key !== 'string' || !/^saved-[a-zA-Z0-9._:~-]{1,500}$/.test(key)) throw invalid('case must be a saved case key')
        const h = await store(name, caller.did)
        const evals = await import('./evals.ts')
        const { SpaceRepo } = await import('./atproto/space.ts')
        const owner = await ownerActor(caller.did)
        await new SpaceRepo(owner, holdout === true ? evals.holdoutSpace(h.entry) : h.entry.space).delete(NSID.evalCase, key)
        if (holdout !== true) invalidateWatch(name, NSID.evalCase)
        log(`chat: ${who.handle} deleted ${name}'s ${holdout === true ? 'held-out ' : ''}case ${key}`)
        return send(200, { case: key, deleted: true })
      }
      if (req.method === 'POST' && rest.length === 2 && rest[0] === 'approvals' && rest[1] === 'revoke') {
        own()
        const { computer, tool } = await readJson(req, MAX_BODY.register)
        if (typeof computer !== 'string' || typeof tool !== 'string') throw invalid('computer and tool are required')
        const h = await store(name, caller.did)
        await h.askAgain(computer, tool)
        log(`chat: ${who.handle} removed always-allow ${tool} on ${computer} for ${name}`)
        return send(200, { alwaysAllowed: h.alwaysAllowed() })
      }
      if (rest[0] === 'runs' && rest.length >= 2) {
        own()
        // An answer for a run a restart replaced: the question waits on under the run that picked it up, so it goes there
        // (Cameron, 2026-12-09: "Approvals should have absolutely nothing to do with restarts").
        const answering = req.method === 'POST' && rest.length === 3 && rest[2] === 'approve'
        const r = answering && !runs.get(String(rest[1])) ? await runWaitingOn(req, name, caller) : ownRun(rest[1], caller)
        if (r.agent !== name) throw new XrpcHttpError(404, 'RunNotFound', `no run ${rest[1]}`)
        if (req.method === 'GET' && rest.length === 2) {
          // The page draws calls that change a file as a diff, worked out here.
          const st = runStatus(r, url.searchParams.get('since'))
          // A Machine question comes drawn as its card, as the page would draw it (src/machine-card.ts).
          const hh0 = await store(name, caller.did)
          const asksMachine = st.events.some((e) => e.type === 'approval' && MACHINE_CARD_TOOLS.has(e.tool))
          const cardCtx = asksMachine ? await machineCardContext(await store(name, caller.did), caller.did, zoneOf(req, url.searchParams.get('tz'))) : undefined
          const events = st.events.map((e) => {
            const change = e.type === 'tool_call' || e.type === 'approval' ? callChange(e.tool, e.arguments) : undefined
            const card =
              e.type === 'approval'
                ? (cardCtx ? machineCard(r.id, e, cardCtx) : undefined) ?? changeCard(r.id, agentBase(name), e)
                : undefined
            return change || card ? { ...e, ...(change ? { change } : {}), ...(card ? { card } : {}) } : e
          })
          // A record write's question comes drawn as its card (src/record-card.ts).
          const asks = events.filter((e): e is Extract<typeof e, { type: 'approval' }> => e.type === 'approval' && !('card' in e && e.card))
          const drawn = asks.length ? await withRecordCards(asks, () => askerOf(hh0, caller.did)) : []
          const byId = new Map(drawn.flatMap((d) => ('record' in d && d.record ? [[d.id, d.record] as const] : [])))
          const shown = byId.size ? events.map((e) => (e.type === 'approval' && byId.has(e.id) ? { ...e, record: byId.get(e.id) } : e)) : events
          // The thread's name, once it has one, so a rename during the run (the agent's) shows at once.
          const thread = (await store(name, caller.did)).threads.find((t) => t.rkey === r.thread)
          return send(200, { ...st, events: shown, ...(thread?.value.named ? { title: thread.value.title } : {}) })
        }
        if (req.method === 'POST' && rest.length === 3 && rest[2] === 'approve') {
          const { id, approved, always, edits, notNow } = ((req as { languidBody?: unknown }).languidBody as Awaited<ReturnType<typeof readJson>> | undefined) ?? (await readJson(req, MAX_BODY.register))
          const asked = r.events.findLast((e) => e.type === 'approval' && e.id === id) as Extract<RunEvent, { type: 'approval' }> | undefined
          const hh = await store(name, caller.did)
          const { rule } = await answerCall(hh, r, id, approved === true, always === true, { by: caller.did, via: 'web' }, { edits, notNow: notNow === true })
          // More access for an agent on the owner's account: Allow goes straight on to signing in again as it.
          const signIn = approved === true && asked?.request ? await signInAfter(hh, asked.request) : undefined
          if (signIn) {
            log(`chat: ${who.handle} approved ${id} in run ${r.id}; on to sign in as ${hh.entry.agent.handle}`)
            return send(200, { signIn })
          }
          if (rule) {
            log(`chat: ${who.handle} always allowed ${rule.xrpc ? rule.xrpc : rule.service ? serviceLabel(rule.service) : rule.domain ? rule.domain : `${rule.command ? `\`${scrub(rule.command, 200)}\`` : rule.tool} on ${rule.computer}`} for ${name} (run ${r.id})`)
            return send(200, { rule })
          }
          log(`chat: ${who.handle} ${approved === true ? 'approved' : 'denied'} ${id} in run ${r.id}`)
          return send(200, {})
        }
        // "Allow all" from the chat, mid-run: the rest of this run's calls go without asking, and the
        // ones waiting now are answered yes (sharing excepted: that's only ever its own yes).
        if (req.method === 'POST' && rest.length === 3 && rest[2] === 'mode') {
          const { approval } = await readJson(req, MAX_BODY.register)
          if (approval !== 'ask' && approval !== 'allow' && approval !== 'auto') throw invalid('approval is ask, allow or auto')
          const control = runs.controls(r.id)
          await control?.setMode?.(approval)
          let allowed = 0
          const h = await store(name, caller.did)
          // A thread someone outside writes in runs on Auto, not Allow all (src/thread-origin.ts): nothing waiting is answered for the owner.
          if (approval === 'allow' && control && !outsideTurns(h, r.thread)) {
            for (const id of [...control.approvals.keys()]) {
              const asked = r.events.findLast((e) => e.type === 'approval' && e.id === id) as Extract<RunEvent, { type: 'approval' }> | undefined
              if (asked?.tool === 'feedback_share' || (asked?.tool && CHANGE_CARD_TOOLS.has(asked.tool))) continue
              try {
                await answerCall(h, r, id, true, false, { by: caller.did, via: 'web' })
                allowed++
              } catch (e: any) {
                log(`chat: allow all couldn't answer ${id} in run ${r.id}: ${e?.message ?? e}`)
              }
            }
          }
          log(`chat: ${who.handle} set run ${r.id} to ${approval}${allowed ? ` (allowed ${allowed} waiting)` : ''}`)
          return send(200, { allowed })
        }
        if (req.method === 'POST' && rest.length === 3 && rest[2] === 'stop') {
          await runs.controls(r.id)?.stop()
          return send(200, {})
        }
      }
      return send(404, { error: 'NotFound', message: `${req.method} ${url.pathname}` })
    } catch (e: any) {
      if (e instanceof XrpcHttpError) {
        if (isPage) return writePage(req, res, e.status === 404 ? notFoundPage(url.pathname) : simplePage(e.status, 'Chat unavailable', `<p>${esc(sentence(e.message))}</p>`))
        return send(e.status, { error: e.error, message: e.message })
      }
      log(`${url.pathname} failed: ${e?.stack ?? e}`)
      if (isPage) return writePage(req, res, simplePage(500, 'Chat unavailable', `<p>Something broke on the service. Try again shortly.</p>`))
      return send(500, { error: 'InternalServerError', message: e?.message ?? String(e) })
    }
  }

  /**
   * Chat apps (src/inbound/): a message from Discord or Telegram is a run, as a web chat message is,
   * sent as the owner who pays, in the place's own thread. A guest's turn (anyone but the owner, under
   * an "Anyone" switch) names the guest on its record and is capped by the shared guest limits, not
   * by the owner's own rate limit, so a stranger can't lock the owner out of their agent.
   */
  const guestLimits = new GuestLimits()
  async function chatAppStart(owner: string, agent: string, via: 'discord' | 'telegram', input: StartInput, beforeRun?: (thread: string) => void) {
    const caller: Caller = { did: owner, via: 'session' }
    if (!input.guest) {
      const retry = limit('model', owner)
      if (retry) throw new Error(`Too many messages; try again in ${retry}s.`)
    }
    if (!reads.agentNamesOf(owner).includes(agent)) throw new Error('That agent is gone.')
    const h = await store(agent, owner)
    let thread = input.thread && h.threads.some((t) => t.rkey === input.thread) ? input.thread : undefined
    thread ??= await withLock(agent, async () => (await h.newThread(input.title)).rkey)
    beforeRun?.(thread)
    return startRun(caller, { agent, prompt: input.text, thread, via, ...(input.place ? { place: input.place } : {}), ...(input.guest ? { guest: input.guest } : {}), clientMessageId: input.clientMessageId, ...(input.images ? { images: input.images } : {}) }, 'ask')
  }
  /** A chat app's view of a run, with what it has cost so far. */
  const chatAppRun = (id: string) => {
    const r = runs.get(id)
    return r ? { status: r.status, ...(r.error ? { error: r.error } : {}), events: r.events, ...(r.stopped ? { stopped: true } : {}), ...(r.usd ? { usd: r.usd() } : {}) } : undefined
  }
  /** Answer a call from a chat app's approval button. */
  const chatAppAnswer = (via: 'discord' | 'telegram') => async (run: string, callId: string, approved: boolean, always?: boolean) => {
    const r = runs.get(run)
    if (!r || !runs.controls(run)?.approvals.has(callId)) return false
    try {
      const { rule } = await answerCall(await store(r.agent, r.owner), r, callId, approved, !!always && approved, { by: r.owner, via })
      if (rule) log(`${via}: always allowed ${rule.xrpc ? rule.xrpc : rule.service ? serviceLabel(rule.service) : rule.domain ? rule.domain : `${rule.command ? `\`${scrub(rule.command, 200)}\`` : rule.tool} on ${rule.computer}`} for ${r.agent} (run ${r.id})`)
      return true
    } catch (e: any) {
      if (e instanceof XrpcHttpError && e.status === 409) return false
      throw e
    }
  }
  /** The waiting call an approval button names, among the agent's running runs: after a deploy, a resumed run keeps its call ids. */
  const chatAppWaiting = (agent: string, token: string) => findWaiting(runs.list(), (id) => runs.controls(id)?.approvals.keys() ?? [], agent, token)
  /** Whether the agent's owner turned Limit guests on (Settings → What it can do → People); off by default. */
  const chatAppLimited = async (agent: string) => (await store(agent, null)).limitGuests()
  /** Bots read state without copying it (read-only); they change it only through update. */
  const chatAppState = () => reads.view() as State
  const chatAppUpdate = (change: (s: State) => void) => {
    const s = readState()
    change(s)
    saveState(s)
  }

  /**
   * A chat message that should have started a run and couldn't (2026-12-05: every Colibri wake failed for hours, seen only in
   * stdout): an error in the ops log, kind inbound, once per agent, app and error an hour. Never the owner's Inbox.
   */
  const inboundFailures = new Lru<string, true>(500, 3600_000)
  const inboundFailed = (f: { app: string; agent: string; error: string }) => {
    const error = f.error.replace(/\s+/g, ' ').slice(0, 300)
    const key = `${f.app}|${f.agent}|${error}`
    if (inboundFailures.has(key)) return
    inboundFailures.set(key, true)
    ops.event({ level: 'error', kind: 'inbound', message: `${f.app}: a message couldn't start a run: ${error}`, subject: f.agent, method: `inbound ${f.app}` })
  }
  const discord = new DiscordBots({
    load: chatAppState,
    update: chatAppUpdate,
    send: async (bot, input, beforeRun) => {
      const started = await chatAppStart(bot.owner, bot.agent, 'discord', input, beforeRun)
      log(`discord: ${bot.name} -> ${bot.agent} (run ${started.run || 'none'}, ${started.accepted})`)
      return started
    },
    run: chatAppRun,
    answer: chatAppAnswer('discord'),
    waiting: chatAppWaiting,
    limitGuests: chatAppLimited,
    inboundFailed,
    guestLimits,
    log,
    hear: (bot, audio, mimeType, seconds) => transcribeHeard(bot.owner, bot.agent, audio, mimeType, seconds),
    replied: (bot, firstMs, runStartMs, lagMs) => health.discordReply(bot, firstMs, runStartMs, lagMs),
  })
  observeRest((kind, what) => health.discordApi(kind, what))

  /** Telegram (see telegram/bots.ts): Languid's own bot (TELEGRAM_BOT_TOKEN) and owners' own bots. */
  const telegram = new TelegramBots({
    load: chatAppState,
    update: chatAppUpdate,
    send: async (e, input, beforeRun) => {
      const started = await chatAppStart(e.owner, e.agent, 'telegram', input, beforeRun)
      log(`telegram: ${e.username} -> ${e.agent} (run ${started.run || 'none'}, ${started.accepted})`)
      return started
    },
    run: chatAppRun,
    answer: chatAppAnswer('telegram'),
    waiting: chatAppWaiting,
    limitGuests: chatAppLimited,
    inboundFailed,
    guestLimits,
    stop: async (run) => {
      const r = runs.get(run)
      if (!r || r.status !== 'running') return false
      await runs.controls(run)?.stop()
      return true
    },
    agents: (owner) => reads.agentNamesOf(owner).map((name) => ({ name, label: handleOf(name) })),
    log,
    origin: () => serviceOrigin(),
    sharedToken: () => process.env.TELEGRAM_BOT_TOKEN || undefined,
    hear: (e, audio, mimeType, seconds) => transcribeHeard(e.owner, e.agent, audio, mimeType, seconds),
  })

  /**
   * Colibri wake-on-mention (src/colibri-listen.ts): a mention of an agent, or a reply to it, in a
   * Colibri Space is a run in the thread kept for that channel, sent as the person who wrote it. The
   * agent decides whether to answer; a colibri_send post back there skips approval while the run lasts.
   * An agent that runs as its owner's own account listens only if the account's profile has the `bot`
   * self-label (Void does; cameron.stream doesn't): a person's mentions are their own. A self agent not yet
   * marked as in a Colibri Space (joined in Colibri, or before the mark) is asked whether it is: one
   * listCommunities, again only after hours.
   */
  /**
   * Colibri through the shared inbound path (src/inbound/): a member's turn names them by DID (relation
   * "other"); the owner's own mentions count against their rate limit, everyone else's against the
   * guest limits (Colibri's caps). The agent answers with colibri_send, so nothing is posted here.
   */
  const colibriInbound = new Inbound<ColibriEntry>(
    {
      send: async (e, input, beforeRun) => {
        if (e.author === e.owner) {
          const retry = limit('model', e.owner)
          if (retry) throw new Error(`rate limited for ${retry}s`)
        }
        const h = await store(e.agent, null)
        let thread = input.thread && h.threads.some((t) => t.rkey === input.thread) ? input.thread : undefined
        thread ??= await withLock(e.agent, async () => (await h.newThread(input.title)).rkey)
        beforeRun?.(thread)
        return startRun({ did: e.owner, via: 'session' }, { agent: e.agent, prompt: input.text, thread, via: 'colibri', ...(input.place ? { place: input.place } : {}), from: { did: e.author, via: 'colibri', ...(input.place ? { place: input.place } : {}) }, clientMessageId: input.clientMessageId, ...(input.images ? { images: input.images } : {}) }, 'ask')
      },
      run: chatAppRun,
      answer: async () => false,
      limitGuests: chatAppLimited,
      failed: inboundFailed,
      log,
    },
    { limits: guestLimits },
  )
  /** The newest Colibri message each agent was shown in each place (in memory): <earlier> starts after it. */
  const colibriShown = new Lru<string, number>(5000, 7 * 24 * 3600_000)
  const colibriListener = new ColibriListener({
    agents: () =>
      Object.values(reads.view().agents)
        .filter((a) => a.colibri || a.self)
        .map((a) => ({ name: a.name, did: a.agent.did, member: !!a.colibri, ...(a.agent.did === a.owner ? { ownersAccount: true } : {}) })),
    isAgent: async (agent) => hasBotLabel((await store(agent, null)).session),
    url: async (agent) => {
      const h = await store(agent, null)
      const target = parseServiceTarget(colibriAppView())
      if (target.kind !== 'remote') throw new Error('the Colibri AppView is not a remote service')
      const svc = await resolveService(target, reads.view().pds)
      // An OAuth grant reaches Colibri for the audience with its service id (COLIBRI_APPVIEW_SCOPE); a password session for any.
      const mint = (aud: string) => h.session.call<{ token: string }>('com.atproto.server.getServiceAuth', { params: { aud, lxm: SYNC.subscribeEvents } })
      const { token } = await mint(svc.did).catch((e: unknown) => {
        if (!target.fragment) throw e
        return mint(`${svc.did}#${target.fragment.replace(/^#/, '')}`)
      })
      return socketUrl(svc.endpoint, token)
    },
    call: async (agent, nsid, o) => {
      const h = await store(agent, null)
      return colibriAs({ did: h.entry.agent.did, session: h.session, pds: reads.view().pds })(nsid, o)
    },
    member: (agent, member) => void store(agent, null).then((h) => h.setColibriMember(member), (e: unknown) => log(`colibri ${agent}: Colibri membership not saved: ${e instanceof Error ? e.message : e}`)),
    listensIn: async (agent, spaces) => {
      const h = await store(agent, null)
      const settings = h.colibriSettings()
      const out: string[] = []
      for (const sp of spaces) {
        for (const c of sp.channels) if ((!c.type || c.type === COLIBRI.textChannel) && colibriLevel(settings, c.space) === 'all') out.push(c.space)
      }
      // Its own threads, and those it talked in, unless their channel is off.
      const threads = [...Object.keys(h.entry.colibriThreads ?? {}), ...Object.keys(h.entry.colibriRoutes ?? {}).filter(isThreadRef)]
      for (const t of new Set(threads)) if (spaces.some((sp) => sp.did === parseSpaceUri(t)?.spaceDid) && colibriLevel(settings, t, h.entry.colibriThreads?.[t]?.channel) !== 'off') out.push(t)
      return out
    },
    running: (run) => runs.get(run)?.status === 'running',
    quietMs: async (agent, heard) => quietMs('group', spaceSettings((await store(agent, null)).colibriSettings(), heard.thread ?? heard.message.channel).quiet),
    wake: async (agent, heard, where, signals, burst) => {
      const h = await store(agent, null)
      const owner = h.entry.owner ?? reads.installOwner()
      if (!owner) throw new Error('the agent has no owner')
      const state = reads.view()
      const ownerHandle = state.owners?.[owner]?.handle ?? (owner === state.owner?.did ? state.owner.handle : undefined)
      // Every Languid agent on this service, by DID, for the routing and the block.
      const agents = new Map<string, { names: string[]; mine: boolean }>()
      for (const a of Object.values(state.agents)) {
        // An owner's own account counts as an agent only when Colibri says it's a bot (the routing reads isBot).
        if (a.agent.did === h.entry.agent.did || a.agent.did === a.owner) continue
        agents.set(a.agent.did, { names: namesOf({ handle: a.agent.handle, displayName: displayNameOf(a) }), mine: (a.owner ?? reads.installOwner()) === owner })
      }
      const call = colibriAs({ did: h.entry.agent.did, session: h.session, pds: state.pds })
      const shownKey = (place: string) => `${agent}|${place}`
      return colibriWake(
        colibriInbound,
        {
          agent,
          did: h.entry.agent.did,
          names: namesOf({ handle: h.entry.agent.handle, displayName: displayNameOf(h.entry) }),
          owner: { did: owner, ...(ownerHandle ? { handle: ownerHandle } : {}) },
          members: h.members(),
          settings: h.colibriSettings(),
          agents,
          routes: { get: (k) => h.entry.colibriRoutes?.[k], set: (k, thread) => h.setColibriRoute(k, thread) },
          threads: { owns: (ref) => !!h.entry.colibriThreads?.[ref], own: (ref, channel) => h.ownColibriThread(ref, channel), channelOf: (ref) => h.entry.colibriThreads?.[ref]?.channel },
          call: (nsid, o) => call(nsid, o),
          shown: { get: (place) => colibriShown.get(shownKey(place)), set: (place, at) => colibriShown.set(shownKey(place), at) },
          note: (line) => log(`colibri ${agent}: ${line}`),
          hear: (audio, mimeType, seconds) => transcribeHeard(owner, agent, audio, mimeType, seconds),
        },
        heard,
        signals,
        where,
        burst,
      )
    },
    log,
  })
  colibriHooks.threadOwned = (agent) => colibriListener.refresh(agent)

  /**
   * Bluesky wake-on-mention (src/bsky-listen.ts): for each agent whose owner turned it on (Settings →
   * Permissions → Wake on Bluesky mentions), the host reads its mentions, replies and quotes every 30s
   * as the account, and a new one is a run in the thread kept for that conversation, named for the
   * person who wrote it (a guest unless it's the owner). The agent answers with createRecord, under its
   * usual posting rules; nothing is posted here.
   */
  const bskyInbound = new Inbound<{ agent: string; owner: string; author: string }>(
    {
      send: async (e, input, beforeRun) => {
        if (e.author === e.owner) {
          const retry = limit('model', e.owner)
          if (retry) throw new Error(`rate limited for ${retry}s`)
        }
        const h = await store(e.agent, null)
        let thread = input.thread && h.threads.some((t) => t.rkey === input.thread) ? input.thread : undefined
        thread ??= await withLock(e.agent, async () => (await h.newThread(input.title)).rkey)
        beforeRun?.(thread)
        return startRun({ did: e.owner, via: 'session' }, { agent: e.agent, prompt: input.text, thread, via: 'bluesky', ...(input.place ? { place: input.place } : {}), from: { did: e.author, via: 'bluesky', ...(input.place ? { place: input.place } : {}) }, clientMessageId: input.clientMessageId }, 'ask')
      },
      run: chatAppRun,
      answer: async () => false,
      // Anyone on Bluesky can mention the agent: guest caps always apply there, whatever Limit guests says.
      limitGuests: () => true,
      failed: inboundFailed,
      log,
    },
    { limits: guestLimits },
  )
  const bskyCall = async (agent: string, nsid: string, params: Record<string, unknown>) => {
    const h = await store(agent, null)
    return callAuthenticatedXrpc({
      session: h.session,
      localPds: reads.view().pds,
      nsid,
      target: parseServiceTarget(BSKY_APPVIEW),
      method: 'GET',
      params,
      selfOrigins: reads.view().server?.url ? [reads.view().server!.url] : [],
      signal: AbortSignal.timeout(20_000),
    })
  }
  const postEmbeds = new PostEmbeds({ log })
  const tileReader = new TileReader({ localPds: () => reads.pds(), log })
  const bskyListener = new BskyListener({
    agents: () =>
      Object.values(reads.view().agents)
        .filter((a) => a.bsky?.listen)
        .map((a) => ({ name: a.name, did: a.agent.did, ...(a.bsky?.since && Number.isFinite(Date.parse(a.bsky.since)) ? { since: Date.parse(a.bsky.since) } : {}) })),
    list: async (agent) => {
      const r = (await bskyCall(agent, 'app.bsky.notification.listNotifications', { limit: 30, reasons: [...BSKY_WAKE_REASONS] })) as { notifications?: unknown[] }
      return Array.isArray(r?.notifications) ? r.notifications : []
    },
    wake: async (agent, n) => {
      const h = await store(agent, null)
      if (!h.bskyWakeReasons().has(n.reason)) return false
      const owner = h.entry.owner ?? reads.installOwner()
      if (!owner) throw new Error('the agent has no owner')
      const self = h.entry.agent.did
      // The conversation so far, for context; a post with no readable thread still wakes it.
      let parents: BskyPost[] = []
      if (n.reply) parents = parentsOf(await bskyCall(agent, 'app.bsky.feed.getPostThread', { uri: n.uri, depth: 0, parentHeight: 8 }).catch((e: unknown) => log(`bsky ${agent}: thread not read: ${e instanceof Error ? e.message : e}`)))
      const members = h.members()
      const turn = bskyTurn(n, { self, parents, owner, members })
      const root = rootOf(n).uri
      const got = await bskyInbound.receive(bskyMessage(n, agent, self, owner, members), {
        entry: { agent, owner, author: n.author.did },
        policy: { dm: 'off', place: 'mentions', guests: true, bots: true, decided: true },
        routes: { get: (k) => h.entry.bsky?.routes?.[k], set: (k, thread) => h.setBskyRoute(k, thread) },
        outlet: { limits: { maxLen: 300, split: (t) => [t] }, post: async () => undefined, askOwner: async () => undefined },
        title: `Bluesky: @${n.author.handle}`.slice(0, 120),
        placeWords: `Bluesky, the conversation at ${root}`,
        render: () => turn,
        silent: true,
        reminder: () => '',
        errorText: () => '',
        buttonPrefix: 'b',
        note: (t) => log(`bsky ${agent}: ${t}`),
      })
      if (!got.taken && got.why.startsWith("couldn't start")) throw new Error(got.why)
      return got.taken
    },
    handled: (agent, indexedAt) => void store(agent, null).then((h) => h.bskyHandled(indexedAt), (e: unknown) => log(`bsky ${agent}: mark not saved: ${e instanceof Error ? e.message : e}`)),
    log,
  })

  /** The owner's computers (joined, or named by one of their agents), and whether `agent` may use each. */
  async function agentComputers(owner: string, agent: string) {
    const state = reads.view()
    const rows = new Map<string, { name: string; online: boolean; allowed: boolean }>()
    for (const [key, r] of Object.entries(state.runners)) {
      if (runnerOwner(state, key) === owner && r.tokenHash) rows.set(r.name, { name: r.name, online: hub.online(key), allowed: false })
    }
    const s = await store(agent, owner)
    await s.refreshComputers()
    for (const m of s.computers.keys()) rows.set(m, { ...(rows.get(m) ?? { name: m, online: false }), allowed: true })
    return [...rows.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  }

  const handleOf = (agent: string) => reads.agent(agent)?.agent.handle ?? agent

  // ---- MCP servers on the settings page (src/mcp-host.ts) -------------------------------------

  /** The Tools tab: each server's state and tools, and what each allowed computer reports. */
  async function mcpView(h: Harness, owner: string, computers: { name: string; online: boolean; allowed: boolean }[], o: { cachedOnly?: boolean } = {}) {
    const m = h.mcp as AgentMcp
    const servers = m.servers()
    const views = await Promise.all(
      servers.map(async (s) => {
        let tools: RemoteTool[] = []
        let status: 'ok' | 'auth' | 'error' | 'offline' = 'ok'
        let message: string | undefined
        const who = m.principal(s)
        if (s.url) {
          const cached = mcpHost().cached(who, s.url)
          const probe = () => mcpHost().probe(who, s.url!, AbortSignal.timeout(10_000))
          if (!cached && o.cachedOnly) void probe().catch((e: unknown) => log(`${s.url} tools check for settings failed: ${e instanceof Error ? e.message : e}`))
          const p = cached ? { status: 'ok' as const, tools: cached } : o.cachedOnly ? { status: 'error' as const, message: 'Checking. Reload to see its tools.' } : await probe()
          if (p.status === 'ok') tools = p.tools
          else {
            status = p.status
            message = p.message
          }
        } else {
          const live = await m.liveTools(s)
          if (live) tools = live
          else {
            status = h.runners.online(s.computer!) ? 'error' : 'offline'
            message = h.runners.mcp?.(s.computer!)?.find((x) => x.name === s.server)?.error ?? (status === 'offline' ? `${s.computer} is offline` : `${s.computer} doesn't report ${s.server} now`)
          }
        }
        return {
          slug: s.slug,
          ...(s.url ? { url: s.url } : { computer: s.computer, server: s.server }),
          ...(s.url && mcpHost().signedIn(who, s.url) ? { signedIn: mcpHost().signedIn(who, s.url) } : {}),
          ...(s.account === 'agent' ? { account: 'agent' as const } : {}),
          status,
          ...(message ? { message } : {}),
          tools: tools.map((t) => {
            const mode = modeOf(s.tools[t.name], t)
            return {
              name: t.name,
              ...(t.title ? { title: t.title } : {}),
              description: typeof t.description === 'string' ? t.description.replace(/\s+/g, ' ').trim() : '',
              mode: mode.mode,
              ...(mode.changed ? { changed: true } : {}),
              ...(mode.fresh ? { fresh: true } : {}),
              ...(t.annotations?.readOnlyHint === true ? { readOnly: true } : {}),
              hash: toolHash(t),
            }
          }),
        }
      }),
    )
    const local = computers
      .filter((c) => c.allowed)
      .map((c) => ({
        computer: c.name,
        online: c.online,
        servers: (h.runners.mcp?.(c.name) ?? []).map((x) => ({ name: x.name, tools: x.tools.length, ...(x.error ? { error: x.error } : {}), added: servers.some((s) => s.computer === c.name && s.server === x.name) })),
      }))
      .filter((c) => c.servers.length)
    return { servers: views, local, ...(m.tampered() ? { tampered: true } : {}) }
  }

  /** A remote MCP server's URL, checked as the Tools tab's form checks it, and not one the agent has already, nor past the limit. Throws a sentence. */
  function checkNewMcpServer(h: Harness, raw: string): URL {
    const url = checkMcpUrl(raw, { selfOrigins: [serviceOrigin(), DEFAULT_SERVICE], trusted: opts.mcpTrusted })
    const servers = (h.mcp as AgentMcp).servers()
    if (servers.some((s) => s.url === url.toString())) throw new Error(`${url.host} is in ${h.entry.agent.handle}'s MCP servers already`)
    if (servers.length >= MAX_MCP_SERVERS) throw new Error(`at most ${MAX_MCP_SERVERS} MCP servers`)
    return url
  }

  /**
   * Add a remote MCP server to an agent: the Tools tab's form, and an agent's request its owner allowed
   * (ai.languid.auth.requestScopes, kind "mcp-server"). Its tools are on at once, at their defaults (mcp-config.ts
   * defaultMode: Always if read-only, else Ask), from the agent's next step. `text` is the Tools tab's notice; `note` the agent's.
   */
  async function addMcpServer(h: Harness, owner: string, raw: string, name?: string): Promise<{ text: string; error?: boolean; slug?: string; note?: string }> {
    const m = h.mcp as AgentMcp
    let url: URL
    try {
      url = checkNewMcpServer(h, raw)
    } catch (e: any) {
      return { text: `Not added: ${String(e?.message ?? e).replace(/\.$/, '')}.`, error: true }
    }
    const href = url.toString()
    const servers = m.servers()
    const slug = slugFor(name && slugFor(name) !== 'server' ? name : href, servers.map((s) => s.slug))
    await m.save([...servers, { slug, url: href, tools: {} }])
    const p = await mcpHost().probe(owner, href, AbortSignal.timeout(15_000))
    log(`${h.entry.name}: added MCP server ${url.host} as ${slug} (${p.status})`)
    // The run that asked takes them up at its next step (agentTools reads what prepare found).
    await m.prepare(AbortSignal.timeout(15_000)).catch((e) => log(`${h.entry.name}: MCP tools not re-read: ${e?.message ?? e}`))
    const tools = p.status === 'ok' ? p.tools : []
    const always = tools.filter((t) => defaultMode(t) === 'always').length
    const plural = (n: number) => `${n} tool${n === 1 ? '' : 's'}`
    const modes = always === tools.length ? 'all run without asking (read-only)' : always ? `${always} read-only run without asking, the rest ask your owner first` : 'each asks your owner first'
    const settings = `${serviceOrigin()}${agentBase(h.entry.name)}/settings?tab=tools#mcp`
    if (p.status === 'ok') return { slug, text: `Added ${slug} with ${plural(tools.length)}. They're on: read-only ones run without asking, the rest ask first.`, note: `Added ${slug}. Its ${plural(tools.length)} are yours from your next step: ${modes}. Your owner can change that in Settings → Tools.` }
    if (p.status === 'auth') return { slug, text: `Added ${slug}. Sign in to turn on its tools.`, note: `Added ${slug}, but it needs your owner to sign in before its tools show. Give them this link to sign in: ${settings}. Its tools are yours from the turn after they do.` }
    return { slug, text: `Added ${slug}, but the server didn't answer: ${p.message}`, error: true, note: `Added ${slug}, but it didn't answer: ${p.message}. Its tools show once it does.` }
  }

  /** One of the Tools tab's forms. Returns the notice to show, or a URL to send the browser to (a sign-in). */
  async function mcpAction(h: Harness, owner: string, action: string, form: URLSearchParams): Promise<{ text: string; error?: boolean } | { redirect: string }> {
    const m = h.mcp as AgentMcp
    const servers = m.servers()
    const find = () => servers.find((s) => s.slug === (form.get('slug') ?? ''))
    if (action === 'mcp-add') {
      const r = await addMcpServer(h, owner, form.get('url') ?? '')
      return { text: r.text, ...(r.error ? { error: true } : {}) }
    }
    if (action === 'connect-app') {
      // An app's MCP server, acting as the agent's own account: added on first use, then signed in.
      const app = connectApp(form.get('app'))
      if (!app) return { text: 'Unknown app.', error: true }
      let s = servers.find((x) => x.url === app.url && x.account === 'agent')
      if (!s) {
        if (servers.length >= MAX_MCP_SERVERS) return { text: `At most ${MAX_MCP_SERVERS} servers.`, error: true }
        s = { slug: slugFor(app.id, servers.map((x) => x.slug)), url: app.url, account: 'agent', tools: {} }
        await m.save([...servers, s])
        log(`${h.entry.name}: added ${app.name} as ${s.slug}, signed in as the agent`)
      }
      return connectAgent(h, owner, s)
    }
    if (action === 'mcp-local-add') {
      const computer = form.get('computer') ?? ''
      const server = form.get('server') ?? ''
      await h.refreshComputers()
      if (!h.computers.has(computer)) return { text: `This agent may not use a computer named ${computer}.`, error: true }
      if (!h.runners.mcp?.(computer)?.some((x) => x.name === server)) return { text: `${computer} doesn't report a server named ${server}.`, error: true }
      if (servers.some((s) => s.computer === computer && s.server === server)) return { text: 'That server is already here.', error: true }
      if (servers.length >= MAX_MCP_SERVERS) return { text: `At most ${MAX_MCP_SERVERS} servers.`, error: true }
      const slug = slugFor(server, servers.map((s) => s.slug))
      await m.save([...servers, { slug, computer, server, tools: {} }])
      return { text: `Added ${server} on ${computer}. Choose what each tool may do, then save.` }
    }
    const s = find()
    if (!s) return { text: 'That server is already gone.', error: true }
    const who = m.principal(s)
    if (action === 'mcp-remove') {
      await m.save(servers.filter((x) => x !== s))
      // A sign-in as the agent belongs to this server entry alone: it goes with it.
      if (s.url && s.account === 'agent') mcpHost().signOut(who, s.url)
      return { text: `Removed ${s.slug}.${s.url && s.account !== 'agent' && mcpHost().signedIn(owner, s.url) ? ' You are still signed in to it for your other agents.' : ''}` }
    }
    if (action === 'mcp-tools') {
      const live = s.url ? await mcpHost().tools(who, s.url, { signal: AbortSignal.timeout(15_000) }).catch(() => undefined) : await m.liveTools(s)
      if (!live) return { text: `${s.slug} didn't answer, so nothing was saved.`, error: true }
      const readOnly = form.get('readonly') === '1'
      const tools: McpServerSetting['tools'] = {}
      for (const t of live) {
        let mode = form.get(`mode:${t.name}`) as McpMode | null
        // The hash of the tool as the page showed it: if the server changed it since, it stays changed (Ask).
        let hash = form.get(`hash:${t.name}`) ?? ''
        if (readOnly && t.annotations?.readOnlyHint === true) {
          mode = 'always'
          hash = toolHash(t)
        }
        if (!mode || !MCP_MODES.includes(mode) || !/^[\w-]{32}$/.test(hash)) {
          if (s.tools[t.name]) tools[t.name] = s.tools[t.name]
          continue
        }
        tools[t.name] = { mode, hash }
      }
      await m.save(servers.map((x) => (x === s ? { ...x, tools } : x)))
      const on = Object.values(tools).filter((t) => t.mode !== 'never').length
      log(`${h.entry.name}: set MCP tool modes for ${s.slug} (${on} on)`)
      return { text: `Saved ${s.slug}: ${on} tool${on === 1 ? '' : 's'} on. They apply from its next message.` }
    }
    if (!s.url) return { text: 'Unknown action.', error: true }
    if (action === 'mcp-connect') return connectAgent(h, owner, s)
    if (action === 'mcp-signin') {
      const clientId = (form.get('clientId') ?? '').trim()
      const clientSecret = (form.get('clientSecret') ?? '').trim()
      try {
        return { redirect: await mcpHost().startSignIn(owner, h.entry.name, s.url, clientId ? { clientId, ...(clientSecret ? { clientSecret } : {}) } : undefined, who) }
      } catch (e: any) {
        return { text: `Couldn't start the sign-in: ${String(e?.message ?? e).replace(/\.$/, '')}.`, error: true }
      }
    }
    if (action === 'mcp-key') {
      try {
        mcpHost().saveKey(who, s.url, form.get('key') ?? '', (form.get('header') ?? '').trim() || 'authorization')
      } catch (e: any) {
        return { text: `Key not saved: ${e.message}.`, error: true }
      }
      const p = await mcpHost().probe(who, s.url, AbortSignal.timeout(15_000))
      return p.status === 'ok' ? { text: `Key saved. ${s.slug} has ${p.tools.length} tools.` } : { text: `Key saved, but ${s.slug} still returns an error: ${p.message}`, error: true }
    }
    if (action === 'mcp-signout') {
      mcpHost().signOut(who, s.url)
      return { text: s.account === 'agent' ? `Signed ${h.entry.agent.handle} out of ${new URL(s.url).host}.` : `Signed out of ${new URL(s.url).host} for all your agents.` }
    }
    return { text: 'Unknown action.', error: true }
  }

  /** An MCP server's OAuth sign-in comes back here, to the owner who started it. */
  async function mcpCallback(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who) return writePage(req, res, simplePage(401, 'Sign in first', '<p>Sign in to Languid, then start the sign-in from the agent\'s Tools settings again.</p>'))
    try {
      const done = await mcpHost().finishSignIn(who.did, url.searchParams)
      if (done.principal !== who.did) {
        const h = await store(done.agent, who.did)
        const s = (h.mcp as AgentMcp).servers().find((x) => x.url === done.url && x.account === 'agent')
        if (s) await markConnected(h, who.did, s.slug, done.clientId, done.scope)
      }
      const path = `${agentBase(done.agent)}/settings`
      const text = `Signed in to ${new URL(done.url).host}. Choose what each tool may do, then save.`
      issueNotice(who.did, path, 'done', text)
      log(`${who.handle} signed in to MCP server ${new URL(done.url).host}`)
      return seeOther(res, `${path}?tab=tools&${new URLSearchParams({ done: text })}#mcp`)
    } catch (e: any) {
      log(`${who.handle}: MCP sign-in failed: ${e?.message ?? e}`)
      return writePage(req, res, simplePage(400, 'Sign-in failed', `<p>${esc(sentence(String(e?.message ?? e)))}</p><p><a href="/">Back to Languid</a></p>`))
    }
  }

  /**
   * Sign an agent's own account in to an app's MCP server (account "agent"). An agent that is its owner's own account
   * signs in in the browser like anyone. A hosted agent's account is on this service's PDS with a password only the
   * service holds: the service walks the app's sign-in itself and stops at /agents/<name>/connect, where the owner
   * approves the client and permissions the PDS shows (src/mcp-connect.ts).
   */
  async function connectAgent(h: Harness, owner: string, s: McpServerSetting): Promise<{ text: string; error?: boolean } | { redirect: string }> {
    const m = h.mcp as AgentMcp
    const app = connectAppFor(s.url)
    if (!s.url || s.account !== 'agent') return { text: 'That server signs in as you, not as the agent.', error: true }
    const handle = h.entry.agent.handle
    try {
      const authorize = await mcpHost().startSignIn(owner, h.entry.name, s.url, undefined, m.principal(s))
      if (h.entry.self) return { redirect: authorize }
      if (!app) return { text: `Languid signs ${handle} in to ${CONNECT_APPS.map((a) => a.name).join(', ')} only.`, error: true }
      if (!h.entry.agent.password) return { text: `Languid doesn't hold ${handle}'s password, so it can't sign in as ${handle}.`, error: true }
      const pds = reads.view().pds
      const jar = new CookieJar()
      const pdsUrl = await submitHandle(mcpHost().fetchFn, jar, authorize, handle, pds)
      const { pageUrl, data } = await openAuthorize(pdsFetch, jar, pdsUrl)
      if (!clientMatches(app, data.clientId)) throw new ConnectError(`the client asking isn't ${app.name}'s (${data.clientId.slice(0, 200)})`)
      if (data.loginHint && data.loginHint.toLowerCase() !== handle.toLowerCase() && data.loginHint !== h.entry.agent.did) throw new ConnectError(`the sign-in is for ${data.loginHint.slice(0, 100)}, not ${handle}`)
      const p = pendingConnects.add({ owner, agent: h.entry.name, slug: s.slug, app, jar, pageUrl, data })
      log(`${h.entry.name}: ${app.name} sign-in waits on the owner's approval`)
      return { redirect: `${agentBase(h.entry.name)}/connect?${new URLSearchParams({ c: p.id })}` }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      log(`${h.entry.name}: connecting ${s.url} failed: ${why}`)
      return { text: `Couldn't connect ${app?.name ?? new URL(s.url).host}: ${why.replace(/\.$/, '')}.`, error: true }
    }
  }

  /** The audit trail of a sign-in as the agent: who connected it, when, the client and what it was granted, on the server's entry in the agent's space. */
  async function markConnected(h: Harness, owner: string, slug: string, client: string, scope?: string) {
    const m = h.mcp as AgentMcp
    await withLock(h.entry.name, async () => {
      const servers = m.servers()
      await m.save(servers.map((x) => (x.slug === slug ? { ...x, connected: { by: owner, at: new Date().toISOString(), client: client.slice(0, 500), ...(scope ? { scope: scope.slice(0, 2000) } : {}) } } : x)))
    })
    await m.prepare(AbortSignal.timeout(15_000)).catch((e) => log(`${h.entry.name}: MCP tools not re-read: ${e?.message ?? e}`))
  }

  /** /agents/<name>/connect: the owner approves a hosted agent's sign-in to an app, seeing the client and every permission it asked for. */
  async function connectRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const settings = `${agentBase(name)}/settings`
    const back = (text: string, error = false) => {
      issueNotice(who.did, settings, error ? 'error' : 'done', text)
      return seeOther(res, `${settings}?tab=tools&${new URLSearchParams(error ? { error: text } : { done: text })}#mcp`)
    }
    const id = url.searchParams.get('c') ?? ''
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      await readText(req, 4096)
      const p = pendingConnects.take(id, who.did, name)
      if (!p) return back('That sign-in expired. Connect again.', true)
      const h = await store(name, who.did)
      try {
        const done = await consent(pdsFetch, p.jar, {
          pageUrl: p.pageUrl,
          did: h.entry.agent.did,
          identifier: h.entry.agent.did,
          password: h.entry.agent.password,
          scope: p.data.scope,
          stopAt: mcpHost().redirectUri,
          appOrigins: p.app.clientOrigins,
        })
        await mcpHost().finishSignIn(who.did, new URL(done).searchParams)
        await markConnected(h, who.did, p.slug, p.data.clientId, p.data.scope)
        log(`${who.handle} connected ${name} (${h.entry.agent.did}) to ${p.app.name}: client ${p.data.clientId}, scope ${p.data.scope}`)
        return back(`Connected ${h.entry.agent.handle} to ${p.app.name}.`)
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        log(`${who.handle}: connecting ${name} to ${p.app.name} failed: ${why}`)
        return back(`Couldn't connect ${p.app.name}: ${why.replace(/\.$/, '')}.`, true)
      }
    }
    const p = pendingConnects.get(id, who.did, name)
    if (!p) return back('That sign-in expired. Connect again.', true)
    const handle = known.agent?.handle ?? name
    const scopes = p.data.scope.split(/\s+/).filter(Boolean)
    const row = (sc: string) => {
      const set = sc.startsWith('include:') ? p.data.permissionSets[sc.slice(8).split('?')[0]] : undefined
      return `<li><code>${esc(sc)}</code>${set?.title ? ` <b>${esc(set.title)}</b>` : ''}${set?.detail ? `<br><span class="muted">${esc(set.detail)}</span>` : ''}</li>`
    }
    const body =
      `<h2>Connect ${esc(p.app.name)}</h2>` +
      `<p><b>${esc(handle)}</b> on ${esc(new URL(p.app.url).host)}</p>` +
      `<dl class="kv"><dt>Client</dt><dd><code>${esc(p.data.clientId)}</code></dd><dt>Permissions</dt><dd><ul>${scopes.map(row).join('')}</ul></dd></dl>`
    return writePage(req, res, flowPage({ title: `Connect ${p.app.name}`, steps: [], current: 0, body, action: `${agentBase(name)}/connect?${new URLSearchParams({ c: p.id })}`, submit: 'Allow', back: `${settings}?tab=tools#mcp` }))
  }

  /**
   * An agent's settings page: GET shows it, POST saves one section (the form's `action`) and comes
   * back with what happened. Only the agent's owner gets either; anyone else gets "not found".
   */
  /**
   * /agents/<name>/access/sign-in: the owner signs in again as an agent on their account, asking for what they allowed and
   * it doesn't hold yet (`?request=`: an approved scope change, else everything allowed). Opened by Approve in the chat
   * and the Inbox. It goes straight to the account's sign-in; only when a host turns that away while it may still hold
   * Languid's old metadata (a scope declared minutes ago) does it reload until the host takes it. What waited on the access
   * goes ahead once the sign-in comes back (resumeGranted).
   */
  async function scopeSignInRoute(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method === 'POST' && !logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const h = await store(name, who.did)
    const shown = displayNameOf(h.entry)
    if (!h.entry.self) return writePage(req, res, simplePage(200, 'Nothing to allow', `<p>${esc(shown)} signs in with its own password, so it has this access already.</p><p><a href="${esc(agentBase(name))}">Back to ${esc(shown)}</a></p>`))
    const did = h.entry.agent.did
    let wanted: string[]
    const requestUri = url.searchParams.get('request')
    if (requestUri) {
      const rkey = requestUri.slice(requestUri.lastIndexOf('/') + 1)
      const asked = h.approvalRequest(rkey)
      if (!asked || asked.uri !== requestUri || !h.approvalOf(rkey)?.value.approved) return writePage(req, res, simplePage(404, 'Nothing to allow', `<p>That request isn't approved. Answer it in your <a href="/inbox">Inbox</a>.</p>`))
      const change = asked.value.scopeChange ?? (await checkScopeChange(JSON.parse(asked.value.arguments || '{}'), (nsid) => lexiconPublished(nsid, reads.view().pds)).catch(() => undefined))
      wanted = change ? await scopesToSignIn(h, change) : []
      if (wanted.length) keepScopes(did, wanted)
    } else {
      const granted = (await protocol?.granted?.(did).catch(() => undefined))?.scope ?? ''
      wanted = expandScopes(reads.view().oauthScopes?.allowed?.[did] ?? []).filter((x) => !grantCovers(granted, x, did))
      // A service's other scopes (Colibri's posting) go in the sign-in too.
      if (wanted.length) keepScopes(did, wanted)
    }
    if (!wanted.length) {
      // Already granted: whatever waited on it goes ahead now (2026-12-03: Void waited on access it had).
      const granted = (await protocol?.granted?.(did).catch(() => undefined))?.scope
      void resumeGranted(did, granted).catch(() => undefined)
      return writePage(req, res, simplePage(200, 'Nothing to allow', `<p>${esc(shown)} has this access already, and gets a message to try again.</p><p><a href="${esc(agentBase(name))}">Back to ${esc(shown)}</a></p>`))
    }
    // Declared while running, or added by a deploy: a host may still hold the metadata from before. Try anyway (its copy may
    // be newer than the declaration), and only when it turns the sign-in away, reload until it takes it.
    const declared = { ...(reads.view().oauthScopes?.clientAt ?? {}), ...(reads.view().oauthScopes?.declared ?? {}) }
    const fresh = wanted.some((x) => declared[x] && Date.parse(declared[x]) + METADATA_CACHE_MS > Date.now())
    log(`${who.handle} signs in again as ${h.entry.agent.handle} to allow ${wanted.join(' ')} for ${name}`)
    try {
      const page = h.entry.linked
        ? await logins!.startWeb(h.entry.agent.handle, serviceOrigin(), undefined, 'link-agent', who.did, undefined, undefined, undefined, who.did)
        : await logins!.startWeb(did, serviceOrigin(), agentBase(name), undefined, undefined, undefined, undefined, undefined, who.did)
      return writePage(req, res, page)
    } catch (e: unknown) {
      if (fresh) {
        const again = `${agentBase(name)}/access/sign-in${requestUri ? `?request=${encodeURIComponent(requestUri)}` : ''}`
        return writePage(req, res, simplePage(200, 'Opening your sign-in', `<p>Signing in as ${esc(h.entry.agent.handle)}.</p><p><a href="${esc(again)}">Try now</a></p>`, { refresh: `15; url=${again}` }))
      }
      return writePage(req, res, simplePage(502, 'Sign-in didn’t open', `<p>${esc(e instanceof LoginError ? sentence(e.message) : `Couldn't open ${h.entry.agent.handle}'s sign-in page. Try again in a minute.`)}</p><p><a href="${esc(url.pathname + url.search)}">Try again</a></p>`))
    }
  }

  /**
   * An agent's Colibri settings (src/colibri-page.ts): where it may post, by Space and channel, and whether it may join
   * and leave. Whoever owns the agent in Languid sets them (for Void, Void's own account); nobody else is asked.
   */
  /** The time zone the signed-in person's browser told us (the languid_tz cookie), if it's a real one. */
  function ownerZoneCookie(req: http.IncomingMessage): string | undefined {
    const raw = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    try {
      const z = raw ? decodeURIComponent(raw) : undefined
      return z && validZone(z) ? z : undefined
    } catch {
      return undefined
    }
  }

  async function colibriSettingsRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string, spaceId?: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const h = await store(name, who.did)
    const path = spaceId ? colibriSpacePath(agentBase(name), spaceId) : `${agentBase(name)}/settings/colibri`
    if (spaceId !== undefined && !spaceId.startsWith('did:')) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      // Back to the Space's page for a change in a Space, else the overview.
      const changed = form.get('space')
      const back = changed?.startsWith('did:') ? colibriSpacePath(agentBase(name), changed) : `${agentBase(name)}/settings/colibri`
      const next = changeColibriSettings(h.colibriSettings(), {
        space: form.get('space') ?? undefined,
        channel: form.get('channel') ?? undefined,
        level: form.get('level') ?? undefined,
        toggle: form.get('toggle') ?? undefined,
        value: form.get('value') ?? undefined,
        instructions: form.get('instructions') ?? undefined,
        quiet: form.get('quiet') ?? undefined,
      })
      // The owner's time zone, for times in Colibri turns: their browser's, as of this save.
      const zone = ownerZoneCookie(req)
      if (next && zone) next.zone = zone
      if (!next) {
        issueNotice(who.did, back, 'error', 'That change isn’t one this page makes.')
        return seeOther(res, back)
      }
      await withLock(h.entry.name, () => h.updateConfig({ colibri: next }))
      log(`${h.entry.name}: Colibri settings changed`)
      colibriListener.refresh(h.entry.name)
      return seeOther(res, back)
    }
    let settings = h.colibriSettings()
    // Times in Colibri turns are in the owner's zone: kept the first time they open this page.
    const zone = ownerZoneCookie(req)
    if (zone && !settings.zone && h.configTrusted) {
      settings = { ...settings, zone }
      const next = settings
      await withLock(h.entry.name, () => h.updateConfig({ colibri: next })).catch((e: unknown) => log(`${h.entry.name}: Colibri time zone not saved: ${e instanceof Error ? e.message : e}`))
    }
    const call = colibriAs({ did: h.entry.agent.did, session: h.session, pds: reads.view().pds })
    let spaces: ColibriPageView['spaces'] = []
    let unreachable: string | undefined
    try {
      const r = (await call(COLIBRI.listCommunities, { method: 'GET' })) as { communities?: { did: string; name?: string; handle?: string }[] }
      spaces = await Promise.all(
        (r?.communities ?? []).filter((c) => !spaceId || c.did === spaceId).map(async (c) => {
          const ch = (await call(COLIBRI.listChannels, { method: 'GET', params: { community: c.did } }).catch(() => ({}))) as { channels?: { space: string; type: string; name?: string }[] }
          const mine = settings.spaces?.[c.did]
          return {
            did: c.did,
            name: c.name ?? c.handle ?? c.did,
            ...(c.handle ? { handle: c.handle } : {}),
            default: readLevel(mine?.default) ?? 'off',
            channels: (ch.channels ?? []).filter((x) => x.type === COLIBRI.textChannel).map((x) => {
              const level = readLevel(mine?.channels?.[x.space])
              return { space: x.space, name: x.name ?? x.space, ...(level ? { level } : {}) }
            }),
            threads: spaceSwitch(settings, c.did, 'threads'),
            typing: spaceSwitch(settings, c.did, 'typing'),
            instructions: mine?.instructions ?? '',
            ...(mine?.quiet !== undefined ? { quiet: mine.quiet } : {}),
          }
        }),
      )
    } catch (e) {
      log(`${h.entry.name}: Colibri Spaces not read: ${e instanceof Error ? e.message : e}`)
      unreachable = 'Colibri didn’t answer. Try again in a minute.'
    }
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), req.method === 'GET')
    // An agent on its owner's account whose sign-in lacks some of Colibri's access (threads and reactions since 2026-12-05).
    const grant = h.entry.self ? await protocol?.granted?.(h.entry.agent.did).catch(() => undefined) : undefined
    const signIn = !!grant && !grantedExtras(grant.scope).some((e) => e.id === 'colibri')
    if (spaceId) {
      const space = spaces[0]
      if (!space) return writePage(req, res, unreachable ? simplePage(502, 'Colibri didn’t answer', `<p>${esc(unreachable)}</p>`) : notFoundPage(url.pathname))
      return writePage(req, res, colibriSpacePage({ agent: displayNameOf(h.entry), base: agentBase(name), space, ...(error ? { notice: { text: error, error: true } } : {}) }))
    }
    return writePage(
      req,
      res,
      colibriSettingsPage({ agent: displayNameOf(h.entry), base: agentBase(name), spaces, ...(signIn ? { signIn } : {}), join: settings.join !== false, leave: settings.leave !== false, ...(unreachable ? { unreachable } : {}), ...(error ? { notice: { text: error, error: true } } : {}) }),
    )
  }

  async function agentSettingsRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    // Read again when going back: changing its handle moves the page.
    const settingsPath = () => `${agentBase(name)}/settings`
    const path = settingsPath()
    /** A form on Settings → Apps (src/apps-page.ts) says where to come back to. */
    let returnTo: string | undefined
    // A field that saves as you change it (form[data-autosave], FORMS_JS) asks for JSON: what happened, and where the page is now.
    const autosave = /application\/json/.test(req.headers.accept ?? '')
    const back = (notice: { text: string; error?: boolean }, section: string) => {
      if (autosave) return sendJson(res, notice.error ? 400 : 200, { ok: !notice.error, text: notice.text, at: settingsPath() })
      if (returnTo) {
        issueNotice(who.did, returnTo, notice.error ? 'error' : 'done', notice.text)
        const q = new URLSearchParams({ agent: name, ...(notice.error ? { error: notice.text } : { done: notice.text }) })
        return seeOther(res, `${returnTo}?${q}`)
      }
      const path = settingsPath()
      issueNotice(who.did, path, notice.error ? 'error' : 'done', notice.text)
      const q = new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text })
      seeOther(res, `${path}?tab=${tabOf(section)}&${q}#${section}`)
    }
    const h = await store(name, who.did)
    /** Before checking a change against the evals: how many there are and, on Languid credit, about what it costs. */
    const checkConfirm = async (change: CheckChange) => {
      const evals = await import('./evals.ts')
      const cases = await evals.gateCases({ owner: await ownerActor(who.did), agent: h.session }, h.entry)
      const section = change.kind === 'model' ? 'model' : 'instructions'
      if (!cases.length) return back({ text: 'There are no evals to check against yet.', error: true }, section)
      const available = await (await ownerModels(who.did)).getAvailable()
      const tested = change.kind === 'model' ? canonicalModelId(change.value) : `${h.config.provider}/${h.config.model}`
      const m = available.find((x) => `${x.provider}/${x.id}` === tested)
      const priced = m && connectionOf(who.did, m) === 'languid' && !flatRate(m) && m.cost && (m.cost.input || m.cost.output)
      const steps = cases.reduce((n, c) => n + c.value.steps.length, 0)
      const current = `${h.config.provider}/${h.config.model}`
      return writePage(
        req,
        res,
        evalCheckPage({
          agent: displayNameOf(h.entry),
          base: agentBase(name),
          handle: h.entry.agent.handle,
          change,
          currentModel: available.find((x) => `${x.provider}/${x.id}` === current)?.name ?? current,
          evals: cases.length,
          state: 'confirm',
          ...(priced ? { costUsd: managedPrice(checkCostUsd(steps, m.cost)) } : {}),
        }),
      )
    }
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      // The system prompt can be long: up to 100k characters, which form-encoding can triple.
      const form = new URLSearchParams(await readText(req, 512 * 1024))
      const action = form.get('action') ?? ''
      if (form.get('to') === '/settings/apps') returnTo = '/settings/apps'
      const L = SETTINGS_LIMITS
      try {
        if (action === 'name') {
          const wanted = (form.get('displayName') ?? '').replace(/\s+/g, ' ').trim()
          if ([...new Intl.Segmenter().segment(wanted)].length > L.displayName) return back({ text: `A name can be at most ${L.displayName} characters.`, error: true }, 'name')
          const before = reads.agent(name)?.displayName ?? ''
          if (wanted === before) return back({ text: 'No change to the name.' }, 'name')
          // Its public profile keeps whatever else is there (a description, an avatar); only displayName
          // changes. A self agent's profile is its owner's own: the name stays in Languid.
          if (!h.entry.self) {
            const session = await agentSession(reads.view(), h.entry)
            const old = await session
              .call('com.atproto.repo.getRecord', { params: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self' } })
              .then((r: any) => r.value as Record<string, unknown>)
              .catch(() => ({}) as Record<string, unknown>)
            const { displayName: _, ...rest } = old
            const record = { ...rest, $type: 'app.bsky.actor.profile', ...(wanted ? { displayName: wanted } : {}) }
            await session.call('com.atproto.repo.putRecord', { body: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self', record } })
          }
          const s = readState()
          if (s.agents[name]) {
            if (wanted) s.agents[name].displayName = wanted
            else delete s.agents[name].displayName
            saveState(s)
          }
          if (wanted) h.entry.displayName = wanted
          else delete h.entry.displayName
          log(`${who.handle} named ${name} "${wanted}" from settings`)
          return back({ text: wanted ? `Saved. ${wanted} is the new name.` : `Saved. The name is back to ${name}.` }, 'name')
        }
        if (action === 'handle') {
          if (isOpsAgent(reads.view(), name)) return back({ text: OPS_AGENT_KEPT, error: true }, 'handle')
          if (h.entry.self || !hostedHere(h.entry, reads.pds())) return back({ text: 'This agent’s handle is your own account’s. Change it where your account is hosted.', error: true }, 'handle')
          // A new label under the PDS's handle domain. The DID stays; the PDS updates its DID document.
          const domain = await handleDomain(reads.pds())
          let label = (form.get('handle') ?? '').trim().toLowerCase().replace(/^@/, '')
          if (label.endsWith(domain)) label = label.slice(0, -domain.length)
          if (!HANDLE_LABEL.test(label) || label.includes('--')) return back({ text: 'Handles are 3 to 20 characters: a–z, 0–9, and hyphens in the middle.', error: true }, 'handle')
          const handle = `${label}${domain}`
          if (handle === h.entry.agent.handle) return back({ text: 'No change to the handle.' }, 'handle')
          try {
            checkHandle(handle)
          } catch (e: any) {
            return back({ text: sentence(e.message), error: true }, 'handle')
          }
          return await withLock(`handle:${handle}`, async () => {
            const s = readState()
            // Agent names stay theirs too: a new agent "label" would want this handle.
            const ours = knownAccounts(s).some((a) => a.handle === handle) || (label !== name && !!s.agents[label]) || !!s.deletedAgents?.[label]
            if (ours || Object.values(s.owners ?? {}).some((o) => o.handle === handle) || (await resolveHandle(s.pds, handle))) {
              return back({ text: `${handle} is taken.`, error: true }, 'handle')
            }
            const entry = s.agents[name]
            if (!entry) return back({ text: 'That failed. Try again.', error: true }, 'handle')
            const before = entry.agent.handle
            await moveHandle(s.pds, entry.agent, handle)
            // Write the new handle into fresh state: a copy read before the PDS calls would undo what
            // was saved meanwhile (a revoked key, a sign-out).
            updateState(s, (fresh) => {
              if (fresh.agents[name]) fresh.agents[name].agent.handle = handle
            })
            h.entry.agent.handle = handle
            h.handles.set(h.entry.agent.did, handle)
            log(`${who.handle} moved ${name} from ${before} to ${handle} from settings`)
            return back({ text: `Saved. The handle is ${handle} now.` }, 'handle')
          })
        }
        if (action === 'model') {
          const value = canonicalModelId(form.get('model') ?? '')
          const at = value.indexOf('/')
          const provider = value.slice(0, at)
          const model = value.slice(at + 1)
          if (at < 1) return back({ text: 'Pick a model.', error: true }, 'model')
          const reasoning = reasoningOf(form.get('reasoning') ?? undefined)
          if (`${h.config.provider}/${h.config.model}` === value && (reasoning === undefined || reasoning === (h.config.reasoning ?? DEFAULT_REASONING))) return back({ text: 'No change to the model.' }, 'model')
          const available = await (await ownerModels(who.did)).getAvailable()
          const m = available.find((x) => x.provider === provider && x.id === model)
          if (!m) return back({ text: `This service can't call ${value}.`, error: true }, 'model')
          if (form.get('check')) return await checkConfirm({ kind: 'model', value, name: m.name, ...(reasoning !== undefined ? { reasoning } : {}) })
          await withLock(h.entry.name, () => h.setModel(provider, model))
          if (reasoning !== undefined) await withLock(h.entry.name, () => h.setReasoning(reasoning))
          log(`${who.handle} set ${name}'s model to ${value} from settings`)
          noteRecentModel(who.did, value)
          return back({ text: `Saved. ${name} uses ${m.name} now.` }, 'model')
        }
        if (action === 'prompt') {
          const prompt = (form.get('systemPrompt') ?? '').replace(/\r\n/g, '\n')
          if (!prompt.trim()) return back({ text: "The instructions can't be empty.", error: true }, 'instructions')
          if (prompt.length > L.systemPrompt) return back({ text: `The instructions are over ${L.systemPrompt.toLocaleString('en-US')} characters.`, error: true }, 'instructions')
          if (prompt === h.config.systemPrompt) return back({ text: 'No change to the instructions.' }, 'instructions')
          if (form.get('check')) return await checkConfirm({ kind: 'prompt', systemPrompt: prompt })
          await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: prompt }))
          log(`${who.handle} changed ${name}'s system prompt from settings`)
          return back({ text: `Saved. ${name} follows the new instructions from the next turn.` }, 'instructions')
        }
        if (action === 'compaction') {
          const read = (field: string, label: string, bounds: { min: number; max: number }) => {
            const raw = (form.get(field) ?? '').replace(/[,_\s]/g, '')
            if (!raw) return undefined
            const v = Number(raw)
            if (!Number.isInteger(v) || v < bounds.min || v > bounds.max) throw invalid(`${label} must be a whole number from ${bounds.min.toLocaleString('en-US')} to ${bounds.max.toLocaleString('en-US')}`)
            return v
          }
          const reserveTokens = read('reserveTokens', 'Room to leave free', L.reserveTokens)
          const keepRecentTokens = read('keepRecentTokens', 'Recent history kept', L.keepRecentTokens)
          const idle = h.config.compaction?.idle
          const compaction = { ...(reserveTokens ? { reserveTokens } : {}), ...(keepRecentTokens ? { keepRecentTokens } : {}), ...(idle ? { idle } : {}) }
          await withLock(h.entry.name, () => h.updateConfig({ compaction: Object.keys(compaction).length ? compaction : undefined }))
          log(`${who.handle} set ${name}'s compaction to ${JSON.stringify(compaction)} from settings`)
          return back({ text: Object.keys(compaction).length ? 'Saved how it handles long threads.' : 'Saved: long threads use the defaults.' }, 'long-threads')
        }
        if (action === 'idle-compaction') {
          const raw = (form.get('idleMinutes') ?? '').replace(/[,_\s]/g, '')
          const minutes = raw ? Number(raw) : undefined
          const B = IDLE_LIMITS.minutes
          if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < B.min || minutes > B.max)) throw invalid(`Minutes of quiet must be a whole number from ${B.min} to ${B.max.toLocaleString('en-US')}`)
          const on = form.get('idleEnabled') === 'on'
          const model = h.model()
          // Matching the default isn't saved, so the setting follows the model: on for Languid's credit, off for the owner's own connection.
          const fallback = hostedModel(h.entry.owner, model)
          const prev = h.config.compaction?.idle
          const idle = { ...(on !== fallback ? { enabled: on } : {}), ...(minutes ? { minutes } : {}), ...(prev?.minTokens ? { minTokens: prev.minTokens } : {}) }
          const { idle: _old, ...rest } = h.config.compaction ?? {}
          const compaction = { ...rest, ...(Object.keys(idle).length ? { idle } : {}) }
          await withLock(h.entry.name, () => h.updateConfig({ compaction: Object.keys(compaction).length ? compaction : undefined }))
          log(`${who.handle} set ${name}'s idle compaction to ${JSON.stringify(idle)} from settings`)
          return back({ text: on ? 'Saved: quiet conversations are compacted.' : "Saved: quiet conversations aren't compacted." }, 'long-threads')
        }
        if (action === 'restore-thread' || action === 'delete-thread') {
          const th = requireThread(h, form.get('thread'))
          const title = h.threadList({ archived: true }).find((t) => t.rkey === th)?.name ?? 'the thread'
          if (action === 'restore-thread') {
            await withLock(h.entry.name, () => h.setThreadArchived(th, false))
            log(`${who.handle} restored ${name}'s thread ${th} from settings`)
            return back({ text: `Restored “${title}”.` }, 'archived')
          }
          if (!h.threads.find((t) => t.rkey === th)?.value.archivedAt) return back({ text: 'Archive the thread before deleting it.', error: true }, 'archived')
          try {
            await deleteArchivedThread(h, th)
          } catch (e) {
            if (!(e instanceof XrpcHttpError) || e.status !== 409) throw e
            return back({ text: 'Stop the run in that thread before deleting it.', error: true }, 'archived')
          }
          log(`${who.handle} deleted ${name}'s thread ${th} from settings`)
          return back({ text: `Deleted “${title}”.` }, 'archived')
        }
        if (action === 'delete-tasks') {
          if (form.get('confirm') !== 'yes') return back({ text: 'Not deleted: tick the box to confirm.', error: true }, 'tasks')
          let deleted = 0
          for (const t of h.taskThreads()) {
            // A task still working, or not yet delivered, keeps its thread.
            if (runs.busy(name, t.rkey) || taskEntry(name, t.rkey)) continue
            await withLock(name, async () => {
              if (runs.busy(name, t.rkey) || pickingUp.has(runKey(name, t.rkey))) throw recoveringThread(t.rkey)
              await h.deleteThread(t.rkey)
              await h.retireChatIntent(t.rkey)
            })
            deleted++
          }
          log(`${who.handle} deleted ${deleted} task thread(s) of ${name} from settings`)
          return back({ text: `Deleted ${deleted} task thread${deleted === 1 ? '' : 's'}.` }, 'tasks')
        }
        if (action === 'jobs') {
          const on = form.get('wakeOnJobEnd') === 'on'
          await setJobWakeups(h, on, who.did)
          return back({ text: on ? `Saved: ${name} looks over jobs when they finish.` : `Saved: ${name} won’t look over finished jobs.` }, 'jobs')
        }
        if (action === 'memory') {
          const on = form.get('memoryAfter') === 'on'
          await setMemoryAfter(h, on, who.did)
          return back({ text: on ? `Saved: ${name} updates memory after conversations.` : `Saved: ${name} won’t update memory after conversations.` }, 'memory')
        }
        if (action === 'computers') {
          const wanted = new Set(form.getAll('computer'))
          for (const c of await agentComputers(who.did, name)) {
            if (wanted.has(c.name) && !c.allowed) await attachComputer(who.did, c.name, [name])
            if (!wanted.has(c.name) && c.allowed) await detachComputer(who.did, c.name, [name])
          }
          const now = (await agentComputers(who.did, name)).filter((c) => c.allowed).map((c) => c.name)
          log(`${who.handle} set ${name}'s computers to ${now.join(', ') || 'none'} from settings`)
          return back({ text: now.length ? `Saved: ${now.join(', ')}.` : 'Saved: no computers.' }, 'computers')
        }
        if (action === 'approval') {
          const mode = form.get('approval')
          if (mode !== 'ask' && mode !== 'allow' && mode !== 'auto') return back({ text: 'Pick Ask first, Allow all or Auto.', error: true }, 'approval')
          await withLock(h.entry.name, () => h.updateConfig({ approval: mode }))
          log(`${who.handle} set ${name}'s permissions to ${mode} from settings`)
          return back({ text: `Saved: ${mode === 'ask' ? 'Ask first' : mode === 'allow' ? 'Allow all' : 'Auto'}.` }, 'approval')
        }
        if (action === 'abilities') {
          // The list of abilities (abilities.ts): only rows that changed are written, so untouched ones keep their defaults.
          const said: string[] = []
          const mode = form.get('approval')
          if ((mode === 'ask' || mode === 'allow' || mode === 'auto') && mode !== permissionsOf(h)) {
            await withLock(h.entry.name, () => h.updateConfig({ approval: mode }))
            said.push(`Everything else: ${mode === 'ask' ? 'Ask' : mode === 'allow' ? 'Always' : 'Auto'}`)
          }
          const isChoice = (x: unknown): x is Choice => x === 'always' || x === 'ask' || x === 'never'
          // Limit guests (src/inbound/guard.ts): turn and spend caps for guests in chat apps, off by default.
          const limit = form.get('limitGuests')
          if ((limit === 'on' || limit === 'off') && (limit === 'on') !== h.limitGuests()) {
            await withLock(h.entry.name, () => h.updateConfig({ limitGuests: limit === 'on' ? true : undefined }))
            said.push(`Limit guests: ${limit === 'on' ? 'On' : 'Off'}`)
          }
          // Wake on Bluesky mentions (src/bsky-listen.ts): off by default.
          const wake = form.get('bskyWake')
          if ((wake === 'on' || wake === 'off') && (wake === 'on') !== h.bskyWake()) {
            await withLock(h.entry.name, () => h.setBskyWake(wake === 'on'))
            said.push(`Wake on Bluesky mentions: ${wake === 'on' ? 'On' : 'Off'}`)
          }
          // Members (AgentConfig.members): a handle typed to add, or a chip pressed to take one off.
          const addMember = String(form.get('member') ?? '').trim().replace(/^@/, '').slice(0, 253)
          const unmember = form.get('unmember')
          if (addMember || typeof unmember === 'string') {
            let members = h.members().filter((d) => d !== unmember)
            if (addMember) {
              const did = addMember.startsWith('did:') ? addMember : await resolveRepo(addMember, reads.view().pds, AbortSignal.timeout(5000)).then(
                (r) => r.did,
                (e: unknown) => {
                  log(`settings: member ${scrub(addMember, 80)} not found: ${e instanceof Error ? e.message : e}`)
                  return undefined
                },
              )
              if (!did) return back({ text: `Couldn't find ${addMember}.`, error: true }, 'abilities')
              if (did === h.entry.owner || did === h.entry.agent.did) return back({ text: `${addMember} is already ${did === h.entry.owner ? 'the owner' : 'this agent'}.`, error: true }, 'abilities')
              if (!members.includes(did)) {
                if (members.length >= 50) return back({ text: 'An agent can have at most 50 members.', error: true }, 'abilities')
                members = [...members, did]
                said.push(`Added ${addMember} to members`)
              }
            }
            if (typeof unmember === 'string' && h.members().includes(unmember)) said.push(`Removed ${await handleOfDid(unmember).catch(() => unmember)} from members`)
            await withLock(h.entry.name, () => h.updateConfig({ members: members.length ? members : undefined }))
          }
          // Who can message the agent (src/messaging.ts), and a chip pressed to take an account off its list.
          const whoMay = form.get('who')
          const unlist = form.get('unlist')
          const m = h.messaging()
          if ((whoMay === 'me' || whoMay === 'chosen' || whoMay === 'follows' || whoMay === 'anyone') && (whoMay !== m.who || unlist)) {
            const allow = (m.allow ?? []).filter((d) => d !== unlist)
            const deny = (m.deny ?? []).filter((d) => d !== unlist)
            await withLock(h.entry.name, () => h.updateConfig({ messaging: whoMay === 'me' && !allow.length && !deny.length ? undefined : { who: whoMay, ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } }))
            if (whoMay !== m.who) said.push(`Who can message ${name}: ${WHO_LABEL[whoMay]}`)
            if (unlist) said.push(`Removed ${await handleOfDid(unlist).catch(() => unlist)} from the list`)
          }
          try {
            await withLock(h.entry.name, async () => {
              let rules = [...h.policy().rules]
              for (const a of ABILITIES) {
                const c = form.get(`ab:${a.id}`)
                if (!isChoice(c) || c === abilityChoice(rules, a)) continue
                rules = setAbility(rules, a, c)
                said.push(`${a.label}: ${c === 'always' ? 'Always' : c === 'ask' ? 'Ask' : 'Never'}`)
              }
              if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
              if (said.length && JSON.stringify(rules) !== JSON.stringify(h.policy().rules)) {
                const same = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
                await h.updateConfig({ policy: same ? undefined : { rules } })
              }
            })
          } catch (e: unknown) {
            return back({ text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true }, 'abilities')
          }
          await refreshRunners(h)
          for (const computer of h.computers.keys()) {
            const now = h.rulesFor(computer)
            const next: ComputerRules = { ...now, allow: [...now.allow], deny: [...now.deny] }
            for (const r of COMPUTER_ROWS) {
              const c = form.get(`pc:${computer}:${r.id}`)
              if (!isChoice(c)) continue
              const was = toolMode(now, r.tools[0])
              if ((c === 'always' ? 'allow' : c === 'never' ? 'deny' : 'ask') === was && r.tools.every((t) => toolMode(now, t) === was)) continue
              next.allow = next.allow.filter((t) => !(r.tools as readonly string[]).includes(t))
              next.deny = next.deny.filter((t) => !(r.tools as readonly string[]).includes(t))
              if (c === 'always') next.allow.push(...r.tools)
              if (c === 'never') next.deny.push(...r.tools)
              said.push(`${r.label} on ${computer}: ${c === 'always' ? 'Always' : c === 'ask' ? 'Ask' : 'Never'}`)
            }
            if (JSON.stringify(next) !== JSON.stringify(now)) await h.setRules(computer, next)
          }
          log(`${who.handle} changed what ${name} can do from settings: ${said.join('; ') || 'nothing'}`)
          return back({ text: said.length ? `Saved what ${name} can do. ${said.join('. ')}.` : `Saved what ${name} can do.` }, 'abilities')
        }
        if (action === 'rules') {
          const computer = form.get('computer') ?? ''
          await refreshRunners(h)
          if (!h.computers.has(computer)) return back({ text: `${name} may not use a computer named ${computer}.`, error: true }, 'rules')
          const rules: ComputerRules = { allow: [], deny: [], allowCommands: [], denyCommands: [] }
          for (const tool of RULE_TOOLS) {
            const mode = form.get(`tool:${tool}`) ?? 'ask'
            if (mode === 'allow') rules.allow.push(tool)
            else if (mode === 'deny') rules.deny.push(tool)
            else if (mode !== 'ask') return back({ text: `Rules not saved: unknown choice for ${tool}.`, error: true }, 'rules')
          }
          try {
            rules.allowCommands = parseCommands(form.get('allowCommands') ?? '', 'Commands that run without asking')
            rules.denyCommands = parseCommands(form.get('denyCommands') ?? '', 'Commands it may never run')
          } catch (e: any) {
            return back({ text: `Rules not saved. ${e.message}.`, error: true }, 'rules')
          }
          await h.setRules(computer, rules)
          log(`${who.handle} set ${name}'s rules on ${computer} from settings: ${JSON.stringify(rules)}`)
          return back({ text: `Saved the rules for ${computer}. They apply to the next call.` }, 'rules')
        }
        if (action === 'policy') {
          let policy
          try {
            policy = parsePolicy(JSON.parse(form.get('policy') ?? ''))
          } catch (e: any) {
            return back({ text: `Script permissions not saved: ${e instanceof SyntaxError ? 'that is not valid JSON' : e.message}.`, error: true }, 'scripts')
          }
          if (policy.rules.length > L.policyRules) return back({ text: `Script permissions not saved: at most ${L.policyRules} rules.`, error: true }, 'scripts')
          const same = JSON.stringify(policy) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
          await withLock(h.entry.name, () => h.updateConfig({ policy: same ? undefined : policy }))
          log(`${who.handle} set ${name}'s script policy (${policy.rules.length} rules) from settings`)
          return back({ text: same ? 'Script permissions saved: they match the default.' : `Script permissions saved: ${policy.rules.length} rules.` }, 'scripts')
        }
        if (action === 'site-add' || action === 'site-remove') {
          // The agent's sites web_fetch opens without asking: the owner's own list, from Settings.
          const domain = normalizeDomain(form.get('domain'))
          if (!domain) return back({ text: 'Not saved: type a site, like github.com or *.example.com.', error: true }, 'sites')
          const add = action === 'site-add'
          try {
            await withLock(h.entry.name, async () => {
              const next = withDomain(h.fetchDomains(), domain, add)
              await h.updateConfig({ fetchDomains: next.length ? next : undefined })
            })
          } catch (e: unknown) {
            return back({ text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true }, 'sites')
          }
          log(`${who.handle} ${add ? 'allowed' : 'removed'} ${domain} for ${name}'s web fetches from settings`)
          return back({ text: add ? `Saved. ${name} reads ${domain} without asking.` : `Removed: ${domain} asks you first again.` }, 'sites')
        }
        if (action === 'grant-access') {
          // Sign in again as the agent's account, asking for the access picked here as well as what it holds.
          if (!h.entry.self) return back({ text: `${name} signs in with its own password, so it has this access already.` }, 'access')
          // Bluesky's access by name (EXTRA_SCOPES), or a scope the owner already allowed (an agent's request).
          const did = h.entry.agent.did
          const allowed = reads.view().oauthScopes?.allowed?.[did] ?? []
          const picked = expandScopes(form.getAll('scope').filter((x) => extraScope(x) || allowed.includes(x)))
          if (!picked.length) return back({ text: 'Pick the access to allow.', error: true }, 'access')
          keepScopes(did, picked)
          log(`${who.handle} allowed ${picked.join(' ')} for ${name}; signing in again as ${h.entry.agent.handle}`)
          // The sign-in page waits for hosts on its own when a scope is new to them, then opens the sign-in.
          return seeOther(res, `${agentBase(name)}/access/sign-in`)
        }
        if (action === 'service-add' || action === 'service-remove' || action === 'method-add' || action === 'method-remove') {
          const sameRule = (r: object, json: string | null) => {
            try {
              const o = JSON.parse(json ?? '')
              const keys = (x: any) => Object.keys(x).sort()
              return JSON.stringify(keys(r)) === JSON.stringify(keys(o)) && keys(r).every((k) => (r as any)[k] === o[k])
            } catch {
              return false
            }
          }
          let message = ''
          try {
            await withLock(h.entry.name, async () => {
              const rules = [...h.policy().rules]
              if (action === 'method-add') {
                const rule = xrpcRule(form.get('nsid') ?? '', form.get('effect') ?? 'allow')
                const same = rules.findIndex((r) => isXrpcRule(r) && r.xrpc === rule.xrpc)
                if (same >= 0) rules.splice(same, 1)
                rules.unshift(rule)
                if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
                message = `Saved. ${name} calls ${rule.xrpc}${rule.effect === 'approve' ? ', asking you first' : ' without asking'}.`
              } else if (action === 'method-remove') {
                const i = rules.findIndex((r) => isXrpcRule(r) && sameRule(r, form.get('rule')))
                if (i < 0) throw new Error('that rule is already gone')
                const [gone] = rules.splice(i, 1)
                message = `Removed: calling ${gone.xrpc} will ask you first again.`
              } else if (action === 'service-add') {
                const rule = serviceRule(form.get('service') ?? '', form.get('effect') ?? 'allow')
                const same = rules.findIndex((r) => isServiceRule(r) && r.service === rule.service)
                if (same >= 0) rules.splice(same, 1)
                rules.unshift(rule)
                if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
                message = `Saved. ${name}'s scripts may call ${serviceLabel(rule.service!)}${rule.effect === 'approve' ? ', asking you first' : ''}.`
              } else {
                const i = rules.findIndex((r) => isServiceRule(r) && sameRule(r, form.get('rule')))
                if (i < 0) throw new Error('that rule is already gone')
                const [gone] = rules.splice(i, 1)
                message = `Removed: calling ${serviceLabel(gone.service!)} will ask you first again.`
              }
              const same = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
              await h.updateConfig({ policy: same ? undefined : { rules } })
            })
          } catch (e: any) {
            return back({ text: `Not saved: ${e.message.replace(/^./, (c: string) => c.toLowerCase())}.`, error: true }, 'services')
          }
          log(`${who.handle} changed ${name}'s authenticated services from settings: ${message}`)
          return back({ text: message }, 'services')
        }
        if (action === 'write-add' || action === 'write-remove') {
          /** Whether a rule is the one a Remove button names, as JSON, whatever its key order. */
          const sameRule = (r: object, json: string | null) => {
            try {
              const o = JSON.parse(json ?? '')
              const keys = (x: any) => Object.keys(x).sort()
              return JSON.stringify(keys(r)) === JSON.stringify(keys(o)) && keys(r).every((k) => (r as any)[k] === o[k])
            } catch {
              return false
            }
          }
          let message = ''
          try {
            await withLock(h.entry.name, async () => {
              const rules = [...h.policy().rules]
              if (action === 'write-add') {
                const rule = writeRule(form.get('collection') ?? '', form.get('rkey') ?? '', form.get('where') ?? '', form.get('effect') ?? '')
                const same = rules.findIndex((r) => isWriteRule(r) && r.collection === rule.collection && r.rkey === rule.rkey && r.repo === rule.repo)
                if (same >= 0) rules.splice(same, 1)
                // First, so it decides before any rule further down.
                rules.unshift(rule)
                if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
                message = `Saved: its scripts may write ${rule.collection}${rule.rkey ? `/${rule.rkey}` : ''}${rule.effect === 'approve' ? ', asking you first' : ''}.`
              } else {
                const i = rules.findIndex((r) => isWriteRule(r) && sameRule(r, form.get('rule')))
                if (i < 0) throw new Error('that rule is already gone')
                const [gone] = rules.splice(i, 1)
                message = `Removed: its scripts may no longer write ${gone.collection}${gone.rkey ? `/${gone.rkey}` : ''}.`
              }
              const same = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
              await h.updateConfig({ policy: same ? undefined : { rules } })
            })
          } catch (e: any) {
            return back({ text: `Not saved: ${e.message.replace(/^./, (c: string) => c.toLowerCase())}.`, error: true }, 'writes')
          }
          log(`${who.handle} changed ${name}'s record writes from settings: ${message}`)
          return back({ text: message }, 'writes')
        }
        if (action === 'telemetry-share' || action === 'telemetry-stop') {
          const share = action === 'telemetry-share'
          try {
            if (share) await feedbackDestination()
            const sharing = await (await telemetryOf(name)).setSharing(share, who.did, reads.pds())
            log(`${who.handle} ${share ? 'shares' : 'does not share'} ${name}'s error reports from settings`)
            return back({ text: share ? `Error reports are shared with ${sharing.recipientHandle ?? sharing.recipient}.` : 'Error reports are not shared.' }, 'errors')
          } catch (e: any) {
            if (!(e instanceof TelemetryError)) throw e
            return back({ text: sentence(e.message), error: true }, 'errors')
          }
        }
        if (action === 'telemetry-clear') {
          const deleted = await (await telemetryOf(name)).clear()
          return back({ text: `Deleted ${deleted} error report${deleted === 1 ? '' : 's'}.` }, 'errors')
        }
        // Move to another account: sign in with it here; the move happens when that sign-in comes back (moveAgentTo).
        if (action === 'move') {
          const account = (form.get('account') ?? '').trim().replace(/^@/, '').slice(0, 253)
          const refused = transferRefusal(reads.view(), name, who.did, '')
          if (refused) return back({ text: refused, error: true }, 'move')
          if (!account || !logins) return back({ text: 'Type the handle of the account to move it to.', error: true }, 'move')
          try {
            return writePage(req, res, await logins.startWeb(account, req.headers.origin, undefined, 'move-agent', who.did, undefined, undefined, name))
          } catch (e: unknown) {
            return back({ text: (e instanceof LoginError ? sentence(e.message) : `Couldn't open ${account}'s sign-in page. Try again in a minute.`).slice(0, 200), error: true }, 'move')
          }
        }
        if (action === 'delete') {
          if (isOpsAgent(reads.view(), name)) return back({ text: OPS_AGENT_KEPT, error: true }, 'delete')
          const handle = h.entry.agent.handle
          const typed = (form.get('confirm') ?? '').trim().replace(/^@/, '').toLowerCase()
          if (typed !== handle.toLowerCase()) return back({ text: `Not deleted: type ${handle} to confirm.`, error: true }, 'delete')
          const purgeAfter = await withLock(name, async () => {
            // Stop its runs first, so nothing writes while its account goes.
            for (const r of runs.list()) if (r.agent === name && r.status === 'running') await runs.controls(r.id)?.stop(true)
            const { purgeAfter } = await deactivateAgent(readState(), name)
            workIndex.purge(h.entry.space)
            discord.forgetAgent(name)
            telegram.forgetAgent(name)
            stores.delete(name)
            loadedStores.delete(name)
            storeSpaces.delete(name)
            telemetries.delete(name)
            wakeupRetry.delete(name)
            return purgeAfter
          })
          log(`${who.handle} deleted ${name} (${h.entry.agent.did}) from settings; its account is deactivated until ${purgeAfter.toISOString()}`)
          const deletedName = displayNameOf(h.entry).slice(0, 80)
          issueNotice(who.did, '/', 'deleted', deletedName)
          const q = new URLSearchParams({ deleted: deletedName })
          return seeOther(res, `/?${q}`)
        }
        if (action.startsWith('mcp-') || action === 'connect-app') {
          const r = await mcpAction(h, who.did, action, form)
          if ('redirect' in r) {
            return seeOther(res, r.redirect)
          }
          return back(r, action === 'mcp-local-add' || (h.mcp as AgentMcp).servers().find((x) => x.slug === form.get('slug'))?.computer ? 'mcp-local' : 'mcp')
        }
        if (action === 'check-start') {
          // Check a model or instructions change against the agent's evals, on scratch copies of it.
          const kind = form.get('kind')
          const section = kind === 'prompt' ? 'instructions' : 'model'
          let change: { model?: string; systemPrompt?: string }
          if (kind === 'model') {
            const value = form.get('model') ?? ''
            const available = await (await ownerModels(who.did)).getAvailable()
            if (!available.some((x) => `${x.provider}/${x.id}` === value)) return back({ text: `This service can't call ${value}.`, error: true }, section)
            change = { model: value }
          } else if (kind === 'prompt') {
            const prompt = (form.get('systemPrompt') ?? '').replace(/\r\n/g, '\n')
            if (!prompt.trim() || prompt.length > L.systemPrompt) return back({ text: 'Those instructions can’t be saved, so there’s nothing to check.', error: true }, section)
            change = { systemPrompt: prompt }
          } else return back({ text: 'Unknown action.', error: true }, 'model')
          const evals = await import('./evals.ts')
          const readers = { owner: await ownerActor(who.did), agent: h.session }
          const cases = await evals.gateCases(readers, h.entry)
          if (!cases.length) return back({ text: 'There are no evals to check against yet.', error: true }, section)
          const budget = h.config.evals?.dailyTrials ?? evals.DEFAULT_DAILY_TRIALS
          const used = await evals.trialsToday(h.session, h.entry)
          const wanted = cases.length * CHECK_TRIALS
          if (used + wanted > budget) return back({ text: `That's ${wanted} trials, and ${used} of today's ${budget} are used. Raise the limit on the Evals page, or check tomorrow.`, error: true }, section)
          let started!: (uri: string) => void
          let failed!: (e: unknown) => void
          const uri = new Promise<string>((ok, no) => ((started = ok), (failed = no)))
          void withSource('eval', () => evals
            .evalAgent(readState(), h.entry, cases, { authority: readers.owner, agent: h.session, writer: readers.owner }, {
              models: h.models,
              trials: CHECK_TRIALS,
              gate: true,
              ...(change.model ? { model: change.model } : {}),
              ...(change.systemPrompt !== undefined ? { changes: { systemPrompt: change.systemPrompt } } : {}),
              onStart: started,
            }))
            .catch((e) => {
              failed(e)
              log(`eval check for ${name} failed: ${e?.message ?? e}`)
            })
          let run: string
          try {
            run = (await uri).split('/').pop()!
          } catch (e: any) {
            return back({ text: sentence(e?.message ?? 'The check could not start.'), error: true }, section)
          }
          log(`${who.handle} checked ${name} against ${cases.length} eval(s) with ${change.model ? `model ${change.model}` : 'new instructions'} (${run})`)
          const reasoning = form.get('reasoning')
          return seeOther(res, `${settingsPath()}?${new URLSearchParams({ check: run, ...(reasoning ? { reasoning } : {}) })}`)
        }
        if (action === 'check-apply') {
          // Switch anyway: make the change a check tried, read back from its run.
          const rkey = form.get('run') ?? ''
          const evals = await import('./evals.ts')
          const { runs } = await evals.runsOf({ owner: await ownerActor(who.did), agent: h.session }, h.entry)
          const r = runs.find((x) => x.rkey === rkey && x.by === 'owner')
          if (!r) return back({ text: 'That check is gone. Check again.', error: true }, 'model')
          const prompt = r.value.changes?.systemPrompt
          if (typeof prompt === 'string') {
            await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: prompt }))
            log(`${who.handle} changed ${name}'s system prompt after an eval check (${rkey})`)
            return back({ text: 'Saved the instructions. They apply from the next turn.' }, 'instructions')
          }
          const value = canonicalModelId(String(r.value.target?.model ?? ''))
          const at = value.indexOf('/')
          const available = await (await ownerModels(who.did)).getAvailable()
          const m = available.find((x) => `${x.provider}/${x.id}` === value)
          if (at < 1 || !m) return back({ text: `This service can't call ${value}.`, error: true }, 'model')
          const reasoning = reasoningOf(form.get('reasoning') ?? undefined)
          await withLock(h.entry.name, () => h.setModel(value.slice(0, at), value.slice(at + 1)))
          if (reasoning !== undefined) await withLock(h.entry.name, () => h.setReasoning(reasoning))
          log(`${who.handle} set ${name}'s model to ${value} after an eval check (${rkey})`)
          noteRecentModel(who.did, value)
          return back({ text: `Saved: ${displayNameOf(h.entry)} now uses ${m.name}.` }, 'model')
        }
        if (action === 'policy-default') {
          await withLock(h.entry.name, () => h.updateConfig({ policy: undefined }))
          log(`${who.handle} reset ${name}'s script policy from settings`)
          return back({ text: `Script permissions saved. ${name} uses the default rules.` }, 'scripts')
        }
        return back({ text: 'Unknown action.', error: true }, 'model')
      } catch (e: any) {
        if (!(e instanceof XrpcHttpError)) log(`settings ${action} for ${name} failed: ${e?.stack ?? e}`)
        return back({ text: e instanceof XrpcHttpError ? sentence(e.message) : 'That failed. Try again.', error: true }, 'model')
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))

    const checkKey = url.searchParams.get('check')
    if (checkKey) {
      const evals = await import('./evals.ts')
      const readers = { owner: await ownerActor(who.did), agent: h.session }
      const { runs, results } = await evals.runsOf(readers, h.entry)
      const r = runs.find((x) => x.rkey === checkKey && x.by === 'owner')
      if (!r) return writePage(req, res, notFoundPage(url.pathname))
      const named = new Map((await evals.agentCases(readers, h.entry)).map((c) => [c.uri, c]))
      // A gate run lists the owner's cases it ran; held-out ones show only in its summary.
      const tried: { uri: string }[] = (r.value.cases ?? []).filter((c: any) => evals.authorOfRef(c, h.entry) === 'owner')
      const total = tried.length + (r.value.holdout?.cases ?? 0)
      const available = await (await ownerModels(who.did)).getAvailable()
      const nameOf = (value: string) => available.find((x) => `${x.provider}/${x.id}` === canonicalModelId(value))?.name ?? value
      const reasoning = url.searchParams.get('reasoning') ?? undefined
      const change: CheckChange =
        typeof r.value.changes?.systemPrompt === 'string'
          ? { kind: 'prompt', systemPrompt: r.value.changes.systemPrompt }
          : { kind: 'model', value: String(r.value.target?.model ?? ''), name: nameOf(String(r.value.target?.model ?? '')), ...(reasoning ? { reasoning } : {}) }
      const shown = evals.shownEvalRun(r.value)
      const state = shown.status === 'running' ? 'running' : shown.status === 'error' ? 'error' : 'done'
      return writePage(
        req,
        res,
        evalCheckPage({
          agent: displayNameOf(h.entry),
          base: agentBase(name),
          handle: h.entry.agent.handle,
          change,
          currentModel: nameOf(`${h.config.provider}/${h.config.model}`),
          evals: total,
          state,
          run: r.rkey,
          ...(state === 'done'
            ? {
                outcome: checkOutcome(
                  r.uri,
                  tried.map((c) => ({ uri: c.uri, name: named.get(c.uri)?.value.name ?? c.uri.split('/').pop()! })),
                  results,
                  r.value.trials ?? CHECK_TRIALS,
                  r.value.holdout,
                ),
              }
            : {}),
          ...(r.value.error ? { error: r.value.error } : {}),
        }),
      )
    }

    const models = await offeredTo(who.did, name, await keepRunnable(h, who.did))
    // Lists the agent's computers from the PDS (a second refreshRunners here listed them twice).
    const computers = await agentComputers(who.did, name)
    const telemetry = await telemetryOf(name).then((t) => t.status()).catch((e: any) => {
      log(`${name}'s error reports unreadable: ${e?.message ?? e}`)
      return undefined
    })
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), consume)
    return writePage(
      req,
      res,
      agentSettingsPage({
        agent: name,
        ...(reads.agent(name)?.displayName ? { displayName: reads.agent(name)!.displayName } : {}),
        handle: h.entry.agent.handle,
        ...(isOpsAgent(reads.view(), name) ? { opsAccount: true } : {}),
        ...(h.entry.self ? { ownAccount: true } : {}),
        handleEditable: !h.entry.self && !isOpsAgent(reads.view(), name) && hostedHere(h.entry, reads.pds()),
        handleDomain: await ownerDomain().catch(() => h.entry.agent.handle.slice(h.entry.agent.handle.indexOf('.'))),
        did: h.entry.agent.did,
        ...(url.searchParams.get('tab') ? { tab: url.searchParams.get('tab')! } : {}),
        model: { provider: h.config.provider, id: h.config.model },
        reasoning: h.config.reasoning ?? DEFAULT_REASONING,
        models: models.map((m) => ({ provider: m.provider, id: m.id, name: m.name, contextWindow: m.contextWindow, connection: connectionOf(who.did, m) })),
        recentModels: canonicalModelIds(reads.preferences(who.did)?.recentModels),
        houseModels: houseModels(),
        systemPrompt: h.config.systemPrompt,
        compaction: h.config.compaction ?? {},
        idleDefault: (() => {
          try {
            return hostedModel(h.entry.owner, h.model())
          } catch {
            return false
          }
        })(),
        limits: h.compactionSettings(),
        ...(await (async () => {
          const ms = await withLock(h.entry.name, () => migrated(h))
          return { wakeOnJobEnd: ms.some((m) => m.value.trigger?.type === 'jobEnd' && m.value.enabled), memoryAfter: ms.some((m) => isMemoryMachine(m.value) && m.value.enabled) }
        })()),
        approval: permissionsOf(h),
        computers,
        rules: computers.filter((c) => c.allowed).map((c) => ({ computer: c.name, rules: h.rulesFor(c.name) })),
        blocks: [...h.blocks.values()].map((b) => b.value),
        ...(h.config.policy === undefined ? {} : { policy: JSON.stringify(h.config.policy, null, 2) }),
        defaultPolicy: JSON.stringify(DEFAULT_POLICY, null, 2),
        policyRules: h.policy().rules,
        messaging: await (async () => {
          const m = h.messaging()
          const named = (ds: string[] = []) => Promise.all(ds.map(async (did) => ({ did, handle: await handleOfDid(did).catch(() => did) })))
          return { who: m.who, allow: await named(m.allow), deny: await named(m.deny) }
        })(),
        spaces: { groups: groups?.memberOf(h.entry.agent.did) ?? [], colibri: colibriEnabled() && !!h.entry.colibri },
        members: await Promise.all(h.members().map(async (did) => ({ did, handle: await handleOfDid(did).catch(() => did) }))),
        limitGuests: h.limitGuests(),
        bskyWake: h.bskyWake(),
        // A row of the list of abilities (abilities.ts) shows there, not again under More rules.
        writeRules: h.policy().rules.filter((r) => isWriteRule(r) && !ABILITIES.some((a) => ruleOf(a, r))),
        serviceRules: h.policy().rules.filter(isServiceRule),
        methodRules: h.policy().rules.filter(isXrpcRule),
        ...(h.entry.self
          ? await (async () => {
              // What the account's sign-in grants beyond running the agent, what its owner allowed and it doesn't have yet, and Bluesky's offers.
              const grant = await protocol?.granted?.(h.entry.agent.did).catch(() => undefined)
              const held = new Set(grant ? grant.scope.split(' ') : [])
              const base = new Set(SELF_AGENT_SCOPE.split(' ').filter((x) => !EXTRA_SCOPES.some((e) => e.scope === x)))
              const declared = reads.view().oauthScopes?.declared ?? {}
              const has = (x: string) => held.has(x) || grantedExtras(grant?.scope ?? '').some((e) => e.scope === x) || (!!grant && grantCovers(grant.scope, x, h.entry.agent.did))
              const items: { scope: string; what: string; granted: boolean; readyAt?: string }[] = []
              const whole = grantedExtras(grant?.scope ?? '')
              for (const e of EXTRA_SCOPES) items.push({ scope: e.id, what: e.what, granted: whole.some((g) => g.id === e.id) })
              for (const x of [...held].filter((x) => Object.hasOwn(declared, x) && !base.has(x) && !EXTRA_SCOPES.some((e) => e.scope === x))) items.push({ scope: x, what: describeScope(x), granted: true })
              for (const x of reads.view().oauthScopes?.allowed?.[h.entry.agent.did] ?? []) {
                // A method of a service with a row of its own (Colibri, Bluesky chat) shows as that row.
                if (has(x) || items.some((i) => i.scope === x) || extraScope(x)) continue
                items.push({ scope: x, what: describeScope(x), granted: false })
              }
              return { access: items, accessKnown: !!grant }
            })()
          : {}),
        fetchDomains: h.fetchDomains(),
        taskThreads: h.taskThreads().length,
        archivedThreads: h.threadList({ archived: true }).filter((t) => t.archived).map((t) => ({ rkey: t.rkey, name: t.name, updatedAt: t.updatedAt, archivedAt: t.archivedAt ?? t.updatedAt })),
        // Tools is on the one page now: servers not checked lately are checked in the background, not waited on.
        mcp: await mcpView(h, who.did, computers, { cachedOnly: true }),
        ...(telemetry ? { telemetry } : {}),
        ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }

  // Machines (src/machines.ts), for XRPC, the old schedule methods and the Machines tab alike.
  type Store = Awaited<ReturnType<typeof store>>
  /** Old schedules and wakeOnJobEnd become Machines before anything reads or changes Machines. Under the agent lock. */
  async function migrated(h: Store) {
    const schedules = await h.repo.list<Schedule>(NSID.schedule)
    if (schedules.length || h.config.wakeOnJobEnd !== undefined) await migrateLegacy(h, schedules)
    // Only Machines the service wrote (store.ts trustSignedRecords).
    const machines = (await h.repo.list<Machine>(NSID.machine)).filter((m) => h.controlTrusted(m))
    h.remember(machines)
    return machines
  }
  /** A Machine's model must be one its owner can run, as in the chat's model picker. */
  async function checkMachineModel(owner: string, model: Machine['model']) {
    if (!model) return
    const available = await (await ownerModels(owner)).getAvailable()
    if (!available.some((m) => m.provider === model.provider && m.id === model.id)) throw invalid(`${model.provider}/${model.id} isn't a model you can run here`)
  }
  async function createMachine(h: Store, input: any, owner: string, madeBy?: 'agent', madeIn?: { thread: string; call: string }) {
    let value: Machine
    try { value = { ...validateMachine(input, owner), ...(madeBy ? { madeBy } : {}), ...(madeBy && madeIn ? { madeIn: { thread: madeIn.thread.slice(0, 64), call: madeIn.call.slice(0, 128) } } : {}) } } catch (e: any) { throw invalid(e.message) }
    await checkMachineModel(owner, value.model)
    return withLock(h.entry.name, async () => {
      const key = tid()
      await migrated(h)
      await h.repo.create(NSID.machine, { $type: NSID.machine, ...h.seal(NSID.machine, key, value) }, key)
      const record = await h.repo.get<Machine>(NSID.machine, key)
      if (record) h.remember([record])
      syncHook(h.entry.name, key, value.trigger)
      return { machine: record }
    })
  }
  /**
   * A routine's link (src/webhooks.ts) follows its trigger: one is made when it runs when its link is
   * called and has none, and dropped when it no longer does (or is deleted). `fresh` makes a new one,
   * so the old link stops working.
   */
  function syncHook(agent: string, rkey: string, trigger: Machine['trigger'] | undefined, fresh = false) {
    const had = hookFor(peekState().webhooks, agent, rkey)
    const wants = trigger?.type === 'webhook'
    if (wants && had && !fresh) return
    if (!wants && !had) return
    updateState(readState(), (s) => {
      const hooks = (s.webhooks ??= {})
      for (const [k, e] of Object.entries(hooks)) if (e.agent === agent && e.rkey === rkey) delete hooks[k]
      if (wants) {
        const id = newHookId()
        hooks[hookHash(id)] = { agent, rkey, id: sealHookId(id), createdAt: new Date().toISOString() }
      }
    })
  }
  /** A routine's link as its page shows it, when it has one. */
  function hookUrlOf(agent: string, rkey: string): string | undefined {
    const had = hookFor(peekState().webhooks, agent, rkey)
    if (!had) return undefined
    try {
      return `${'origin' in signIn ? signIn.origin : (opts.url ?? DEFAULT_SERVICE)}/hooks/${openHookId(had[1].id)}`
    } catch {
      return undefined
    }
  }
  /** Requests with no delivery id, by routine and body, in the last 10 minutes: the same one again runs once. */
  const hookBodies = new Map<string, number>()
  /**
   * POST /hooks/<id>: a request to a routine's link starts one run, with the body after its message as
   * untrusted data. 202 once it's queued (the sweep starts it, with the usual backoff); 404 for a link
   * that isn't there or a routine that's off; 413 over 32 KB; 429 past its daily limit.
   */
  async function hookRequest(id: string, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const reply = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers })
      res.end(JSON.stringify(body))
    }
    if (req.method !== 'POST') return reply(405, { error: 'MethodNotAllowed', message: 'send a POST' }, { allow: 'POST' })
    const retry = limit('pages', ip)
    if (retry) return tooMany(res, retry)
    const entry = peekState().webhooks?.[hookHash(id)]
    const notFound = () => reply(404, { error: 'NotFound', message: 'no routine at this link, or it is off' })
    if (!entry || !reads.agent(entry.agent)) return notFound()
    let body: string
    try {
      body = await readText(req, WEBHOOK_MAX_BODY)
    } catch (e) {
      if (e instanceof XrpcHttpError) return reply(e.status, { error: e.error, message: e.message })
      throw e
    }
    const h = await store(entry.agent, null)
    const out = await withLock(entry.agent, async () => {
      const m = h.recordsOf<Machine>(NSID.machine).find((x) => x.rkey === entry.rkey)
      if (!m || !h.controlTrusted(m) || m.value.trigger?.type !== 'webhook' || m.value.enabled !== true || m.value.authorizedBy !== h.entry.owner) return 'gone' as const
      if (runsToday(m, h.recordsOf<Wakeup>(NSID.wakeup), Date.now()) >= m.value.dailyRuns) return 'full' as const
      const d = deliveryOf(m.uri, req.headers, body, Date.now(), hookBodies)
      if (d.repeat) return 'repeat' as const
      const header = (n: string) => (typeof req.headers[n] === 'string' ? (req.headers[n] as string).slice(0, 100) : undefined)
      const prompt = webhookPrompt(m.value.goal, { method: 'POST', contentType: header('content-type'), event: header('x-github-event') ?? header('x-event'), delivery: d.delivery?.slice(0, 100) }, body)
      return (await fireNow(h, d.key, m, prompt)) ? ('queued' as const) : ('repeat' as const)
    })
    if (out === 'gone') return notFound()
    if (out === 'full') return reply(429, { error: 'RateLimitExceeded', message: 'this routine has run as many times today as its daily limit allows' }, { 'retry-after': '3600' })
    if (out === 'queued') {
      log(`routine link for ${entry.agent}/${entry.rkey}: queued a run`)
      setTimeout(() => void tickWakeups(), 0).unref?.()
    }
    return reply(202, { ok: true, ...(out === 'repeat' ? { repeat: true } : {}) })
  }
  /** The 404 for a missing Machine; the wakeup methods (ScheduleNotFound) say wakeup, the word their callers use. */
  function machineNotFound(code: string) {
    return new XrpcHttpError(404, code, code === 'ScheduleNotFound' ? "that wakeup doesn't exist, or belongs to another agent" : 'no such routine')
  }
  async function updateMachine(h: Store, rkey: unknown, input: any, owner: string, notFound = 'MachineNotFound') {
    if (typeof rkey !== 'string' || !rkey) throw invalid('rkey is required')
    if (input?.model !== undefined && input.model !== null) await checkMachineModel(owner, input.model)
    return withLock(h.entry.name, async () => {
      await migrated(h)
      const m = await h.repo.get<Machine>(NSID.machine, rkey)
      if (!m || !h.controlTrusted(m)) throw machineNotFound(notFound)
      let value: Machine
      try { value = validateMachine(input, owner, m.value) } catch (e: any) { throw invalid(e.message) }
      const sealed = h.seal(NSID.machine, rkey, value)
      const ref = await h.repo.put(NSID.machine, rkey, { $type: NSID.machine, ...sealed })
      const record = { ...m, ...ref, value: sealed }
      h.remember([record])
      syncHook(h.entry.name, rkey, value.trigger)
      return { machine: record }
    })
  }
  // Runs already made stay work: deleting stops only future ones.
  async function deleteMachine(h: Store, rkey: unknown, notFound = 'MachineNotFound') {
    if (typeof rkey !== 'string' || !rkey) throw invalid('rkey is required')
    return withLock(h.entry.name, async () => {
      await migrated(h)
      const gone = await h.repo.get<Machine>(NSID.machine, rkey)
      if (!gone) throw machineNotFound(notFound)
      await h.repo.delete(NSID.machine, rkey)
      h.forget(NSID.machine, rkey)
      syncHook(h.entry.name, rkey, undefined)
      return {}
    })
  }
  /**
   * /admin/signups: what an agent's owner did with it, counted from its store. Never any text: how many
   * messages they sent (not Machine runs or task results), in how many chats, through which client,
   * replies that failed, and the Machines they made (the memory Machine every first agent gets left out).
   */
  async function agentActivity(name: string, open: boolean): Promise<AgentActivity> {
    const owner = reads.view().agents[name]?.owner
    const h = loadedStores.get(name) ?? (open ? await store(name, null) : undefined)
    if (!h || !owner) return { name, loaded: false, messages: 0, threads: 0, via: {}, failedReplies: 0, machines: 0, machinesOn: 0 }
    const sent = h.messages.filter((m) => m.value.role === 'user' && m.value.author === owner && !m.value.wakeup && !m.value.task)
    const via: Record<string, number> = {}
    for (const m of sent) via[m.value.via ?? 'other'] = (via[m.value.via ?? 'other'] ?? 0) + 1
    const machines = (await h.repo.list<Machine>(NSID.machine)).filter((m) => h.controlTrusted(m) && m.value.name !== MEMORY_MACHINE.name && m.value.name !== 'Memory keeper')
    const times = sent.map((m) => m.value.createdAt).sort()
    return {
      name, loaded: true, messages: sent.length, threads: new Set(sent.map((m) => m.value.thread)).size, via,
      ...(times.length ? { firstMessageAt: times[0], lastMessageAt: times.at(-1) } : {}),
      failedReplies: h.messages.filter((m) => m.value.role === 'assistant' && m.value.stopReason === 'error').length,
      machines: machines.length, machinesOn: machines.filter((m) => m.value.enabled !== false && m.value.trigger).length,
    }
  }
  /** Each Machine with its runs today and its latest run; and every Machine's runs, newest first. */
  async function machinesOf(h: Store) {
    const machines = await withLock(h.entry.name, () => migrated(h))
    // Messages come from the store, which holds them all already. Listing every message from the PDS on
    // each view made a second copy of the agent's whole history per request; a few quick switch clicks
    // (each reloading this page) are the likely cause of the host running out of memory on 2026-11-29.
    const wakeups = await h.repo.list<Wakeup>(NSID.wakeup)
    const messages = h.messages
    h.remember([...wakeups])
    const pending = new Set(pendingWakeups(wakeups, messages).map((w) => w.uri))
    const threadNames = new Map(h.threadList({ runs: true, archived: true }).map((t) => [t.rkey, t.name]))
    const runOf = (m: SpaceRecord<Machine>, w: SpaceRecord<Wakeup>) => {
      const status = (!pending.has(w.uri) ? 'done' : parked(h, w.value.thread) ? 'waiting' : 'pending') as 'done' | 'waiting' | 'pending'
      const sourceTitle = w.value.sourceThread ? threadNames.get(w.value.sourceThread) : undefined
      const changes = blockChanges(h.calls, h.results, w.value.thread)
      const note = status === 'done' ? runNote(messages, w) : undefined
      return {
        wakeup: w,
        status,
        ...(w.value.sourceThread && sourceTitle !== undefined ? { sourceThread: { rkey: w.value.sourceThread, title: sourceTitle || w.value.sourceThread } } : {}),
        ...(changes.length ? { changes } : {}),
        ...(mayOf(m.value).editMemory ? { tracksMemory: true } : {}),
        ...(note ? { note } : {}),
      }
    }
    const time = Date.now()
    const runs = (m: SpaceRecord<Machine>) =>
      wakeups.filter((w) => w.value.source.uri === m.uri || (m.value.migratedFrom && w.value.source.uri === m.value.migratedFrom.uri)).sort((a, b) => b.value.createdAt.localeCompare(a.value.createdAt) || b.rkey.localeCompare(a.rkey))
    return machines.map((m) => {
      const mine = runs(m)
      return { ...m, runsToday: runsToday(m, wakeups, time), ...(mine[0] ? { last: runOf(m, mine[0]) } : {}), runs: mine.slice(0, 20).map((w) => runOf(m, w)) }
    })
  }
  /** ai.languid.routines.list (and its old names, ai.languid.wakeups.list and ai.languid.machine.listMachines). */
  async function listWakeups(agent: string, did: string) {
    const machines = await machinesOf(await store(agent, did))
    return {
      // when: the trigger in words, for apps to show as it is (src/app-view.ts).
      machines: machines.map(({ runs: _r, last, ...m }) => ({ ...m, when: routineWhen(m.value.trigger), ...(last ? { lastRun: { uri: last.wakeup.uri, thread: last.wakeup.value.thread, createdAt: last.wakeup.value.createdAt, status: last.status } } : {}) })),
    }
  }
  /** A Machine as an old schedule record, for ai.languid.run.list. */
  const asSchedule = (m: SpaceRecord<Machine>) => {
    const t = m.value.trigger as Extract<Machine['trigger'], { type: 'schedule' }>
    return { ...m, value: { prompt: m.value.goal, startsAt: t.startsAt, ...(t.intervalSeconds === undefined ? {} : { intervalSeconds: t.intervalSeconds }), enabled: m.value.enabled, authorizedBy: m.value.authorizedBy, createdAt: m.value.createdAt } }
  }
  /** ai.languid.run.createSchedule: a schedule Machine with no tools, as schedules were. */
  async function createSchedule(h: Store, input: any, owner: string) {
    if (typeof input?.prompt !== 'string' || !input.prompt.trim() || Buffer.byteLength(input.prompt, 'utf8') > 8000) throw invalid('prompt must be 1-8000 UTF-8 bytes')
    const { machine } = await createMachine(h, { name: 'Schedule', goal: input.prompt, trigger: { type: 'schedule', startsAt: input.startsAt, intervalSeconds: input.intervalSeconds }, ...(input.enabled === undefined ? {} : { enabled: input.enabled }) }, owner)
    return { schedule: machine && asSchedule(machine), machine }
  }
  /** Settings' Update memory after conversations: the agent's memory routines on (making one if there's none) or off. */
  async function setMemoryAfter(h: Store, enabled: boolean, owner: string) {
    const memory = (await withLock(h.entry.name, () => migrated(h))).filter((m) => isMemoryMachine(m.value))
    if (enabled && !memory.length) return createMachine(h, { ...MEMORY_MACHINE }, owner)
    for (const m of memory) if (m.value.enabled !== enabled) await updateMachine(h, m.rkey, { enabled }, owner)
    return {}
  }
  /** ai.languid.run.setJobWakeups: turn job review Machines on (making one if there's none) or off. */
  async function setJobWakeups(h: Store, enabled: boolean, owner: string) {
    const jobMachines = (await withLock(h.entry.name, () => migrated(h))).filter((m) => m.value.trigger?.type === 'jobEnd')
    if (enabled && !jobMachines.length) return createMachine(h, { name: 'Job review', goal: JOB_REVIEW_GOAL, trigger: { type: 'jobEnd' } }, owner)
    for (const m of jobMachines) if (m.value.enabled !== enabled) await updateMachine(h, m.rkey, { enabled }, owner)
    return {}
  }

  /** `/agents/<name>/threads`: every thread, newest first, searched by q (name and messages), Active or Archived. */
  async function threadsListRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const h = await store(name, who.did)
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 200)
    const archived = url.searchParams.get('show') === 'archived'
    const threads = q
      ? (await h.searchAllThreads(q, 500)).filter((t) => !archived || t.archived)
      : archived
        ? h.threadList({ archived: true }).filter((t) => t.archived)
        : h.threadList()
    return writePage(req, res, threadsPage({ agent: name, threads, q, archived }))
  }

  /** `/agents/<name>/activity`: the Activity tab, the agent's runs from its ai.languid.run records. */
  async function activityRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows.</p>'))
    const cookieZone = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    let zone = 'UTC'
    try { if (cookieZone && validZone(decodeURIComponent(cookieZone))) zone = decodeURIComponent(cookieZone) } catch {}
    const h = await store(name, who.did)
    const all = h.runRecords()
    const filter = parseFilter(url.searchParams.get('show'))
    const before = url.searchParams.get('before') ?? ''
    const shown = all.filter((r) => (!before || r.rkey < before) && matches(r.value, filter))
    const runs = shown.slice(0, ACTIVITY_PAGE_SIZE)
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const month = runTotals(all.filter((r) => r.value.startedAt >= since).map((r) => r.value))
    const modelName = (model: string) => {
      const slash = model.indexOf('/')
      try {
        return (slash > 0 && h.models.getModel(model.slice(0, slash) as any, model.slice(slash + 1))?.name) || model.slice(slash + 1) || model
      } catch {
        return model.slice(slash + 1) || model
      }
    }
    return writePage(req, res, activityPage({
      agent: name,
      handle: h.entry.agent.handle,
      runs,
      filter,
      ...(shown.length > runs.length ? { older: runs.at(-1)!.rkey } : {}),
      month,
      // The name the sidebar shows; a placeholder title ("run 2026-11-26T20:55") is no name at all.
      threads: (() => {
        const names = new Map(h.threadList({ runs: true, archived: true }).map((t) => [t.rkey, t.name]))
        return new Map(h.threads.flatMap((t) => {
          const name = names.get(t.rkey) ?? t.value.title
          return /^(run|thread|chat) \d{4}-\d\d-\d\dT/.test(name) ? [] : [[t.rkey, name] as [string, string]]
        }))
      })(),
      machines: new Map(h.recordsOf<Machine>(NSID.machine).map((m) => [m.rkey, m.value.name])),
      modelName,
      zone,
    }))
  }

  /** `/agents/<name>/routines` and `/agents/<name>/routines/<rkey>`: the Routines page, and one routine. */
  async function machinesRequest(name: string, rkey: string | undefined, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const list = `${agentBase(name)}/routines`
    const path = rkey ? `${list}/${encodeURIComponent(rkey)}` : list
    const cookieZone = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    let zone = 'UTC'
    let zoneKnown = false
    try { if (cookieZone && validZone(decodeURIComponent(cookieZone))) (zone = decodeURIComponent(cookieZone)), (zoneKnown = true) } catch {}
    const back = (notice: { text: string; error?: boolean }, to = path, anchor?: string, headers: Record<string, string> = {}) => {
      issueNotice(who.did, to, notice.error ? 'error' : 'done', notice.text)
      const q = new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text })
      // A problem with New routine goes back to New routine.
      if (anchor === 'new' && !rkey) q.set('new', '')
      res.writeHead(303, { location: `${to}?${q}${anchor ? `#${anchor}` : ''}`, 'cache-control': 'no-store', ...headers })
      res.end()
    }
    const h = await store(name, who.did)
    /** What both pages need: the Machines with their runs, waiting answers and cost, and the form's choices. */
    const viewOf = async (notice: { notice?: { text: string; error?: boolean } }) => {
      const machines = await machinesOf(h)
      const spent = machineUsage(reads.view(), who.did, name, 30)
      // Runs waiting on the owner's answer in the Inbox, per Machine.
      const waiting = new Map<string, number>()
      for (const r of pendingRequests(h)) if (r.value.machine && !r.value.elicitation) waiting.set(r.value.machine.uri, (waiting.get(r.value.machine.uri) ?? 0) + 1)
      const summary = (m: (typeof machines)[number]) => ({ ...m, waiting: waiting.get(m.uri) ?? 0, ...(spent.has(m.rkey) ? { charged: spent.get(m.rkey)!.charged } : {}) })
      const models = (await keepRunnable(h, who.did)).map((m) => ({ value: `${m.provider}/${m.id}`, label: m.name ?? `${m.provider}/${m.id}` }))
      let agentModel = h.config.model
      try {
        agentModel = h.models.getModel(h.config.provider as any, h.config.model)?.name || agentModel
      } catch {}
      // The ops agent's form also offers its ops space and shared feedback under When something changes.
      const common = { agent: name, handle: h.entry.agent.handle, agentModel, models, zone, zoneKnown, now: Date.now(), ...(h.feedback?.inbox ? { maintainer: true } : {}), ...notice }
      /** One routine's page. */
      const one = (m: (typeof machines)[number], extra: { confirm?: boolean; draft?: Partial<Machine>; formError?: string } = {}) => {
        const hookUrl = m.value.trigger?.type === 'webhook' ? hookUrlOf(name, m.rkey) : undefined
        return machinePage({ ...common, machine: summary(m), runs: m.runs, ...(hookUrl ? { hookUrl } : {}), ...extra })
      }
      return { machines, summary, common, one }
    }
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 64 * 1024))
      const action = form.get('action') ?? ''
      /** The agent's Machines as last read. */
      const machinesNow = () => h.recordsOf<Machine>(NSID.machine)
      const wantsJson = /application\/json/.test(req.headers.accept ?? '')
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      try {
        if (action === 'save') {
          const when = form.get('when')
          let trigger: any
          let tz: Record<string, string> = {}
          const old = rkey ? machinesNow().find((x) => x.rkey === rkey)?.value : undefined
          const change = CHANGE_OPTIONS.find((o) => o.key === form.get('change') && (!o.maintainer || !!h.feedback?.inbox))
          /** What the owner typed, for the form shown again when it doesn't save. */
          const typed = (): Partial<Machine> => {
            const model = form.get('model') ?? ''
            const slash = model.indexOf('/')
            return {
              ...(old ?? {}),
              name: form.get('name') ?? '',
              goal: form.get('goal') ?? '',
              trigger: trigger === undefined ? (when === 'change' ? change?.trigger : old?.trigger) : (trigger ?? undefined),
              model: model && slash > 0 ? { provider: model.slice(0, slash), id: model.slice(slash + 1) } : undefined,
              ...(old ? {} : { enabled: form.has('enabled') }),
            }
          }
          // The form comes back with what was typed and why it didn't save, beside its button.
          const failed = async (text: string) => {
            const err = { text, error: true }
            const { machines, summary, common, one } = await viewOf({ notice: err })
            const m = rkey ? machines.find((x) => x.rkey === rkey) : undefined
            if (rkey && !m) return back(err, list, 'list')
            const p = m ? one(m, { draft: typed(), formError: text }) : machinesPage({ ...common, machines: machines.map(summary), template: typed(), creating: true, formError: text })
            return writePage(req, res, { ...p, status: 400 })
          }
          // Kept as it is: a trigger the form can't make (memory after conversations, a job, a filter set over XRPC).
          if (when === 'keep' && rkey) trigger = undefined
          else if (when === 'change') {
            if (!change) return failed('Pick what changes.')
            trigger = change.trigger
          } else if (when === 'webhook') trigger = { type: 'webhook' }
          else if (when === 'schedule') {
            const picked = form.get('zone') ?? ''
            const repeat = form.get('repeat') === 'every'
            const unit = form.get('unit') ?? ''
            const k = Number(form.get('every'))
            const every = repeat && Object.hasOwn(UNITS, unit) && Number.isSafeInteger(k) && k >= 1 ? { intervalSeconds: k * UNITS[unit as keyof typeof UNITS] } : {}
            // The form sends a date and a time; older forms and scripts send them as one datetime-local `at`.
            const at = form.get('at') ?? `${form.get('date') ?? ''}T${form.get('time') ?? ''}`
            const startsAt = validZone(picked) ? zonedToIso(at, picked) : undefined
            // Shown again as typed when something here is off.
            trigger = { type: 'schedule', startsAt: startsAt ?? new Date().toISOString(), ...every }
            if (!validZone(picked)) return failed('Pick a time zone.')
            if (!startsAt) return failed('Pick a start date and time.')
            if (repeat && !every.intervalSeconds) return failed('Repeat every whole number of minutes, hours, days or weeks.')
            trigger = { type: 'schedule', startsAt, ...(repeat ? { intervalSeconds: k * UNITS[unit as keyof typeof UNITS] } : {}) }
            tz = { 'set-cookie': `languid_tz=${encodeURIComponent(picked)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${isHttps ? '; Secure' : ''}` }
          } else return failed('Pick when it runs.')
          const model = form.get('model') ?? ''
          const slash = model.indexOf('/')
          const input = {
            name: form.get('name') ?? '',
            goal: form.get('goal') ?? '',
            ...(trigger === undefined ? {} : { trigger }),
            model: model && slash > 0 ? { provider: model.slice(0, slash), id: model.slice(slash + 1) } : null,
          }
          try {
            if (rkey) {
              // What it may do stays as it is: the form has no permissions.
              await updateMachine(h, rkey, input, who.did)
              log(`${who.handle} changed ${name}'s routine ${rkey}`)
              return back({ text: 'Saved.' }, path, undefined, tz)
            }
            // A new one may do what the agent may (AGENT_OWN), like any run of the agent's.
            const made = await createMachine(h, { ...input, permissions: AGENT_OWN, enabled: form.has('enabled') }, who.did)
            log(`${who.handle} added a routine for ${name}`)
            // One started by a link opens on its own page, where the link is to copy.
            if (made.machine && trigger?.type === 'webhook') return back({ text: 'Added. Copy its link below.' }, `${list}/${encodeURIComponent(made.machine.rkey)}`, undefined, tz)
            return back({ text: 'Added.' }, list, made.machine ? `m-${encodeURIComponent(made.machine.rkey)}` : 'list', tz)
          } catch (e) {
            if (!(e instanceof XrpcHttpError)) throw e
            return failed(sentence(formProblem(e.message)))
          }
        }
        if ((action === 'on' || action === 'off') && rkey) {
          const { machine } = await updateMachine(h, rkey, { enabled: action === 'on' }, who.did)
          log(`${who.handle} turned ${action} ${name}'s routine ${rkey}`)
          // The switch's background save (FORMS_JS): what the row shows now, and no page to load.
          if (wantsJson) {
            const next = machine.value.enabled === true ? nextScheduledRun(machine.value.trigger, Date.now()) : undefined
            return json(200, { enabled: machine.value.enabled === true, meta: machine.value.enabled !== true ? 'Off' : next !== undefined ? `Next run ${listWhen(next, zone, zoneKnown, Date.now())}` : null })
          }
          return back({ text: action === 'on' ? 'On.' : 'Off.' }, form.get('back') === 'machine' ? path : list, form.get('back') === 'machine' ? undefined : `m-${encodeURIComponent(rkey)}`)
        }
        if (action === 'new-link' && rkey) {
          const m = machinesNow().find((x) => x.rkey === rkey)
          if (!m || m.value.trigger?.type !== 'webhook') return back({ text: 'This routine isn’t started by a link.', error: true })
          syncHook(name, rkey, m.value.trigger, true)
          log(`${who.handle} made a new link for ${name}'s routine ${rkey}`)
          return back({ text: 'New link made. The old one no longer works.' })
        }
        if (action === 'delete' && rkey) {
          await deleteMachine(h, rkey)
          log(`${who.handle} deleted ${name}'s routine ${rkey}`)
          return back({ text: 'Deleted.' }, list, 'list')
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: any) {
        if (!(e instanceof XrpcHttpError)) log(`routines ${action} for ${name} failed: ${e?.stack ?? e}`)
        if (wantsJson) return json(e instanceof XrpcHttpError ? e.status : 500, { error: sentence(e?.message ?? 'That didn’t save. Try again.') })
        return back({ text: sentence(e?.message ?? 'That failed. Try again.'), error: true }, path, rkey ? (action === 'save' ? 'edit' : undefined) : 'new')
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const notice = error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}
    const { machines, summary, common, one } = await viewOf(notice)
    if (rkey) {
      const m = machines.find((x) => x.rkey === rkey)
      if (!m) return writePage(req, res, notFoundPage(url.pathname))
      return writePage(req, res, one(m, url.searchParams.get('delete') ? { confirm: true } : {}))
    }
    const rawStart = url.searchParams.get('start')
    // A routine Home suggested: its name, message and schedule fill in New routine.
    if (rawStart === 'suggested') {
      const q = url.searchParams
      const template = suggestedMachine({ name: q.get('name') ?? '', goal: q.get('goal') ?? '', every: q.get('every') ?? '', hour: q.get('hour'), weekday: q.get('weekday') }, zone, Date.now())
      return writePage(req, res, machinesPage({ ...common, machines: machines.map(summary), template, creating: true }))
    }
    // New routine is a page of its own (?new; older ?start= template links land there too); the page itself is the list.
    const creating = url.searchParams.has('new') || rawStart !== null
    return writePage(req, res, machinesPage({ ...common, machines: machines.map(summary), creating }))
  }

  /** Resolves with the run once it has ended (or is gone), checking once a second. */
  const runEnded = (id: string) =>
    new Promise<Run | undefined>((resolve) => {
      const check = () => {
        const r = runs.get(id)
        if (!r || r.status !== 'running') return resolve(r)
        setTimeout(check, 1000)
      }
      check()
    })
  const runReply = (r: Run | undefined) =>
    (r?.events ?? [])
      .flatMap((e) => (e.type === 'text' ? [e.text] : []))
      .join('\n\n')
      .trim()

  /** `/agents/<name>/memory`: the agent's blocks, to read, to pin or unpin, and to correct. */
  async function memoryRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const path = `${agentBase(name)}/memory`
    const back = (notice: { text: string; error?: boolean }, label?: string) => {
      seeOtherWithNotice(res, who.did, path, notice, label ? `#block-${encodeURIComponent(label)}` : '')
    }
    const h = await store(name, who.did)
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 512 * 1024))
      const action = form.get('action') ?? ''
      try {
        if (action === 'pin') {
          const label = form.get('label') ?? ''
          const pinned = form.get('pinned') === 'on'
          if (!h.blocks.has(label)) return back({ text: `There's no block named ${label}.`, error: true })
          await withLock(h.entry.name, () => h.exclusive(() => h.pinBlock(label, pinned, { by: who.did, via: 'web' })))
          log(`${who.handle} ${pinned ? 'pinned' : 'unpinned'} ${name}'s block ${label}`)
          return back({ text: pinned ? `Pinned ${label}: it sees it in full every turn.` : `Unpinned ${label}: it reads it when it needs it.` }, label)
        }
        if (action === 'edit') {
          // The owner's own edit: written as them, with the text before kept as a revision (via web).
          const label = form.get('label') ?? ''
          const text = (form.get('text') ?? '').replace(/\r\n/g, '\n')
          const rec = h.fileByLabel(label)
          if (!rec) return back({ text: `There's no file named ${label}.`, error: true })
          if (rec.value.readOnly) return back({ text: `${name} can't change ${label}: it's read-only.`, error: true }, label)
          if (text !== (rec.value.text ?? '')) await withLock(h.entry.name, () => h.exclusive(() => h.rewriteBlock(label, text, { by: who.did, via: 'web' })))
          log(`${who.handle} edited ${name}'s file ${rec.value.path}`)
          return back({ text: `Saved ${rec.value.path}.` }, label)
        }
        if (action === 'correct') {
          // The owner's correction goes to the agent in a thread of its own that is never listed and
          // is deleted once the run ends. The page (memory.js) follows the run; without scripts, this
          // waits for it a while and then shows the block.
          const json = /application\/json/.test(req.headers.accept ?? '')
          const label = form.get('label') ?? ''
          const correction = (form.get('correction') ?? '').trim()
          const selection = (form.get('selection') ?? '').trim()
          const block = h.blocks.get(label)?.value
          const refuse = (text: string) => {
            if (!json) return back({ text, error: true }, label)
            res.writeHead(400, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ error: 'InvalidRequest', message: text }))
          }
          if (!block) return refuse(`There's no block named ${label}.`)
          if (block.readOnly) return refuse(`${name} can't change ${label}: it's read-only.`)
          if (!correction) return refuse('Say what should change.')
          if (correction.length > 4000 || selection.length > 8000) return refuse('That correction is too long.')
          const retry = limit('model', who.did)
          if (retry) return tooMany(res, retry)
          const th = await withLock(h.entry.name, () => h.newThread(`Memory correction: ${label}`, { ephemeral: true }))
          const drop = () =>
            withLock(h.entry.name, () => h.deleteThread(th.rkey)).catch((e: any) => log(`deleting ${name}'s correction thread ${th.rkey} failed: ${e?.message ?? e}`))
          let started
          try {
            started = await startRun(
              { did: who.did, handle: who.handle, via: 'session' },
              { agent: name, prompt: correctionPrompt(label, selection, correction), thread: th.rkey, via: 'memory' },
              'deny',
            )
          } catch (e) {
            await drop()
            throw e
          }
          log(`${who.handle} sent ${name} a correction to ${label} (run ${started.run})`)
          const ended = runEnded(started.run).then(async (r) => {
            await drop()
            return r
          })
          if (json) {
            res.writeHead(200, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
            return res.end(JSON.stringify({ run: started.run, label }))
          }
          const r = await Promise.race([ended, new Promise<'waiting'>((ok) => setTimeout(() => ok('waiting'), 45_000))])
          if (r === 'waiting') return back({ text: `${name} is still working on it. Reload in a minute to see ${label}.` }, label)
          if (r?.status === 'error') return back({ text: sentence(r.error ?? 'The correction failed.'), error: true }, label)
          return back({ text: runReply(r).slice(0, 600) || `${name} updated ${label}.` }, label)
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: any) {
        if (!(e instanceof XrpcHttpError)) log(`memory ${action} for ${name} failed: ${e?.stack ?? e}`)
        return back({ text: sentence(e?.message ?? 'That failed. Try again.'), error: true })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), consume)
    return writePage(
      req,
      res,
      memoryPage({
        agent: name,
        handle: h.entry.agent.handle,
        blocks: [...h.blocks.values()].map((b) => b.value),
        ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }

  /** Each member's records in an agent's space, listed whole and kept briefly: the navigator reads them a lot. */
  const spaceListings = new Map<string, { at: number; rows: Promise<RecordRow[]> }>()
  function spaceRows(name: string, actor: () => Promise<Actor>, space: string, repo: string): Promise<RecordRow[]> {
    const key = `${name}\n${repo}`
    const hit = spaceListings.get(key)
    if (hit && Date.now() - hit.at < 20_000) return hit.rows
    const rows = actor().then((a) => new SpaceRepo(a, space, repo).list()).then((rs) => rs.map((r) => ({ collection: r.collection, rkey: r.rkey, cid: r.cid, value: r.value })))
    rows.catch(() => spaceListings.delete(key))
    const entry = { at: Date.now(), rows }
    spaceListings.set(key, entry)
    // Each entry is a whole space's records: let it go when it goes stale, not when 20 newer keys push it out.
    setTimeout(() => spaceListings.get(key) === entry && spaceListings.delete(key), 20_000).unref()
    if (spaceListings.size > 20) spaceListings.delete(spaceListings.keys().next().value!)
    return rows
  }

  /**
   * `/agents/<name>/records[/<space|repo>/<did>[/<collection>[/<rkey>]]]`: a navigator over the
   * agent's records, in its space (each member's repo, read as that member) and in both public repos.
   */
  async function recordsRequest(name: string, rest: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only reads.</p>'))
    const h = await store(name, who.did)
    let owner: Promise<Actor> | undefined
    const pds = reads.pds()
    const m: Members = {
      agent: name,
      space: h.entry.space,
      agentRepo: { did: h.session.did, handle: h.entry.agent.handle },
      ownerRepo: { did: who.did, handle: who.handle },
    }
    const b = { agent: name, handle: h.entry.agent.handle }
    const actorOf = async (r: RepoRef): Promise<Actor> => (r.role === 'agent' ? h.session : await (owner ??= ownerActor(who.did)))
    const rowsOf = (r: RepoRef) => spaceRows(name, () => actorOf(r), m.space, r.did)
    // A self agent is its owner: one repo, listed once.
    const members = (where: Where) => (m.agentRepo.did === m.ownerRepo.did ? [repoOf(m, where, m.agentRepo.did)!] : [repoOf(m, where, m.agentRepo.did)!, repoOf(m, where, m.ownerRepo.did)!])
    const listing = async (): Promise<Listing> => Promise.all(members('space').map(async (repo) => ({ repo, rows: await rowsOf(repo).catch(() => []) })))
    const publicCall = async (nsid: string, params: Record<string, unknown>) => {
      const at = await resolveRepo(String(params.repo), pds)
      return guardedFetch(xrpcUrl(at.pds, nsid, { ...params, repo: at.did }), [new URL(pds).origin])
    }
    const counts = (rows: RecordRow[]) => {
      const c = new Map<string, number>()
      for (const r of rows) c.set(r.collection, (c.get(r.collection) ?? 0) + 1)
      return [...c].sort(([a], [z]) => a.localeCompare(z)).map(([nsid, count]) => ({ nsid, count }))
    }
    const collectionsOf = async (r: RepoRef): Promise<{ nsid: string; count?: number }[]> =>
      r.where === 'space' ? counts(await rowsOf(r)) : ((await publicCall('com.atproto.repo.describeRepo', { repo: r.did })).collections ?? []).map((nsid: string) => ({ nsid }))
    const failed = (e: any) => sentence(e?.message ?? 'That failed.')

    try {
      if (!rest) {
        const jump = url.searchParams.get('uri')
        if (jump !== null) {
          const href = uriHref(m, jump)
          if (href) {
            return seeOther(res, href)
          }
        }
        const repos = await Promise.all(
          [...members('space'), ...members('repo')].map(async (repo) => {
            try {
              return { repo, collections: await collectionsOf(repo) }
            } catch (e: any) {
              return { repo, collections: [], error: failed(e) }
            }
          }),
        )
        return writePage(req, res, recordsIndexPage({ ...b, repos, ...(jump !== null ? { notice: { text: `${jump.trim() || 'That'} isn't one of ${name}'s records.`, error: true } } : {}) }))
      }
      const parts = rest.split('/').map((p) => decodeURIComponent(p))
      const [where, did, collection, rkey] = parts
      const repo = (where === 'space' || where === 'repo') && parts.length <= 4 ? repoOf(m, where, did) : undefined
      if (!repo) return writePage(req, res, notFoundPage(url.pathname))
      if (!collection) return writePage(req, res, repoPage({ ...b, repo, collections: await collectionsOf(repo) }))
      const PAGE = 100
      if (!rkey) {
        if (repo.where === 'space') {
          const all = (await rowsOf(repo)).filter((r) => r.collection === collection).reverse()
          const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0))
          const q = (o: number) => (o > 0 ? `?offset=${o}` : '')
          return writePage(
            req,
            res,
            collectionPage({
              ...b,
              repo,
              collection,
              records: all.slice(offset, offset + PAGE),
              total: all.length,
              ...(offset + PAGE < all.length ? { next: q(offset + PAGE) } : {}),
              ...(offset > 0 ? { prev: q(Math.max(0, offset - PAGE)) } : {}),
            }),
          )
        }
        const cursor = url.searchParams.get('cursor') ?? undefined
        const page = await publicCall('com.atproto.repo.listRecords', { repo: repo.did, collection, limit: PAGE, cursor })
        const records: RecordRow[] = (page.records ?? []).map((r: any) => ({ collection, rkey: String(r.uri).split('/').pop()!, cid: r.cid, value: r.value }))
        return writePage(
          req,
          res,
          collectionPage({ ...b, repo, collection, records, ...(page.cursor && records.length === PAGE ? { next: `?cursor=${encodeURIComponent(page.cursor)}` } : {}), ...(cursor ? { prev: '' } : {}) }),
        )
      }
      let record: (RecordRow & { uri: string }) | undefined
      let all: Listing | undefined
      if (repo.where === 'space') {
        all = await listing()
        const row = all.find((l) => l.repo.did === repo.did)?.rows.find((r) => r.collection === collection && r.rkey === rkey)
        if (row) record = { ...row, uri: `${m.space}/${repo.did}/${collection}/${rkey}` }
      } else {
        try {
          const r = await publicCall('com.atproto.repo.getRecord', { repo: repo.did, collection, rkey })
          record = { collection, rkey, cid: r.cid, value: r.value, uri: r.uri ?? `at://${repo.did}/${collection}/${rkey}` }
        } catch (e: any) {
          if (e?.error !== 'RecordNotFound') throw e
        }
      }
      if (!record) return writePage(req, res, notFoundPage(url.pathname))
      if (url.searchParams.get('format') === 'json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ uri: record.uri, cid: record.cid, value: record.value }, null, 2))
      }
      const resolve = (s: string, key?: string): string | undefined => {
        if (s.startsWith('at://') || isSpaceUri(s)) return uriHref(m, s)
        const member = repoOf(m, repo.where, s)
        if (member) return navHref(name, member)
        if (all && key) {
          const t = refTarget(all, repo, key, s)
          if (t) return navHref(name, t.repo, t.row.collection, t.row.rkey)
        }
        return undefined
      }
      return writePage(req, res, recordPage({ ...b, repo, record, resolve, ...(all ? { backlinks: backlinksOf(all, record) } : {}) }))
    } catch (e: any) {
      if (!(e instanceof XrpcHttpError)) log(`records ${rest} for ${name} failed: ${e?.stack ?? e}`)
      return writePage(req, res, simplePage(502, "Couldn't read that", `<p>${esc(failed(e))}</p><p><a href="${agentBase(name)}/records">Back to the records</a></p>`))
    }
  }

  /**
   * Where a case saved from the chat came from, for its page: the conversation (and its title, while it's
   * still there), the owner's verdict and note, and the reply they marked, as the judge's rubric quotes it.
   */
  type SavedCase = {
    origin: { thread?: { uri?: string }; verdict?: string; note?: string; changedBlocks?: string[] }
    steps?: { checks?: { grader?: { rubric?: unknown } }[] }[]
  }
  function savedOrigin(c: SavedCase, threads: { rkey: string; value: { title?: string } }[]) {
    const thread: string | undefined = c.origin.thread?.uri?.split('/').pop()
    const title = thread ? threads.find((t) => t.rkey === thread)?.value.title?.trim() : undefined
    const found = c.steps?.[0]?.checks?.find((x) => typeof x.grader?.rubric === 'string')?.grader?.rubric
    const rubric = typeof found === 'string' ? found : ''
    const at = rubric.indexOf('Original reply:\n')
    const end = rubric.lastIndexOf('\n\nPass ')
    const reply = at >= 0 && end > at ? rubric.slice(at + 'Original reply:\n'.length, end).trim() : ''
    return {
      ...(thread ? { thread } : {}),
      ...(title ? { threadTitle: title } : {}),
      verdict: c.origin.verdict,
      ...(c.origin.note ? { note: c.origin.note } : {}),
      ...(reply ? { reply } : {}),
      ...(c.origin.changedBlocks ? { changedBlocks: c.origin.changedBlocks } : {}),
    }
  }

  /**
   * `/agents/<name>/evals`: the agent's cases and runs, one run trial by trial, its eval settings,
   * and starting a run or the gate. Runs go in the background, written as the owner.
   */
  async function evalsRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string, caseKey?: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const path = `${agentBase(name)}/evals`
    let backTo = path
    const back = (notice: { text: string; error?: boolean }, extra: Record<string, string> = {}) => {
      issueNotice(who.did, backTo, notice.error ? 'error' : 'done', notice.text)
      const q = new URLSearchParams({ ...extra, ...(notice.error ? { error: notice.text } : { done: notice.text }) })
      seeOther(res, `${backTo}?${q}`)
    }
    const evals = await import('./evals.ts')
    const h = await store(name, who.did)
    const owner = await ownerActor(who.did)
    const readers = { owner, agent: h.session }
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      const action = form.get('action') ?? ''
      // A run started from a case's page goes back there, with the run's results on it.
      const byForm = form.get('by')
      const caseBy = byForm === 'agent' || byForm === 'holdout' ? byForm : 'owner'
      if (form.get('back') === 'case' && form.get('case')) backTo = `${path}/cases/${encodeURIComponent(form.get('case')!)}${caseBy === 'owner' ? '' : `?by=${caseBy}`}`
      try {
        if (action === 'settings') {
          const judge = form.get('judge') ?? ''
          const daily = Number(form.get('dailyTrials') ?? evals.DEFAULT_DAILY_TRIALS)
          if (!Number.isInteger(daily) || daily < 0 || daily > 1000) return back({ text: 'Checks a day must be a whole number from 0 to 1,000.', error: true })
          if (judge) {
            const available = await (await ownerModels(who.did)).getAvailable()
            if (!available.some((m) => `${m.provider}/${m.id}` === judge)) return back({ text: `This service can't call ${judge}.`, error: true })
          }
          const { judge: _j, dailyTrials: _d, ...kept } = h.config.evals ?? {}
          const next = { ...kept, ...(judge ? { judge } : {}), ...(daily !== evals.DEFAULT_DAILY_TRIALS ? { dailyTrials: daily } : {}) }
          await withLock(h.entry.name, () => h.updateConfig({ evals: Object.keys(next).length ? next : undefined }))
          log(`${who.handle} set ${name}'s eval settings to ${JSON.stringify(next)}`)
          return back({ text: 'Saved the settings.' })
        }
        if (action === 'grade' || action === 'grade-ask') {
          const on = form.get('value') === 'on'
          await setGrading(h, on)
          log(`${who.handle} turned ${on ? 'on' : 'off'} grading for ${name}${action === 'grade-ask' ? ' (asked)' : ''}`)
          return back({ text: on ? `Grading ${displayNameOf(h.entry)}’s replies from now on.` : action === 'grade-ask' ? 'Not grading.' : 'Stopped grading.' })
        }
        if (action === 'learn-nightly') {
          const on = form.get('value') === 'on'
          const { sleep: _s, ...rest } = h.config.evals ?? {}
          await withLock(h.entry.name, () => h.updateConfig({ evals: on ? { ...rest, sleep: true } : Object.keys(rest).length ? rest : undefined }))
          log(`${who.handle} turned ${on ? 'on' : 'off'} the nightly sleep-time pass for ${name}`)
          return back({ text: on ? `${displayNameOf(h.entry)} learns from the day's conversations every night.` : 'Stopped learning every night.' })
        }
        if (action === 'learn-run') {
          if (sleepRunning.has(name)) return back({ text: 'Already looking. Reload in a few minutes.' })
          const { LEARN_NOW_DAYS, LEARN_NOW_USD } = await import('./eval-page.ts')
          const pass = tid()
          sleepRunning.set(name, pass)
          sleepFailedFor.delete(name)
          void askedSleep({ name, owner: who.did, hours: LEARN_NOW_DAYS * 24, maxUsd: LEARN_NOW_USD, pass })
            .catch((e) => {
              sleepFailures.set(pass, e instanceof Error ? e.message : String(e))
              sleepFailedFor.set(name, e instanceof Error ? e.message : String(e))
              log(`sleep pass ${pass} for ${name} failed: ${e instanceof Error ? e.message : e}`)
            })
            .finally(() => sleepRunning.delete(name))
          log(`${who.handle} started a sleep-time pass for ${name} (${pass})`)
          return back({ text: `Looking over the last ${LEARN_NOW_DAYS} days. Reload in a few minutes.` })
        }
        if (action === 'run' || action === 'gate') {
          const trials = Number(form.get('trials') ?? 3)
          if (!Number.isInteger(trials) || trials < 1 || trials > 10) return back({ text: 'Trials per case must be 1 to 10.', error: true })
          const only = form.get('case')
          const gate = action === 'gate'
          // One case from its page names who wrote it, so a held-out one (the owner's feedback) runs too.
          const cases = gate
            ? await evals.gateCases(readers, h.entry)
            : only && byForm
              ? await evals.agentCases(readers, h.entry, { only: [only], holdout: caseBy === 'holdout', authors: [caseBy] })
              : await evals.agentCases(readers, h.entry, { only: only ? [only] : [] })
          if (!cases.length) return back({ text: gate ? 'None of these tests count yet: rate a reply with thumbs up or thumbs down.' : 'There are no tests to check.', error: true })
          let started!: (uri: string) => void
          let failed!: (e: unknown) => void
          const uri = new Promise<string>((ok, no) => ((started = ok), (failed = no)))
          void withSource('eval', () => evals
            .evalAgent(readState(), h.entry, cases, { authority: owner, agent: h.session, writer: owner }, { models: h.models, trials, gate, onStart: started }))
            .catch((e) => {
              failed(e)
              log(`eval run for ${name} failed: ${e?.message ?? e}`)
            })
            .finally(() => invalidateWatch(name, NSID.evalRun))
          const run = (await uri).split('/').pop()!
          log(`${who.handle} started ${gate ? 'the gate' : `a run of ${cases.length} case(s)`} for ${name} (${run})`)
          if (form.get('back') === 'case') return back({ text: `Checking now, ${trials} trial${trials === 1 ? '' : 's'}. Reload to see how it went.` }, { run })
          return back({ text: `Checking ${cases.length === 1 ? 'one test' : `${cases.length} tests`}. Reload to see how it went.` }, { run })
        }
        if (action === 'delete') {
          // The owner's own cases and the holdout; the agent's cases are the agent's to delete.
          const key = form.get('case') ?? ''
          if (!key || caseBy === 'agent') return back({ text: 'Only your own feedback can be deleted here.', error: true })
          const repo = caseBy === 'holdout' ? new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner) : new SpaceRepo(owner, h.entry.space, h.entry.owner)
          await repo.delete(NSID.evalCase, key)
          if (caseBy === 'owner') invalidateWatch(name, NSID.evalCase)
          log(`${who.handle} deleted ${name}'s ${caseBy === 'holdout' ? 'held-out ' : ''}case ${key}`)
          backTo = path
          return back({ text: 'Deleted the feedback.' })
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: any) {
        if (!(e instanceof XrpcHttpError)) log(`evals ${action} for ${name} failed: ${e?.stack ?? e}`)
        return back({ text: sentence(e?.message ?? 'That failed. Try again.'), error: true })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))

    const cases = await evals.agentCases(readers, h.entry, { holdout: true })
    const { runs: runRecs, results: allResults } = await evals.runsOf(readers, h.entry)
    const row = (r: { uri: string; rkey: string; value: any; by: 'owner' | 'agent' }): EvalRunRow => {
      const v = evals.shownEvalRun(r.value)
      const changes = v.changes
        ? [
            ...(v.changes.systemPrompt !== undefined ? ['the system prompt'] : []),
            ...(v.changes.reasoning !== undefined ? [`reasoning (${v.changes.reasoning})`] : []),
            ...(v.changes.blocks ?? []).map((b: { label: string }) => `block ${b.label}`),
            ...(v.changes.machines ?? []).map((m: { rkey: string }) => `Routine ${m.rkey}`),
          ]
        : undefined
      return {
        rkey: r.rkey,
        by: r.by,
        createdAt: v.createdAt,
        model: v.target?.model ?? '',
        trials: v.trials,
        status: v.status,
        ...(v.gate ? { gate: true } : {}),
        ...(changes?.length ? { changes } : {}),
        ...(v.summary ? { summary: v.summary } : {}),
        ...(v.holdout ? { holdout: v.holdout } : {}),
        ...(v.error ? { error: v.error } : {}),
      }
    }
    const caseByUri = new Map(cases.map((k) => [k.uri, k]))
    const checkDescription = (uri: string, id: string) => caseByUri.get(uri)?.value.steps.flatMap((st) => st.checks ?? []).find((k) => k.id === id)?.description
    const picked = url.searchParams.get('run')
    let run
    const pickedRec = picked ? runRecs.find((r) => r.rkey === picked) : undefined
    if (pickedRec) {
      const results = allResults.filter((x) => x.value.run === pickedRec.uri)
      run = {
        ...row(pickedRec),
        results: results
          .sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
          .map((x) => ({
            case: x.value.case.uri.split('/').pop(),
            ...(caseByUri.get(x.value.case.uri) ? { caseName: caseByUri.get(x.value.case.uri)!.value.name, author: caseByUri.get(x.value.case.uri)!.author as 'owner' | 'agent' | 'holdout' } : {}),
            heldOut: evals.authorOfRef(x.value.case, h.entry) === 'holdout',
            trial: x.value.trial,
            status: x.value.status,
            passed: x.value.passed,
            ...(x.value.score !== undefined ? { score: x.value.score } : {}),
            durationMs: x.value.usage?.durationMs ?? 0,
            checks: (x.value.checks ?? []).map((k: any) => {
              const description = checkDescription(x.value.case.uri, k.id)
              return description ? { ...k, description } : k
            }),
            ...(x.value.error ? { error: x.value.error } : {}),
          })),
      }
    }
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const runByUri = new Map(runRecs.map((r) => [r.uri, r]))
    // A case's trials, newest run first: results point at the case by URI, whatever its version.
    const trialsOf = (uri: string) =>
      allResults
        .filter((x) => x.value.case?.uri === uri && runByUri.has(x.value.run))
        .map((x) => ({ x, run: runByUri.get(x.value.run)! }))
        .sort((a, b) => (a.run.rkey === b.run.rkey ? a.x.value.trial - b.x.value.trial : a.run.rkey < b.run.rkey ? 1 : -1))

    if (caseKey !== undefined) {
      const by = url.searchParams.get('by')
      const k = cases.find((c) => c.rkey === caseKey && c.author === (by === 'agent' || by === 'holdout' ? by : 'owner'))
      if (!k) return writePage(req, res, notFoundPage(url.pathname))
      const c = k.value as any
      const seed: { collection: string; rkey: string; value: any }[] = c.seed ?? []
      const counts = new Map<string, number>()
      for (const r of seed) counts.set(r.collection, (counts.get(r.collection) ?? 0) + 1)
      const textOf = (m: any) => (m.parts ?? []).filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n')
      const long = (name: string, v: string) => ['code', 'rubric'].includes(name) || v.length > 120 || v.includes('\n')
      const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))
      return writePage(
        req,
        res,
        casePage({
          agent: name,
          displayName: displayNameOf(h.entry),
          handle: h.entry.agent.handle,
          rkey: k.rkey,
          author: k.author as 'owner' | 'agent' | 'holdout',
          name: c.name,
          ...(c.description ? { description: c.description } : {}),
          tags: c.tags ?? [],
          gated: c.steps.some((st: any) => (st.checks ?? []).some((x: any) => !x.advisory)),
          ...(c.limits ? { limits: c.limits } : {}),
          seed: [...counts].map(([collection, count]) => ({ collection, count })),
          history: seed.filter((r) => r.collection === NSID.message).map((r) => ({ role: r.value.role, text: textOf(r.value) })),
          steps: c.steps.map((st: any) => ({
            ...(st.thread ? { thread: st.thread } : {}),
            turns: st.turns ?? [],
            ...(st.machine ? { machine: st.machine } : {}),
            checks: (st.checks ?? []).map((x: any) => {
              const { $type, ...rest } = x.grader ?? {}
              return {
                id: x.id,
                ...(x.description ? { description: x.description } : {}),
                ...(x.advisory ? { advisory: true } : {}),
                ...(x.weight !== undefined ? { weight: x.weight } : {}),
                kind: String($type ?? '').split('#').pop() || 'check',
                fields: Object.entries(rest).map(([n, v]) => ({ name: n, value: show(v), long: long(n, show(v)) })),
              }
            }),
          })),
          ...(c.createdAt ? { createdAt: c.createdAt } : {}),
          ...(c.origin ? { origin: savedOrigin(c, h.threads) } : {}),
          trials: trialsOf(k.uri).map(({ x, run }) => ({
            run: run.rkey,
            createdAt: run.value.createdAt,
            model: run.value.target?.model ?? '',
            ...(run.value.gate ? { gate: true } : {}),
            trial: x.value.trial,
            status: x.value.status,
            passed: x.value.passed,
            ...(x.value.score !== undefined ? { score: x.value.score } : {}),
            durationMs: x.value.usage?.durationMs ?? 0,
            ...(x.value.error ? { error: x.value.error } : {}),
            checks: (x.value.checks ?? []).map((ck: any) => {
              const description = checkDescription(k.uri, ck.id)
              return description ? { ...ck, description } : ck
            }),
            transcript: x.value.transcript ?? [],
          })),
          ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
        }),
      )
    }
    const lastOf = (uri: string) => {
      const all = trialsOf(uri)
      if (!all.length) return undefined
      const latest = all.filter((t) => t.run.rkey === all[0].run.rkey)
      return { passed: latest.filter((t) => t.x.value.passed).length, trials: latest.length, when: all[0].run.value.createdAt as string }
    }

    const models = await (await ownerModels(who.did)).getAvailable()
    const state = reads.view()
    // The latest sleep-time pass not undone, for Learn from your corrections.
    const { SLEEP_NSID } = await import('./sleep.ts')
    type SleepRec = { createdAt?: string; turns?: number; findings?: unknown[]; costUsdMicros?: number; stopped?: string; undoneAt?: string; items?: { description?: string; kept?: boolean; why?: string; via?: 'rewrite' | 'replay' }[]; added?: Record<string, string[]> }
    const lastSleep = (await new SpaceRepo(owner, h.entry.space).list<SleepRec>(SLEEP_NSID).catch(() => []))
      .filter((r) => !r.value.undoneAt)
      .sort((a, b) => (a.rkey < b.rkey ? 1 : -1))[0]?.value
    const learn: import('./eval-page.ts').LearnView = {
      nightly: !!h.config.evals?.sleep,
      ...(sleepRunning.has(name) ? { running: true } : {}),
      ...(sleepFailedFor.has(name) ? { failed: sleepFailedFor.get(name)!.slice(0, 200) } : {}),
      ...(lastSleep?.createdAt
        ? {
            last: {
              createdAt: lastSleep.createdAt,
              turns: lastSleep.turns ?? 0,
              findings: lastSleep.findings?.length ?? 0,
              costUsd: (lastSleep.costUsdMicros ?? 0) / 1e6,
              ...(lastSleep.stopped ? { stopped: lastSleep.stopped } : {}),
              lessons: (lastSleep.items ?? []).map((i) => ({ description: String(i.description ?? ''), kept: i.kept === true, why: String(i.why ?? ''), ...(i.via ? { via: i.via } : {}) })),
              added: Object.values(lastSleep.added ?? {}).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0),
            },
          }
        : {}),
    }
    // The judge the agent gets without one of its own: the installation's if the owner can use it, else the agent's model.
    const ownSpec = `${h.config.provider}/${h.config.model}`
    const judgeDefault = evals.resolveJudge(state, { provider: h.config.provider, model: h.config.model }, {
      underTest: ownSpec,
      usable: (spec) => {
        if (isDecisionModel(spec)) return decisionUsable(state, h.entry.owner)
        const m = models.find((x) => `${x.provider}/${x.id}` === spec)
        return !!m && !budgetRefusal(state, h.entry.owner, m, ownerFunded(h.entry.owner, m))
      },
    })?.spec
    return writePage(
      req,
      res,
      evalsPage({
        agent: name,
        displayName: displayNameOf(h.entry),
        handle: h.entry.agent.handle,
        cases: cases.map((k) => ({
          rkey: k.rkey,
          name: k.value.name,
          author: k.author as 'owner' | 'agent' | 'holdout',
          ...(k.value.description ? { description: k.value.description } : {}),
          gated: k.value.steps.some((st) => (st.checks ?? []).some((x) => !x.advisory)),
          ...((k.value as { createdAt?: string }).createdAt ? { createdAt: (k.value as { createdAt?: string }).createdAt } : {}),
          ...(lastOf(k.uri) ? { last: lastOf(k.uri) } : {}),
        })),
        runs: runRecs.slice(0, 20).map(row),
        ...(run ? { run } : {}),
        ...(h.config.evals?.judge ? { judge: h.config.evals.judge } : {}),
        ...(judgeDefault ? { judgeDefault, judgeDefaultName: isDecisionModel(judgeDefault) ? decisionName(judgeDefault) : (models.find((m) => `${m.provider}/${m.id}` === judgeDefault)?.name ?? judgeDefault) } : {}),
        dailyTrials: h.config.evals?.dailyTrials ?? evals.DEFAULT_DAILY_TRIALS,
        usedToday: await evals.trialsToday(h.session, h.entry),
        models: models.map((m) => ({ value: `${m.provider}/${m.id}`, name: `${m.name} (${m.provider})` })),
        learn,
        grading: await gradingView(h, cases),
        ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }


  /**
   * Delete every test owner (/admin's Test onboarding) for good: their agents' accounts and their
   * own account on this PDS, then everything state keeps by their DID. Only owners marked `test`.
   */
  async function deleteTestOwners() {
    let deleted = 0
    const failed: string[] = []
    const gone = async (did: string) => {
      try {
        await deleteAccount(reads.pds(), did)
      } catch (e) {
        // Already gone is done.
        if (!(e instanceof XrpcError && e.status === 400)) throw e
      }
    }
    for (const [did, o] of Object.entries(reads.view().owners ?? {})) {
      if (!o.test) continue
      try {
        for (const name of reads.agentNamesOf(did)) {
          await withLock(name, async () => {
            for (const r of runs.list()) if (r.agent === name && r.status === 'running') await runs.controls(r.id)?.stop(true)
            const entry = reads.agent(name)
            if (!entry || !reads.ownerEntry(entry.owner)?.test) return
            for (const a of [entry.agent, entry.authority]) if (a) await gone(a.did)
            discord.forgetAgent(name)
            telegram.forgetAgent(name)
            stores.delete(name)
            loadedStores.delete(name)
            storeSpaces.delete(name)
            telemetries.delete(name)
            wakeupRetry.delete(name)
            const s = readState()
            delete s.agents[name]
            if (s.defaultAgent === name) delete s.defaultAgent
            saveState(s)
          })
        }
        await gone(did)
        const s = readState()
        delete s.owners![did]
        for (const [k, v] of Object.entries(s.sessions ?? {})) if (v.did === did) delete s.sessions![k]
        for (const [k, g] of Object.entries(s.creditGrants ?? {})) if (g.did === did) delete s.creditGrants![k]
        delete s.preferences?.[did]
        delete s.billing?.[did]
        forgetUsage(s, did)
        saveState(s)
        deleted++
      } catch (e: any) {
        log(`deleting test owner ${o.handle} failed: ${e?.stack ?? e}`)
        failed.push(o.handle)
      }
    }
    return { deleted, failed }
  }

  /** `/inbox`: every call the owner's agents wait on their yes for, with Allow and Deny. */
  /** An owner's current agent off an agent's own pages: the last one opened (a cookie), else the most recently active, as Home picks (homeView). */
  function currentAgent(names: string[], cookies: string | undefined): string | undefined {
    const remembered = cookie(cookies, AGENT_COOKIE)
    if (remembered && names.includes(remembered)) return remembered
    // Each agent's latest activity once, not twice per comparison.
    const latest = new Map(names.map((n) => [n, loadedStores.get(n)?.threadList()[0]?.updatedAt ?? '']))
    return [...names].sort((a, b) => latest.get(b)!.localeCompare(latest.get(a)!))[0]
  }

  /** Settings → Apps for one of the owner's agents (`?agent=`, else the current one): its apps, its MCP servers, and where to talk to it from. */
  async function appsView(owner: string, url: URL, cookies: string | undefined, mcpUrl: string) {
    const names = reads.agentNamesOf(owner)
    const label = (n: string) => {
      const e = reads.agent(n)
      return e ? displayNameOf(e) : n
    }
    const agents = names.map((n) => ({ name: n, label: label(n) }))
    const wanted = url.searchParams.get('agent')
    const name = wanted && names.includes(wanted) ? wanted : currentAgent(names, cookies)
    const done = takeNotice(owner, '/settings/apps', 'done', url.searchParams.get('done')?.slice(0, 300))
    const failed = takeNotice(owner, '/settings/apps', 'error', url.searchParams.get('error')?.slice(0, 300))
    const shown = failed ? { text: failed, error: true } : done ? { text: done } : undefined
    const chat = (n?: string) => ({
      discord: discord.list(owner).filter((b) => !n || b.agent === n).map((b) => b.name),
      telegram: telegram.list(owner).filter((b) => (!n || b.agent === n) && b.linked).map((b) => (b.username ? `@${b.username}` : b.name)),
    })
    if (!name) return appsHubPage({ agents, mcpUrl, chat: chat(), ...(shown ? { notice: shown } : {}) })
    // An agent whose account can't be reached now still leaves the page: where to talk from, and the other agents.
    const h = await store(name, owner).catch((e: unknown) => {
      log(`settings/apps: can't open ${name}: ${e instanceof Error ? e.message : String(e)}`)
      return undefined
    })
    if (!h) return appsHubPage({ agents, mcpUrl, chat: chat(name), notice: { text: `Languid can’t reach ${label(name)}’s account right now.`, error: true } })
    const m = h.mcp as AgentMcp
    const remote = m.servers().filter((s) => s.url)
    // Each server's tools as last seen, else a quick look: a slow server shows without a count.
    const look = async (s: McpServerSetting) => {
      const who = m.principal(s)
      const cached = mcpHost().cached(who, s.url!)
      const p = cached ? { status: 'ok' as const, tools: cached } : await mcpHost().probe(who, s.url!, AbortSignal.timeout(4_000)).catch((e: unknown) => {
            log(`settings/apps: ${s.slug} didn't answer: ${e instanceof Error ? e.message : String(e)}`)
            return undefined
          })
      if (!p) return { status: 'ok' as const }
      if (p.status !== 'ok') return { status: p.status === 'auth' ? ('auth' as const) : ('error' as const) }
      return { status: 'ok' as const, tools: p.tools.length, always: p.tools.filter((t) => modeOf(s.tools[t.name], t).mode === 'always').length }
    }
    const looked = await Promise.all(remote.map(async (s) => ({ s, ...(await look(s)) })))
    const rules = h.policy().rules
    const ability = (id: string) => abilityChoice(rules, ABILITIES.find((a) => a.id === id)!)
    return appsHubPage({
      agents,
      mcpUrl,
      chat: chat(name),
      ...(shown ? { notice: shown } : {}),
      agent: {
        name,
        label: label(name),
        handle: h.entry.agent.handle,
        base: agentBase(name),
        bluesky: { wake: (['mention', 'reply', 'quote'] as const).filter((r) => h.bskyWakeReasons().has(r)), post: ability('bluesky-post') },
        ...(colibriEnabled() ? { colibri: { spaces: !!h.entry.colibri } } : {}),
        connect: CONNECT_APPS.map((app) => {
          const x = looked.find((l) => l.s.url === app.url && l.s.account === 'agent')
          return { id: app.id, name: app.name, what: 'Code hosting', connected: !!x, ...(x ? { status: x.status } : {}) }
        }),
        servers: looked
          .filter((l) => !CONNECT_APPS.some((app) => app.url === l.s.url && l.s.account === 'agent'))
          .map((l) => ({ slug: l.s.slug, host: new URL(l.s.url!).host, status: l.status, ...(l.tools !== undefined ? { tools: l.tools } : {}), ...(l.always ? { always: l.always } : {}) })),
      },
    })
  }

  /**
   * Model connections: the owner's own ChatGPT plan, SuperGrok / X plan, Claude (Anthropic API) key and OpenRouter account,
   * and Web search: which search service their agents use, and their own search keys.
   * Website only: a web session and same-origin forms, plus OpenRouter's sign-in coming back to
   * OPENROUTER_CALLBACK. Pages never carry a credential, only a key's last four characters.
   */
  async function modelConnectionsRequest(req: http.IncomingMessage, res: http.ServerResponse, ip: string, url: URL) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    const view = async (status = 200, returnCookie?: string) => {
      // A plan's status opens the owner's runtime; if that fails, show the plan as failed rather than losing the whole page.
      const planStatus = (provider?: typeof XAI) =>
        chatgpt.status(who.did, provider).catch((e: unknown) => {
          log(`${who.handle} /settings/models: ${provider ?? 'chatgpt'} status failed: ${failureText(e)}`)
          return { status: 'error' as const }
        })
      const connection = await planStatus()
      const grokConnection = await planStatus(XAI)
      const consume = req.method === 'GET'
      const done = takeNotice(who.did, '/settings/models', 'done', url.searchParams.get('done'), consume)
      const error = takeNotice(who.did, '/settings/models', 'error', url.searchParams.get('error'), consume)
      const state = reads.view()
      const prefs = state.preferences?.[who.did]
      const budget = state.owners?.[who.did]
      const keyOf = (c: ReturnType<typeof claude.status>): KeyStatus => (c.status === 'connected' ? { status: 'connected', hint: c.hint } : { status: 'disconnected' })
      const main = modelsPage({
        chatgpt: connection,
        grok: grokConnection,
        claude: keyOf(claude.status(who.did)),
        openrouter: keyOf(openrouter.status(who.did)),
        gemini: keyOf(gemini.status(who.did)),
        vertex: keyOf(vertex.status(who.did)),
        servers: customEndpoints.list(who.did),
        search: {
          providers: providersFor(state, who.did).map((p) => ({ id: p.id, name: p.name, blurb: p.blurb, priceUsd: managedPrice(p.priceUsd) })),
          selected: searchProviderFor(state, who.did)?.id,
          languidUnavailable: !languidSearch(),
          creditOut: searchProviderFor(state, who.did)?.id === 'languid' && !!searchRefusal(state, who.did),
          all: SEARCH_PROVIDERS.map((p) => ({ id: p.id, name: p.name, hosted: !!process.env[p.env]?.trim() })),
          own: ownSearchKeys(state, who.did),
          ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
        },
        background: { autoTitle: prefs?.autoTitle !== false, idleSummaries: prefs?.idleSummaries !== false, homeIdeas: prefs?.homeIdeas !== false },
        summary: {
          // Languid's credit runs Inkling from the first message; connections are an optional upgrade.
          ...(houseModels()[0] === INKLING ? { house: 'Inkling 2 Small' } : {}),
          ...(budget?.budgetUsd !== undefined ? { creditLeft: Math.max(0, budget.budgetUsd - (budget.spentUsd ?? 0)) } : {}),
        },
      })
      const shown = page(status, 'Model connections · Languid', main, { app: true, settings: true, headers: connection.status === 'pending' || grokConnection.status === 'pending' ? { refresh: '3; url=/settings/models' } : {} })
      if (returnCookie) followCreditReturn(res, { cookie: returnCookie }, shown)
      return writePage(req, res, shown)
    }
    // One connection's own page (/settings/models/<id>): a key, OpenRouter's sign-in, or an own server's add or edit form
    // (Cameron, 2026-12-10: "This should not open an accordion, it should be a separate page. Progressive disclosure!").
    const rest = url.pathname.slice('/settings/models'.length)
    const keyId = Object.hasOwn(KEY_CONNECTIONS, rest.slice(1)) ? (rest.slice(1) as KeyConnection) : undefined
    const serverId = rest.startsWith('/own-server/') ? decodeURIComponent(rest.slice('/own-server/'.length)) : undefined
    const editing = serverId === undefined ? undefined : customEndpoints.list(who.did).find((e) => e.id === serverId)
    const subpage = (status: number, title: string, main: string) => writePage(req, res, page(status, `${title} · Languid`, main, { app: true, settings: true }))
    const keyView = (id: KeyConnection, status = 200, error?: string) => subpage(status, KEY_CONNECTIONS[id].name, keyPage(id, error))
    const serverView = (status = 200, own?: { error: string; input: URLSearchParams }) =>
      editing ? subpage(status, editing.name, editServerPage(editing, own ?? {})) : subpage(status, 'Your own server', addServerPage(own ?? {}))
    const known = rest === '' || keyId !== undefined || rest === '/own-server' || editing !== undefined
    /** The Web search section's forms. Each answers with a notice above the section. */
    const searchSettings = async (action: string, form: URLSearchParams) => {
      const back = (notice: { text: string; error?: boolean }) => {
        seeOtherWithNotice(res, who.did, '/settings/models', notice, '#search')
      }
      const state = readState()
      const p = providerById(form.get('provider'))
      try {
        if (action === 'search-provider') {
          const picked = pickableById(form.get('provider'))
          if (!picked || !providersFor(state, who.did).some((x) => x.id === picked.id)) return back({ text: 'Pick a search service.', error: true })
          state.preferences ??= {}
          state.preferences[who.did] = { ...state.preferences[who.did], searchProvider: picked.id }
          saveState(state)
          return back({ text: picked.id === 'languid' ? 'Your agents search on your Languid credit now.' : `Your agents search with your ${picked.name} key now.` })
        }
        if (!p) return back({ text: 'Pick a search service.', error: true })
        if (action === 'search-key-remove') {
          const had = removeSearchKey(state, who.did, p.id)
          saveState(state)
          if (had) log(`${who.handle} removed their own ${p.id} search key`)
          return back(had ? { text: `Removed your ${p.name} key.` } : { text: `You have no ${p.name} key here.`, error: true })
        }
        if (action === 'search-key-test') {
          const key = ownSearchKey(state, who.did, p.id)
          if (!key) return back({ text: `You have no ${p.name} key here.`, error: true })
          const r = await checkSearchKey(p, key, opts.searchKeyFetch ?? fetch)
          return back(r === 'ok' ? { text: `Your ${p.name} key works.` } : { text: r === 'invalid' ? `${p.name} didn't accept your key.` : `Couldn't reach ${p.name}. Try again in a minute.`, error: true })
        }
        const retry = limit('signIn', who.did)
        if (retry) return tooMany(res, retry)
        try {
          await saveSearchKey(state, who.did, p, form.get('key') ?? '', opts.searchKeyFetch ?? fetch)
        } catch (e) {
          if (e instanceof SearchKeyError) return back({ text: e.message, error: true })
          throw e
        }
        state.preferences ??= {}
        state.preferences[who.did] = { ...state.preferences[who.did], searchProvider: p.id }
        saveState(state)
        log(`${who.handle} added their own ${p.id} search key`)
        return back({ text: `Saved your ${p.name} key. Your agents search with it now, at no cost to your credit.` })
      } catch (e: any) {
        log(`${who.handle} /settings/models ${action} failed: ${e?.message ?? e}`)
        return back({ text: 'Could not save that. Try again.', error: true })
      }
    }
    try {
      if (req.method === 'POST') {
        if (!logins!.sameOrigin(req.headers.origin)) throw new XrpcHttpError(403, 'Forbidden', 'This request must come from Languid.')
        if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) throw invalid('send a form')
        // A removed server's page may still post (its Remove, from an old tab), so any server's address is fine here.
        if (!known && serverId === undefined) return writePage(req, res, simplePage(404, 'Not found', '<p><a href="/settings/models">Back to Model connections</a></p>'))
        const form = new URLSearchParams(await readText(req, MAX_BODY.register))
        const action = form.get('action')
        // The welcome page's Credit step posts here with next=/ (its quick buttons): back to this page with next, so
        // creditReturn holds it until the plan sign-in finishes.
        const next = returnPath(form.get('next'))
        // The welcome page's Credit step connects in its own card (creditStepPage): answer back there, not here.
        const welcome = form.get('from') === 'welcome'
        if (action && SEARCH_ACTIONS.includes(action)) return await searchSettings(action, form)
        if (action === 'connect') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          await chatgpt.start(who.did)
          if (welcome) return seeOther(res, '/?connect=chatgpt')
        } else if (action === 'disconnect') await chatgpt.disconnect(who.did)
        else if (action === 'grok-connect') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          await chatgpt.start(who.did, XAI)
          if (welcome) return seeOther(res, '/?connect=grok')
        } else if (action === 'grok-disconnect') await chatgpt.disconnect(who.did, XAI)
        else if (action === 'background' || action === 'auto-title') {
          // Background work is the account's, so it lives here rather than on each agent's Settings.
          const state = readState()
          const prefs = ((state.preferences ??= {})[who.did] ??= {})
          for (const key of action === 'auto-title' ? (['autoTitle'] as const) : (['autoTitle', 'idleSummaries', 'homeIdeas'] as const)) {
            if (form.get(key) === 'on') delete prefs[key]
            else prefs[key] = false
          }
          saveState(state)
        } else if (action === 'claude-save') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          try {
            await claude.save(who.did, form.get('key') ?? '', await chatgpt.runtime(who.did))
          } catch (e) {
            if (e instanceof KeyError && welcome) return seeOtherWithNotice(res, who.did, '/', { text: e.message, error: true }, '&connect=claude')
            if (e instanceof KeyError) return keyView('claude', 400, e.message)
            throw e
          }
        } else if (action === 'claude-remove') await claude.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'openrouter-save') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          try {
            await openrouter.save(who.did, form.get('key') ?? '', await chatgpt.runtime(who.did))
          } catch (e) {
            if (e instanceof KeyError) return keyView('openrouter', 400, e.message)
            throw e
          }
        } else if (action === 'openrouter-connect') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const origin = 'origin' in signIn ? signIn.origin : opts.url
          if (!origin) throw new XrpcHttpError(503, 'Unavailable', 'This service has no public URL for OpenRouter to return to.')
          const started = openrouter.begin(who.did, origin + OPENROUTER_CALLBACK)
          const stateCookie = `${OPENROUTER_STATE_COOKIE}=${started.state}; Path=${OPENROUTER_CALLBACK}; Max-Age=600; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
          res.writeHead(303, { location: started.url, 'set-cookie': next ? [stateCookie, holdCreditReturn(next)] : stateCookie, 'cache-control': 'no-store' })
          return res.end()
        } else if (action === 'openrouter-remove') await openrouter.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'gemini-save' || action === 'vertex-save') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const id = action === 'gemini-save' ? 'gemini' : 'vertex'
          try {
            await keyById[id].save(who.did, form.get('key') ?? '', await chatgpt.runtime(who.did))
          } catch (e) {
            if (e instanceof KeyError) return keyView(id, 400, e.message)
            throw e
          }
        } else if (action === 'gemini-remove') await gemini.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'vertex-remove') await vertex.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'custom-save' || action === 'custom-edit') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const editing = action === 'custom-edit' ? (form.get('id') ?? '') : undefined
          try {
            const saved = await customEndpoints.save(who.did, {
              name: form.get('name') ?? '',
              baseUrl: form.get('baseUrl') ?? '',
              key: form.get('key') ?? '',
              auth: form.get('auth') ?? '',
              models: form.get('models') ?? '',
              contextWindow: form.get('contextWindow') ?? '',
              maxTokens: form.get('maxTokens') ?? '',
              reasoning: form.get('reasoning') === 'on',
              images: form.get('images') === 'on',
            }, await chatgpt.runtime(who.did), editing)
            log(`${who.handle} ${editing === undefined ? 'added' : 'changed'} their own model server ${saved.provider} (${saved.models.length} models)`)
          } catch (e) {
            if (e instanceof EndpointError) return serverView(400, { error: e.message, input: form })
            throw e
          }
          return seeOther(res, '/settings/models')
        } else if (action === 'custom-remove') {
          if (await customEndpoints.remove(who.did, form.get('id') ?? '', await chatgpt.runtime(who.did))) log(`${who.handle} removed one of their own model servers`)
          return seeOther(res, '/settings/models')
        } else throw invalid('unknown action')
        if (welcome) return seeOther(res, '/')
        return seeOther(res, next ? `/settings/models?next=${encodeURIComponent(next)}` : '/settings/models')
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the connection form.</p>'))
      // OpenRouter's page and its sign-in's way back share an address: the way back always carries a query.
      if (url.pathname === OPENROUTER_CALLBACK && (url.searchParams.has('code') || url.searchParams.has('state') || url.searchParams.has('error'))) {
        // Back from OpenRouter. Only a code with a matching state nonce and cookie turns into a key.
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        const cookieState = cookie(req.headers.cookie, OPENROUTER_STATE_COOKIE)
        if (!code || code.length > 512) return keyView('openrouter', 400, 'OpenRouter didn’t connect. Try again.')
        try {
          await openrouter.finish(who.did, code, await chatgpt.runtime(who.did), state, cookieState)
        } catch (e) {
          if (e instanceof KeyError) return keyView('openrouter', 400, e.message)
          throw e
        }
        const clearState = `${OPENROUTER_STATE_COOKIE}=; Path=${OPENROUTER_CALLBACK}; Max-Age=0; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
        res.writeHead(303, { location: '/settings/models', 'set-cookie': clearState, 'cache-control': 'no-store' })
        return res.end()
      }
      if (!known) return writePage(req, res, simplePage(404, 'Not found', '<p><a href="/settings/models">Back to Model connections</a></p>'))
      // The welcome page's old Claude button.
      if (rest === '' && url.searchParams.get('open') === 'claude') return seeOther(res, '/settings/models/claude')
      // A key that's already connected has nothing to set up: its row has Remove.
      if (keyId) return keyById[keyId].status(who.did).status === 'connected' ? seeOther(res, '/settings/models') : keyView(keyId)
      if (rest !== '') return serverView()
      const back = await creditReturn(req, url, who.did)
      if (followCreditReturn(res, back)) return
      return await view(200, back.cookie)
    } catch (e: any) {
      // Deliberately do not expose OAuth provider responses or credentials, to the page or the log (failureText scrubs).
      const status = e instanceof XrpcHttpError ? e.status : 500
      const what = req.method === 'POST' ? 'a form' : 'the page'
      log(`${who.handle} /settings/models ${what} failed (${status}): ${failureText(e)}`)
      if (status >= 500) ops.event({ level: 'error', kind: 'other', subject: who.did, method: 'settings/models', message: `Model connections ${what} failed: ${failureText(e)}` })
      // A form from another address (an old tab, a different host name): nothing went wrong with the owner's keys.
      if (status === 403) return writePage(req, res, simplePage(403, 'Reload and try again', '<p>That form came from an older or different page, so nothing was changed. Your keys and connections are as they were.</p><p><a href="/settings/models">Open Model connections</a></p>'))
      return writePage(req, res, simplePage(status, 'Couldn’t save that', '<p>Something went wrong on our side, and nothing was changed. Your keys and connections are as they were.</p><p><a href="/settings/models">Back to Model connections</a></p>'))
    }
  }

  /** The owner's time zone for a page: one the page sent, else the one they picked on the Machines tab (cookie), else UTC. */
  function zoneOf(req: http.IncomingMessage, sent?: string | null): string {
    if (sent && validZone(sent)) return sent
    const cookieZone = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    try {
      if (cookieZone && validZone(decodeURIComponent(cookieZone))) return decodeURIComponent(cookieZone)
    } catch {}
    return 'UTC'
  }

  /** How the chat draws Machine cards and lines for an owner: their zone, the agent's model, and each model's name and cost of a typical run in credit. */
  async function machineCardContext(h: Harness, did: string, zone: string): Promise<MachineCardContext> {
    const available = await availableOnce(did)
    return {
      zone,
      now: Date.now(),
      agentModel: `${h.config.provider}/${h.config.model}`,
      model: (saved) => {
        const value = canonicalModelId(saved)
        const slash = value.indexOf('/')
        const m = available.find((x) => x.provider === value.slice(0, slash) && x.id === value.slice(slash + 1))
        const cost = m?.cost
        // Only Languid's credit has a price to show: on the owner's own key (or our own GPUs) there's none.
        const priced = m && connectionOf(did, m) === 'languid' && !flatRate(m) && cost && (cost.input || cost.output)
        return { name: m?.name ?? value.slice(slash + 1) ?? value, ...(priced ? { runUsd: managedPrice(typicalRunCost(cost)) } : {}) }
      },
    }
  }

  /** Machines the agent set up from this thread, each with its runs and what they cost: the lines the thread shows for them. */
  async function machineLinesOf(h: Harness, did: string, thread: string): Promise<MachineLine[]> {
    if (!h.recordsOf<Machine>(NSID.machine).some((m) => m.value.madeIn?.thread === thread)) return []
    const machines = (await machinesOf(h)).filter((m) => m.value.madeIn?.thread === thread)
    const spent = machineUsage(reads.view(), did, h.entry.name, USAGE_DAYS)
    const runRecords = h.runRecords()
    return machines.map((m) => {
      const ownKey = runRecords.some((r) => r.value.machine === m.rkey && r.value.ownKey)
      const runUsd = (thread: string) => {
        const recs = runRecords.filter((r) => r.value.machine === m.rkey && r.value.thread === thread)
        return recs.length && !recs.some((r) => r.value.ownKey) ? recs.reduce((n, r) => n + (r.value.chargedUsdMicros ?? 0), 0) / 1e6 : undefined
      }
      return {
        rkey: m.rkey,
        call: m.value.madeIn!.call,
        name: m.value.name,
        enabled: m.value.enabled === true,
        trigger: m.value.trigger,
        runs: m.runs.length,
        ...(!ownKey && spent.has(m.rkey) ? { chargedUsd: spent.get(m.rkey)!.charged } : {}),
        recent: m.runs.slice(0, 2).map((r) => {
          const usd = runUsd(r.wakeup.value.thread)
          return { at: r.wakeup.value.createdAt, thread: r.wakeup.value.thread, ...(r.status === 'done' ? { note: r.note ?? 'Done' } : r.status === 'waiting' ? { note: 'Waiting on you' } : {}), ...(usd !== undefined ? { usd } : {}) }
        }),
      }
    })
  }

  /** The chat page's contents for one of the caller's agents. */
  async function chatView(name: string, caller: Caller, url: URL, zone = 'UTC') {
    const h = await store(name, caller.did)
    await refreshRunners(h)
    // Questions a restart left open get a run again, so the page can show them and take the answer.
    adoptAllParked(h)
    const available = await offeredTo(caller.did, name, await keepRunnable(h, caller.did))
    const threads = h.threadList()
    const wanted = url.searchParams.get('thread')
    const thread = url.searchParams.has('new') ? undefined : wanted ? requireThread(h, wanted) : threads[0]?.rkey
    // The chat shows all of it, before the latest summary too.
    if (thread) await Promise.all([h.hydrate(thread), h.prepareThread(thread)])
    const r = thread ? runs.activeFor(name, thread) : undefined
    const live = r && r.status === 'running' ? r : undefined
    const approvals = new Map<string, Extract<RunEvent, { type: 'approval' }>>()
    const calls = new Map<string, ChatCall>()
    for (const e of live?.events ?? []) {
      if (e.type === 'approval') approvals.set(e.id, e)
      else if (e.type === 'decision') approvals.delete(e.id)
      else if (e.type === 'tool_call') calls.set(e.id, { id: e.id, tool: e.tool, arguments: e.arguments, computer: e.computer, activity: 'running' })
      else if (e.type === 'tool_result') calls.delete(e.id)
    }
    const state = reads.view()
    const o = state.owners?.[caller.did]
    return chatPage({
      agent: name,
      viewer: caller.did,
      displayName: displayNameOf(state.agents[name] ?? h.entry),
      handle: h.entry.agent.handle,
      ...(isOwnAccountAgent(h.entry.agent.did, caller.did) ? { you: true } : {}),
      model: (() => {
        const saved = thread ? h.threads.find((t) => t.rkey === thread)?.value.model : undefined
        const own = saved && canonicalModelRef(saved.provider, saved.id)
        return own && available.some((m) => m.provider === own.provider && m.id === own.id) ? `${own.provider}/${own.id}` : `${h.config.provider}/${h.config.model}`
      })(),
      reasoning: (() => {
        try {
          return h.reasoning(thread)
        } catch {
          return 'off'
        }
      })(),
      models: available.map(pickerModel(caller.did)),
      favoriteModels: canonicalModelIds(state.preferences?.[caller.did]?.favoriteModels),
      recentModels: canonicalModelIds(state.preferences?.[caller.did]?.recentModels),
      houseModels: houseModels(),
      voice: canTranscribe(),
      autoApproval: autoRefusal(state, caller.did) ? 'no_credit' : 'on',
      alwaysAllowed: h.alwaysAllowed(),
      approval: permissionsOf(h),
      ...(thread && outsideTurns(h, thread) ? { outside: true } : {}),
      computers: [...h.computers.keys()].map((m) => ({ name: m, online: h.runners.online(m) })),
      threads,
      thread,
      ...(thread ? chatItems(h, thread, caller.did) : { items: [], hidden: 0 }),
      tasks: thread ? (state.tasks ?? []).filter((t) => t.agent === h.entry.name && t.parent === thread).length : 0,
      machineCard: await machineCardContext(h, caller.did, zone),
      // The details panel: what this thread's runs cost, and the agent's MCP servers (signed out when its last listing asked for a sign-in).
      ...(thread ? { spentUsd: h.runRecords().filter((r) => r.value.thread === thread && !r.value.ownKey).reduce((n, r) => n + (r.value.chargedUsdMicros ?? 0), 0) / 1e6 } : {}),
      tools: (h.mcp as AgentMcp).servers().map((s) => ({
        slug: s.slug,
        name: s.url ? (() => { try { return new URL(s.url).host.replace(/^(api|mcp)\./, '') } catch { return s.slug } })() : (s.server ?? s.slug),
        ...(s.url && !mcpHost().signedIn((h.mcp as AgentMcp).principal(s), s.url) && mcpHost().needsSignIn((h.mcp as AgentMcp).principal(s), s.url) ? { signedOut: true } : {}),
      })),
      ...(thread ? { machineLines: await machineLinesOf(h, caller.did, thread) } : {}),
      ...(thread && !live && (h.chatIntent(thread) || h.interruptedCalls(thread, bootedAt).length) ? { interrupted: pickingUp.has(runKey(h.entry.name, thread)) ? 'pending' : true } : {}),
      ...(live
        ? {
            run: {
              id: live.id,
              since: live.events.length,
              calls: [...calls.values()].map((call) => approvals.has(call.id) ? { ...call, activity: 'awaiting' } : call),
              approvals: await withRecordCards([...approvals.values()], () => askerOf(h, caller.did)),
            },
          }
        : {}),
      ...(o?.budgetUsd !== undefined ? { budget: { budgetUsd: o.budgetUsd, spentUsd: o.spentUsd ?? 0 } } : {}),
    })
  }

  let domainCache: string | undefined
  /** The handle suffix new owners get: the PDS's first handle domain. */
  const ownerDomain = async () => (domainCache ??= await handleDomain(reads.pds()))
  // The sign-in pages' example handle uses this PDS's domain (you.test on a self-hosted install).
  void ownerDomain().then(setHandleExample, () => undefined)
  /**
   * A bare label ("hila") is someone's handle on this PDS ("hila.languid.ai") only when that handle
   * exists; anything else is left as typed, and sign-in asks for the whole handle. Full handles and
   * DIDs are left alone: owners can be on any PDS.
   */
  async function expandHandle(raw: string): Promise<string> {
    const h = raw.trim().replace(/^@/, '')
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(h)) return raw
    try {
      const full = `${h.toLowerCase()}${await ownerDomain()}`
      // Without a resolver (a test's fake sign-in), the label is taken as a handle here, as before.
      if (!protocol?.resolve) return full
      return (await protocol.resolve(full)) ? full : raw
    } catch {
      return raw
    }
  }

  /**
   * Bluesky avatars for the sidebar (the owner's account row, the account menu's other signed-in accounts), by DID,
   * from the public AppView's profile. A derived cache: nothing is stored, a restart refetches it. A page uses what's
   * cached and never waits: a missing or stale entry is fetched in the background for the next page, at most once an
   * hour per DID (a failure counts, so an unreachable AppView isn't asked on every page). Every page warms the other
   * accounts too, and switching waits briefly for the next account's (avatarReady), so a switch doesn't drop to the
   * initial (Cameron, 2026-12-08: "they seem to disappear when I switch accounts").
   */
  const avatarCache = new Map<string, { at: number; avatar?: string; pending?: Promise<void> }>()
  function avatarOf(did: string | undefined): string | undefined {
    // Not under `node --test`: tests don't reach Bluesky.
    if (!did?.startsWith('did:') || process.env.NODE_TEST_CONTEXT) return undefined
    const hit = avatarCache.get(did)
    if (!hit || (!hit.pending && Date.now() - hit.at > 3_600_000)) {
      if (avatarCache.size > 5000) avatarCache.clear()
      const pending = fetch(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`, { signal: AbortSignal.timeout(3000) })
        .then(async (r) => {
          const avatar = r.ok ? ((await r.json()) as { avatar?: unknown }).avatar : hit?.avatar
          avatarCache.set(did, { at: Date.now(), ...(typeof avatar === 'string' && avatar.startsWith('https://cdn.bsky.app/') ? { avatar } : {}) })
        })
        // Keep the last avatar we had; the hour's wait still applies.
        .catch(() => {
          avatarCache.set(did, { at: Date.now(), ...(hit?.avatar ? { avatar: hit.avatar } : {}) })
        })
      avatarCache.set(did, { at: Date.now(), ...(hit?.avatar ? { avatar: hit.avatar } : {}), pending })
    }
    return hit?.avatar
  }
  /** Fetches `did`'s avatar if it isn't cached, waiting at most `ms`: before a redirect to a page that shows it. */
  async function avatarReady(did: string, ms: number): Promise<void> {
    avatarOf(did)
    const pending = avatarCache.get(did)?.pending
    if (pending) await Promise.race([pending, new Promise((r) => setTimeout(r, ms).unref())])
  }

  const typeaheadCache = new Map<string, { at: number; actors: TypeaheadActor[] }>()
  /**
   * Accounts whose handle or name starts like `q`, for the sign-in field's suggestions: Bluesky's
   * public AppView search, asked from here so the person's typing goes to one place. Avatars are
   * Bluesky CDN URLs. Empty on any failure: suggestions are a convenience, never in the way.
   */
  async function typeahead(raw: string): Promise<TypeaheadActor[]> {
    const q = raw.trim().replace(/^@/, '').toLowerCase().slice(0, 64)
    if (q.length < 2 || !/^[a-z0-9][a-z0-9.\- ]*$/.test(q)) return []
    const hit = typeaheadCache.get(q)
    if (hit && Date.now() - hit.at < 60_000) return hit.actors
    try {
      const r = await fetch(`https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead?limit=6&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(3000) })
      if (!r.ok) return []
      const body = (await r.json()) as { actors?: { did?: unknown; handle?: unknown; displayName?: unknown; avatar?: unknown }[] }
      const actors = (body.actors ?? []).flatMap((a) =>
        typeof a.did === 'string' && typeof a.handle === 'string' && a.handle !== 'handle.invalid'
          ? [{ did: a.did, handle: a.handle, ...(typeof a.displayName === 'string' && a.displayName.trim() ? { displayName: a.displayName.trim().slice(0, 64) } : {}), ...(typeof a.avatar === 'string' && a.avatar.startsWith('https://cdn.bsky.app/') ? { avatar: a.avatar } : {}) }]
          : [],
      )
      if (typeaheadCache.size > 500) typeaheadCache.clear()
      typeaheadCache.set(q, { at: Date.now(), actors })
      return actors
    } catch {
      return []
    }
  }

  /**
   * Sign-up with an owner invite: GET shows the form, POST makes the account on this service's PDS
   * and adds its DID to the owners who may sign in. The invite is used up only when that works.
   */
  async function signupRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const openSignup = process.env.LANGUID_OPEN_SIGNIN === '1'
    const page = (p: Page) => writePage(req, res, p)
    if (!logins || !('origin' in signIn)) return page(simplePage(404, 'No sign-up', `<p>This service doesn't offer sign-up: ${esc('reason' in signIn ? signIn.reason : 'sign-in is off')}.</p>`))
    // A spent link opened again by the person who just used it (Back after a failed PDS sign-in, a
    // resubmitted form): signed in goes home, and a browser that made an account here gets its sign-in
    // step again. Anyone else is told the link is used up.
    const gone = () => {
      if (webSession(req.headers.cookie)) return seeOther(res, '/')
      const made = cookie(req.headers.cookie, SIGNED_UP_COOKIE)
      const handle = made && Object.values(reads.view().owners ?? {}).find((o) => o.handle === made)?.handle
      return page(handle ? signupDonePage(handle, (signIn as { origin: string }).origin) : signupGonePage())
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const retry = limit('pages', ip)
      if (retry) return tooMany(res, retry)
      const code = url.searchParams.get('code') ?? ''
      // Open sign-in: anyone may make an account here, no invite (Create an account on the landing).
      if (!code && openSignup) return page(signupPage('', await ownerDomain(), signIn.origin, { emailOn: !!comailConfig(), open: true }))
      const invite = findOwnerInvite(reads.view(), code)
      if (!invite) return gone()
      // A test sign-up comes filled in: a fresh handle and a password to copy for the sign-in step.
      const test = invite.invite.test ? { test: true, handle: `test-${crypto.randomBytes(4).toString('hex').slice(0, 6)}`, password: crypto.randomBytes(9).toString('base64url') } : {}
      return page(signupPage(code, await ownerDomain(), signIn.origin, { ...test, emailOn: !!comailConfig() }))
    }
    if (req.method !== 'POST') return page(notFoundPage(url.pathname))
    const retry = limit('signIn', ip)
    if (retry) return page(withRetry(simplePage(429, 'Slow down', `<p>Too many sign-up attempts from this address. Try again in ${retry} seconds.</p>`), retry))
    const form = new URLSearchParams(await readText(req, MAX_BODY.register))
    const code = form.get('code') ?? ''
    const password = form.get('password') ?? ''
    if (!logins.sameOrigin(req.headers.origin)) return page(simplePage(403, 'Not from here', `<p>This sign-up didn't come from this service's own page.</p>`))
    const domain = await ownerDomain()
    const typed = (form.get('handle') ?? '').trim().toLowerCase().replace(/^@/, '')
    const label = typed.endsWith(domain) ? typed.slice(0, -domain.length) : typed
    const email = comailConfig() ? (form.get('email') ?? '').trim() : ''
    const again = (error: string, status = 400) => {
      // No account, so no DID: the invite stands in for the owner (src/funnel.ts).
      const invite = findOwnerInvite(reads.view(), code)
      if (invite && !invite.invite.test && reads.owner()) void funnel.record('sign-up-failed', signupOwner(invite.key), { handle: label.slice(0, 40), detail: scrub(error, 300) })
      return page(signupPage(code, domain, signIn.origin, { error, handle: label, status, test: invite?.invite.test, email, emailOn: !!comailConfig(), open: !code && openSignup }))
    }
    const open = !code && openSignup
    if (!open && !findOwnerInvite(reads.view(), code)) return gone()
    if (email && !validEmail(email)) return again("That doesn't look like an email address. Leave it blank to skip it.")
    if (!HANDLE_LABEL.test(label) || label.includes('--')) return again('Handles are 3 to 20 characters: a–z, 0–9, and hyphens in the middle.')
    if (password.length < MIN_PASSWORD) return again(`Passwords need at least ${MIN_PASSWORD} characters.`)
    const handle = `${label}${domain}`
    try {
      checkHandle(handle)
    } catch (e: any) {
      return again(sentence(e.message))
    }
    // Per handle, not global: the invite is taken and put back with no await between reading and saving
    // the state, so sign-ups on one link can run side by side (a room arrives at once).
    return withLock(`signup:${handle}`, async () => {
      // Take the invite first, so two submissions of one link can't both make accounts; put it back if this fails.
      const state = readState()
      const found = open ? undefined : findOwnerInvite(state, code)
      if (!open && !found) return gone()
      if (state.agents[label] || state.deletedAgents?.[label]) return again(`${handle} is taken.`, 409)
      if (found) {
        takeOwnerInvite(state, found.key)
        saveState(state)
      }
      let did: string
      try {
        did = (await createAccount(state.pds, handle, password)).did
      } catch (e: any) {
        if (found) {
          const back = readState()
          returnOwnerInvite(back, found.key, found.invite)
          saveState(back)
        }
        const message = String(e?.message ?? e)
        log(`sign-up as ${handle} failed: ${message}`)
        if (/handle/i.test(message) && /taken|exists|unavailable/i.test(message)) return again(`${handle} is taken.`, 409)
        if (/handle/i.test(message)) return again(sentence(message))
        return again("The PDS didn't make the account. Try again in a minute.", 502)
      }
      const after = readState()
      after.owners = {
        ...after.owners,
        // Without an invite, the same owner open sign-in makes, with the same starting credit.
        [did]: !found
          ? { handle, createdAt: new Date().toISOString(), budgetUsd: OPEN_SIGNIN_CREDIT_USD, spentUsd: 0, open: true }
          : {
              handle,
              createdAt: new Date().toISOString(),
              ...(found.invite.budgetUsd !== undefined ? { budgetUsd: found.invite.budgetUsd, spentUsd: 0 } : {}),
              ...(found.invite.model ? { model: found.invite.model } : {}),
              ...(found.invite.test ? { test: true } : {}),
              invite: inviteRef(found.key),
            },
      }
      if (found && found.invite.budgetUsd !== undefined) after.creditGrants = { ...after.creditGrants, [`invite:${did}`]: { did, usd: found.invite.budgetUsd, source: 'invite', at: new Date().toISOString() } }
      // Their account email, confirmed by a link: there's no page to type a code on mid-sign-up.
      const emailToken = email ? startEmailLink(after, did, email) : undefined
      saveState(after)
      log(`sign-up: ${handle} (${did})${!found ? ' (open)' : `${found.invite.test ? ' (test)' : ''}${found.invite.budgetUsd !== undefined ? `, budget $${found.invite.budgetUsd}` : ''}`}`)
      funnelStep('signed-up', did)
      if (emailToken) {
        const link = `${(signIn as { origin: string }).origin}/settings/email/confirm?t=${emailToken}`
        void sendAccountEmail(accountMailDeps, 'confirm', email, confirmLinkEmail(link)).then((r) => r.error && log(`sign-up: ${handle}'s confirm email not sent: ${r.error}`))
      }
      // Remembered for a day so this browser coming back to the spent link gets its sign-in step (gone()).
      const secure = (signIn as { origin: string }).origin.startsWith('https:')
      const made = `${SIGNED_UP_COOKIE}=${handle}; Path=/signup; Max-Age=86400; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
      const remember = (p: Page): Page => {
        const prior = p.headers['set-cookie']
        return { ...p, headers: { ...p.headers, 'set-cookie': [...(prior === undefined ? [] : Array.isArray(prior) ? prior : [prior]), made] } }
      }
      // Straight on to signing in at the PDS, rather than a page with one more button to press.
      try {
        return page(remember(await logins!.startWeb(handle, req.headers.origin)))
      } catch (e: any) {
        log(`sign-in after sign-up as ${handle} didn't start: ${e?.message ?? e}`)
        return page(remember(signupDonePage(handle, (signIn as { origin: string }).origin)))
      }
    })
  }

  // ---- MCP: other agents talk to yours (src/mcp.ts) ---------------------------------------------

  /** Longest a tool call waits for a reply. MCP clients give up on a call after 30 to 60 seconds. */
  const MCP_MAX_WAIT_MS = 25_000
  const MCP_MAX_REPLY = 32_000
  const mcpCodes = new AuthCodes()

  type McpCtx = { caller: Caller; signal: AbortSignal }

  /** An agent the caller may message, by name, handle or DID. Only their own, for now. */
  function mcpAgent(ref: unknown, caller: Caller) {
    if (typeof ref !== 'string' || !ref.trim()) throw new McpToolError('agent is required: a name, handle or DID from list_agents')
    const want = ref.trim().replace(/^@/, '').toLowerCase()
    const state = reads.view()
    const entry = Object.values(state.agents).find((a) => a.name === want || a.agent.did === ref.trim() || a.agent.handle.toLowerCase() === want)
    if (!entry || entry.owner !== caller.did) throw new McpToolError(`no agent "${ref}" that you can message; list_agents shows yours`)
    return entry
  }

  const textOf = (m: { value: { parts: { type: string; text?: string }[] } }) =>
    m.value.parts.flatMap((p) => (p.type === 'text' && p.text ? [p.text] : [])).join('\n').trim()

  /** A message id as MCP callers see it: `<agent>/<message rkey>`. */
  const mcpMessageId = (agent: string, rkey: string) => `${agent}/${rkey}`

  /**
   * The answer to one user message, from the thread's records: the assistant messages after it, up
   * to the one that ends the turn. A run in memory only says it is still going, and what it has
   * written so far; a restart loses nothing a caller needs.
   */
  function mcpReply(h: Harness, rkey: string) {
    const name = h.entry.name
    const sent = h.messages.find((m) => m.rkey === rkey && m.value.role === 'user')
    if (!sent) throw new McpToolError(`no message ${mcpMessageId(name, rkey)}`)
    const thread = sent.value.thread
    const ordered = h.messages
      .filter((m) => m.value.thread === thread)
      .map((m) => ({ m, key: transcriptKey(m) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((x) => x.m)
    const after = ordered.slice(ordered.findIndex((m) => m.rkey === rkey) + 1)
    const steps: typeof after = []
    let end: (typeof after)[number] | undefined
    for (const m of after) {
      if (m.value.role === 'user') continue
      steps.push(m)
      if (m.value.stopReason !== 'toolUse') {
        end = m
        break
      }
    }
    const run = runs.activeFor(name, thread)
    let reply = steps.map(textOf).filter(Boolean).join('\n\n')
    let status: 'done' | 'working' | 'waiting' | 'error' | 'stopped' | 'no_reply'
    let error: string | undefined
    if (end && end.value.stopReason !== 'error' && end.value.stopReason !== 'aborted') status = 'done'
    else if (run && run.status === 'running') {
      status = 'working'
      if (run.partial?.trim()) reply = [reply, run.partial.trim()].filter(Boolean).join('\n\n')
    } else if (end?.value.stopReason === 'aborted') status = 'stopped'
    else if (end?.value.stopReason === 'error') {
      status = 'error'
      error = end.value.errorMessage ?? 'the model call failed'
    } else if (h.pending(thread)) status = 'waiting'
    else status = 'no_reply'
    const truncated = reply.length > MCP_MAX_REPLY
    return {
      message_id: mcpMessageId(name, rkey),
      agent: name,
      thread,
      status,
      ...(reply ? { reply: truncated ? reply.slice(0, MCP_MAX_REPLY) : reply } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(error ? { error } : {}),
      ...(status === 'working' || status === 'waiting' ? { hint: 'not finished: call get_reply with this message_id (never send the message again)' } : {}),
      ...(status === 'waiting' ? { note: 'saved, and waiting for a run: you have the most runs going at once, so it is answered when one ends' } : {}),
    }
  }

  /** mcpReply, waiting up to `waitMs` for it to finish. A wait running out never cancels anything. */
  async function mcpWaitReply(agent: string, rkey: string, caller: Caller, waitMs: number, signal: AbortSignal) {
    const deadline = Date.now() + waitMs
    for (;;) {
      const h = await store(agent, caller.did)
      const sent = h.messages.find((m) => m.rkey === rkey)
      if (sent) await h.hydrate(sent.value.thread)
      const r = mcpReply(h, rkey)
      if ((r.status !== 'working' && r.status !== 'waiting') || Date.now() >= deadline || signal.aborted) return r
      await new Promise((resolve) => setTimeout(resolve, Math.min(300, Math.max(0, deadline - Date.now()))))
    }
  }

  /** send_message's send: the message is saved and a run started (or queued) before this returns. */
  async function mcpSend(args: Record<string, unknown>, caller: Caller) {
    const entry = mcpAgent(args.agent, caller)
    const text = str(args, 'text', { required: true, max: 16000 })!
    const retry = limit('model', caller.did)
    if (retry) throw new McpToolError(`too many messages; try again in ${retry}s`)
    const sent = await startRun(
      caller,
      { agent: entry.name, prompt: text, thread: str(args, 'thread', { max: 64 }), via: 'mcp', clientMessageId: str(args, 'client_message_id', { max: 128 }) },
      'deny',
    )
    return { agent: entry.name, rkey: sent.message.split('/').pop()!, accepted: sent.accepted }
  }

  // ---- messages from others (src/messaging.ts) -------------------------------------------------

  const replyCap = new ReplyCap()

  /** Any agent on this service, by name, handle or DID. */
  function agentByRef(ref: unknown) {
    if (typeof ref !== 'string' || !ref.trim()) throw invalid('agent is required: its handle or DID')
    const raw = ref.trim().replace(/^@/, '')
    const want = raw.toLowerCase()
    const entry = Object.values(reads.view().agents).find((a) => a.agent.did === raw || a.agent.handle.toLowerCase() === want || a.name === want)
    if (!entry) throw new XrpcHttpError(404, 'AgentNotFound', `no agent ${raw} on this Languid`)
    return entry
  }

  /** Whether `owner` follows `sender` on Bluesky, from the public AppView. */
  async function ownerFollows(owner: string, sender: string): Promise<boolean> {
    const u = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getRelationships')
    u.searchParams.set('actor', owner)
    u.searchParams.append('others', sender)
    const r = await fetch(u, { signal: AbortSignal.timeout(5000) })
    if (!r.ok) return false
    const body = (await r.json()) as { relationships?: { did?: string; following?: string }[] }
    return !!body.relationships?.some((x) => x.did === sender && x.following)
  }

  /**
   * A message from someone other than the agent's owner: let in by the owner's list (messaging.ts gate), asked about in
   * the owner's Inbox, or turned away. Let in, it goes into the sender's own thread with the agent, a visitor's thread,
   * and the owner pays for the reply as for any turn. `admitted`: the owner already said yes to this one (the Inbox).
   */
  async function deliverMessage(sender: { did: string; via: string }, input: { agent: unknown; text: unknown; clientMessageId?: unknown }, admitted = false) {
    const entry = agentByRef(input.agent)
    const owner = entry.owner ?? reads.installOwner()
    if (!owner) throw new XrpcHttpError(404, 'AgentNotFound', 'that agent has no owner')
    if (sender.did === owner) throw invalid(`${entry.agent.handle} is your own agent: talk to it in its chat`)
    if (sender.did === entry.agent.did) throw invalid("an agent can't message itself")
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!text) throw invalid('text is required')
    if (text.length > 16_000) throw invalid('text is too long (at most 16,000 characters)')
    const clientMessageId = typeof input.clientMessageId === 'string' && input.clientMessageId && input.clientMessageId.length <= 64 ? input.clientMessageId : undefined
    const h = await store(entry.name, null)
    const handle = await handleOfDid(sender.did)
    const shownSender = handle === sender.did ? sender.did : `@${handle}`
    if (!admitted) {
      const said = await gate(h.messaging(), sender.did, () => ownerFollows(owner, sender.did), h.members())
      if (said === 'no') throw new XrpcHttpError(403, 'NotAccepting', `${entry.agent.handle} isn't taking messages from you`)
      if (said === 'ask') {
        // One open question per sender: a second message waits behind it, unsaid.
        const open = h.approvalRequests().find((r) => r.value.tool === MESSAGE_METHOD && h.requestOpen(r) && (() => { try { return JSON.parse(r.value.arguments).from === sender.did } catch { return false } })())
        if (open) return { status: 'waiting' as const, agent: entry.agent.handle, note: `${entry.agent.handle}'s owner hasn't answered your first message yet` }
        const config = h.configRecord()
        if (!config) throw new XrpcHttpError(503, 'NotReady', 'that agent is not ready for messages')
        const request = await h.writeApprovalRequest({
          thread: '',
          call: { uri: config.uri, cid: config.cid },
          tool: MESSAGE_METHOD,
          arguments: JSON.stringify({ from: sender.did, handle, via: sender.via, text, ...(clientMessageId ? { clientMessageId } : {}) }),
          intention: `talk to ${entry.agent.handle}`,
          expiresAt: NEVER_EXPIRES,
          createdAt: now(),
        })
        log(`${entry.name}: ${shownSender} asked to message it (${request.uri})`)
        return { status: 'waiting' as const, agent: entry.agent.handle, note: `${entry.agent.handle}'s owner decides whether to let you in; your message waits until then` }
      }
    }
    if (!replyCap.take(entry.name, sender.did)) throw new XrpcHttpError(429, 'TooManyMessages', `at most ${DAILY_REPLIES} messages a day to ${entry.agent.handle}; try again tomorrow`)
    const thread = await withLock(entry.name, async () => h.threads.find((t) => t.value.visitor?.did === sender.did)?.rkey ?? (await h.newThread(`Messages from ${shownSender}`, { named: true, visitor: { did: sender.did, ...(handle !== sender.did ? { handle } : {}) } })).rkey)
    // A did:web can be long: bound the key, so startRun's 128-character limit never refuses the message.
    const sent = await startRun(
      { did: owner, via: 'token' },
      { agent: entry.name, prompt: text, thread, via: 'message', from: { did: sender.did, via: 'message' }, ...(clientMessageId ? { clientMessageId: boundedId(`${sender.did}:${clientMessageId}`, { max: 128, rkey: false }) } : {}), queue: true },
      'ask',
    )
    log(`${entry.name}: message from ${shownSender} in ${thread} (${sent.accepted})`)
    // Queued behind a run going in that thread: saved once that run ends, so there's no id yet; getMessageReply finds the latest.
    return { status: 'sent' as const, agent: entry.agent.handle, ...(sent.message ? { message_id: `${entry.agent.did}/${sent.message.split('/').pop()}` } : {}), thread }
  }

  /** The reply to a sender's message (by id), or to their latest one when none is named: only their own. */
  async function messageReply(sender: string, input: { agent?: unknown; message?: unknown }): Promise<{ status: string; agent: string; message_id?: string; reply?: string; truncated?: boolean; note?: string }> {
    let agentRef = input.agent
    let rkey: string | undefined
    if (typeof input.message === 'string' && input.message.includes('/')) {
      agentRef = input.message.slice(0, input.message.lastIndexOf('/'))
      rkey = input.message.slice(input.message.lastIndexOf('/') + 1)
    }
    const entry = agentByRef(agentRef)
    const h = await store(entry.name, null)
    const thread = h.threads.find((t) => t.value.visitor?.did === sender)?.rkey
    if (!thread) return { status: 'no_reply', agent: entry.agent.handle, note: 'no messages from you have been let in yet' }
    await h.hydrate(thread)
    const mine = h.messages.filter((m) => m.value.thread === thread && m.value.role === 'user' && m.value.author === sender)
    const sent = rkey ? mine.find((m) => m.rkey === rkey) : mine.sort((a, b) => (transcriptKey(a) < transcriptKey(b) ? -1 : 1)).at(-1)
    if (!sent && !rkey) return { status: 'no_reply', agent: entry.agent.handle, note: 'no messages from you have been saved yet' }
    if (!sent) throw new XrpcHttpError(404, 'MessageNotFound', 'no such message of yours')
    const r = mcpReply(h, sent.rkey)
    return { status: r.status, agent: entry.agent.handle, message_id: `${entry.agent.did}/${sent.rkey}`, ...(r.reply ? { reply: r.reply } : {}), ...(r.truncated ? { truncated: true } : {}) }
  }


  /** message_agent: one agent messages another as itself, and waits up to two minutes for the reply. */
  async function messageFromAgent(agent: string, args: { to: string; text: string }) {
    const from = reads.requireAgent(agent).agent.did
    const out = await deliverMessage({ did: from, via: 'agent' }, { agent: args.to, text: args.text })
    if (out.status === 'waiting') return { text: `Not delivered yet: ${out.note}.`, isError: false }
    const deadline = Date.now() + 120_000
    for (;;) {
      const r = await messageReply(from, out.message_id ? { message: out.message_id } : { agent: args.to })
      if (r.status !== 'working' && r.status !== 'waiting' && r.status !== 'no_reply') return { text: r.reply ? `${out.agent} replied:\n\n${r.reply}` : `${out.agent} gave no reply (${r.status}).`, isError: false }
      if (Date.now() >= deadline) return { text: `Sent to ${out.agent}; no reply yet.${r.reply ? ` So far:\n\n${r.reply}` : ''}`, isError: false }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }

  /**
   * MCP Tasks (docs/mcp.md#get-replies-as-mcp-tasks): a task is one sent message. Its id is the message id with a MAC
   * binding it to the caller, so nothing is stored: status and result are read from the thread's
   * records and the run answering it, the same as get_reply.
   */
  const mcpTasks: McpTasks<McpCtx> = {
    async get(taskId, { caller }) {
      const { h, rkey } = await mcpTaskMessage(taskId, caller)
      const r = mcpReply(h, rkey)
      const sent = h.messages.find((m) => m.rkey === rkey)!
      const times = h.messages.filter((m) => m.value.thread === sent.value.thread && m.value.createdAt >= sent.value.createdAt).map((m) => m.value.createdAt)
      const lastUpdatedAt = r.status === 'working' ? new Date().toISOString() : times.sort().at(-1) ?? sent.value.createdAt
      const base = { createdAt: sent.value.createdAt, lastUpdatedAt }
      if (r.status === 'working') return { ...base, status: 'working', statusMessage: 'the agent is working on its reply' }
      if (r.status === 'waiting') return { ...base, status: 'working', statusMessage: 'saved, and waiting for a run to free up' }
      if (r.status === 'stopped') return { ...base, status: 'cancelled', statusMessage: 'the run was stopped before it finished' }
      return { ...base, status: 'completed', result: r }
    },
    async cancel(taskId, { caller }) {
      const { h, rkey } = await mcpTaskMessage(taskId, caller)
      const thread = h.messages.find((m) => m.rkey === rkey)!.value.thread
      if (mcpReply(h, rkey).status !== 'working') return
      const run = runs.activeFor(h.entry.name, thread)
      if (run?.status === 'running') await runs.controls(run.id)?.stop()
    },
  }

  /** The message a task id names, if the caller was given that id. */
  async function mcpTaskMessage(taskId: string, caller: Caller) {
    const ref = mcpTaskRef(recoverySecret, caller.did, taskId)
    const at = ref?.lastIndexOf('/') ?? -1
    if (!ref || at <= 0) throw new McpToolError('Task not found')
    const entry = mcpAgent(ref.slice(0, at), caller)
    const h = await store(entry.name, caller.did)
    const rkey = ref.slice(at + 1)
    const sent = h.messages.find((m) => m.rkey === rkey && m.value.role === 'user')
    if (!sent) throw new McpToolError('Task not found')
    await h.hydrate(sent.value.thread)
    return { h, rkey }
  }

  // ---- tasks (docs/agents.md) ----------------------------------------------------------------

  /** The first message of a task's thread: what it is, then the job. */
  const taskPrompt = (prompt: string, title: string) =>
    `You are working on a task for your thread "${title}". Do the job below on your own: no one will answer questions here. ` +
    'Your final reply goes back to that thread as the result, so make it complete: what you found or did, and anything it needs to carry on.\n\n' +
    prompt

  /** The last thing an agent said in a thread, from its records. */
  function lastReply(h: Harness, thread: string): string {
    const said = h.messages
      .filter((m) => m.value.thread === thread && m.value.role === 'assistant' && m.value.stopReason !== 'error')
      .sort((a, b) => (transcriptKey(a) < transcriptKey(b) ? -1 : 1))
      .map(textOf)
      .filter(Boolean)
    return said.at(-1) ?? ''
  }

  /** A task not yet delivered (state.tasks), by agent and the task's thread. */
  const taskEntry = (agent: string, thread: string): PendingTask | undefined => (reads.view().tasks ?? []).find((t) => t.agent === agent && t.thread === thread)
  function dropTask(agent: string, thread: string) {
    const state = readState()
    const left = (state.tasks ?? []).filter((t) => !(t.agent === agent && t.thread === thread))
    if (left.length === (state.tasks ?? []).length) return
    if (left.length) state.tasks = left
    else delete state.tasks
    saveState(state)
  }
  /** A function that does its work only the first time it's called. */
  const once = (f: () => void) => {
    let done = false
    return () => {
      if (!done) {
        done = true
        f()
      }
    }
  }

  /**
   * `task` (docs/agents.md): the same agent, on a new child thread, on the job. Returns at once with
   * the task's id; the task runs on its own (driveTask), and when it ends its result wakes the
   * thread that started it (deliverTask). state.tasks keeps the promise across restarts. No cap on
   * how many or how long.
   */
  async function startTask(agent: string, from: { thread: string; call: string }, args: { prompt: string; title?: string; model?: string }) {
    const h = await store(agent, null)
    const owner = reads.agent(agent)?.owner ?? h.entry.owner ?? reads.installOwner()
    const parentRun = runs.activeFor(agent, from.thread)
    // A run with no controls (a local client's call) has no one to ask.
    const approval: ApprovalMode = (parentRun ? runs.controls(parentRun.id)?.mode?.() : undefined) ?? 'deny'
    let model: { provider: string; id: string; reasoning?: string } | undefined
    if (args.model) {
      const slash = args.model.indexOf('/')
      const provider = slash > 0 ? args.model.slice(0, slash) : ''
      const id = slash > 0 ? args.model.slice(slash + 1) : ''
      const available = await (await ownerModels(owner)).getAvailable().catch(() => [])
      if (!available.some((m) => m.provider === provider && m.id === id)) return { text: `${args.model} isn't a model your owner can use. Give provider/id, or leave model out. Nothing was started.`, isError: true }
      model = { provider, id }
    } else model = h.threads.find((t) => t.rkey === from.thread)?.value.model
    const parentTitle = h.threads.find((t) => t.rkey === from.thread)?.value.title ?? 'main thread'
    const title = (args.title || args.prompt).replace(/\s+/g, ' ').trim().slice(0, 80)
    const child = await withLock(agent, () => h.newThread(title, { named: true, parent: { ...from, wake: true } }))
    try {
      if (model) await withLock(agent, () => h.setThreadModel(child.rkey, model))
      await h.persistUser(child.rkey, { role: 'user', content: taskPrompt(args.prompt, parentTitle), timestamp: Date.now() }, { did: h.entry.agent.did, via: 'agent' })
    } catch (e: any) {
      await withLock(agent, () => h.deleteThread(child.rkey)).catch(() => {})
      return { text: `The task didn't start: ${e?.message ?? e}`, isError: true }
    }
    const state = readState()
    state.tasks = [...(state.tasks ?? []), { agent, owner, thread: child.rkey, parent: from.thread, approval, via: parentRun?.via ?? 'agent', startedAt: child.value.createdAt }]
    saveState(state)
    log(`${agent}: task ${child.rkey} for call ${from.call} on ${from.thread} (writes: ${approval})`)
    void driveTask(agent, child.rkey)
    return {
      text:
        `Task ${child.rkey} started. It works on its own, in a thread of its own. When it ends, its result wakes this thread as a new message, however long that takes. ` +
        `Carry on with other work, or end your turn if there is nothing else to do now.\n\nTask thread: ${child.rkey}`,
      isError: false,
      thread: child.rkey,
    }
  }

  /**
   * Run a task's thread until it's answered: waits in line for one of the owner's run slots, then
   * runs (or picks up a run a restart cut off). A task with nothing left to do is delivered.
   */
  async function driveTask(agent: string, child: string) {
    const key = runKey(agent, child)
    const t = taskEntry(agent, child)
    if (!t || runs.busy(agent, child) || pickingUp.has(key) || !drivingTasks.claim(key)) return
    let stream: (() => void) | undefined
    try {
      const waiting = limiter?.waiting(t.owner) ?? 0
      if (waiting) log(`${agent}: task ${child} waits for a run slot (${waiting} ahead)`)
      const end = limiter ? await limiter.waitStream(t.owner, wakeupAbort.signal) : () => {}
      if (!end) return
      stream = once(end)
      const h = await store(agent, null)
      if (runs.busy(agent, child)) return
      if (!h.threads.some((x) => x.rkey === child)) {
        dropTask(agent, child)
        return
      }
      const interrupted = h.interruptedCalls(child, bootedAt).length
      if (!interrupted && !h.pending(child)) {
        void deliverTask(agent, child)
        return
      }
      let model, auth
      try {
        model = h.model(child)
        auth = await h.models.getAuth(model.provider as any).catch(() => undefined)
        if (!auth) throw new Error(`no credentials for ${model.provider} on the service host`)
        const refusal = budgetRefusal(reads.view(), t.owner, model, ownerFunded(t.owner, model)) ?? pausedRefusal(h.entry)
        if (refusal) throw new Error(refusal)
      } catch (e: any) {
        void deliverTask(agent, child, `it couldn't start: ${e?.message ?? e}`)
        return
      }
      if (interrupted) await withLock(agent, () => h.closeInterrupted(child, bootedAt))
      const runSession = { ...sessionOf(h, {}), from: { did: h.entry.agent.did, via: 'agent' } }
      launchRun(h, { did: t.owner, via: 'token' }, child, { model, auth, approval: t.approval, via: 'agent', runSession, release: stream, resume: interrupted > 0 })
      stream = undefined
    } catch (e: any) {
      log(`${agent}: task ${child} didn't start: ${e?.message ?? e}`)
      void deliverTask(agent, child, `it couldn't start: ${e?.message ?? e}`)
    } finally {
      stream?.()
      drivingTasks.release(key)
    }
  }

  /**
   * Wake the thread that started a task with its result: a message from the agent (via "task",
   * `task` naming the task's thread) and a run to answer it, after waiting in line for a run slot.
   * If that thread already has a run, the run takes the message. Delivered once: the message is the
   * record of it. `failure` says why a task that never ran ended.
   */
  async function deliverTask(agent: string, child: string, failure?: string) {
    const key = runKey(agent, child)
    // A restart cut the run off: the next boot picks it up and delivers it then.
    if (threadState.shuttingDown || deliveringTasks.has(key)) return
    const t = taskEntry(agent, child)
    if (!t) return
    deliveringTasks.claim(key)
    let stream: (() => void) | undefined
    try {
      const h = await store(agent, null)
      if (h.messages.some((m) => m.value.task === child) || !h.threads.some((x) => x.rkey === t.parent)) return dropTask(agent, child)
      const r = runs.list().findLast((x) => x.agent === agent && x.thread === child)
      await h.hydrate(child)
      const reply = lastReply(h, child)
      const title = h.threads.find((x) => x.rkey === child)?.value.title ?? child
      const head = failure
        ? `Task ${child} ("${title}") failed: ${failure}.`
        : r?.stopped
          ? `Task ${child} ("${title}") was stopped before it finished.${reply ? ' This is what it said so far.' : ''}`
          : r?.status === 'error'
            ? `Task ${child} ("${title}") failed: ${r.error ?? 'unknown error'}.${reply ? ' This is what it said so far.' : ''}`
            : `Task ${child} ("${title}") finished.${reply ? ' Its reply:' : ' It ended without a reply.'}`
      const text = [head, reply, `Task thread: ${child}`].filter(Boolean).join('\n\n')
      void groups.taskEnded(agent, child, !!failure || !!r?.stopped || r?.status === 'error')
      const from = { did: h.entry.agent.did, via: 'task' }
      const end = limiter ? await limiter.waitStream(t.owner, wakeupAbort.signal) : () => {}
      if (!end) return
      stream = once(end)
      if (h.messages.some((m) => m.value.task === child)) return dropTask(agent, child)
      try {
        await startRun({ did: t.owner, via: 'token' }, { agent, prompt: text, thread: t.parent, via: t.via, from, task: child, stream }, t.approval)
        stream = undefined
        log(`${agent}: task ${child} delivered to ${t.parent}`)
      } catch (e: any) {
        // Keep the result in the parent transcript, serialized against chat recovery and completion.
        await withLock(agent, async () => {
          if (!h.messages.some((m) => m.value.task === child)) await h.persistUser(t.parent, { role: 'user', content: text, timestamp: Date.now() }, from, undefined, { task: child })
        })
        log(`${agent}: task ${child} delivered to ${t.parent} without a run: ${e?.message ?? e}`)
      }
      dropTask(agent, child)
    } catch (e: any) {
      log(`${agent}: task ${child} not delivered yet: ${e?.message ?? e}`)
    } finally {
      stream?.()
      deliveringTasks.release(key)
    }
  }

  // ---- Joining a Space (src/space-access.ts) ----

  const agentByDid = (did: string) => Object.values(reads.view().agents).find((a) => a.agent.did === did)

  /** A DID's handle for a page or a message: an agent's or owner's here, else its verified handle, else the DID. */
  async function handleOfDid(did: string): Promise<string> {
    const st = reads.view()
    const known = agentByDid(did)?.agent.handle ?? st.owners?.[did]?.handle ?? (st.owner?.did === did ? st.owner.handle : undefined)
    return known ?? (await verifiedHandle(did, st.pds).catch(() => undefined)) ?? did
  }

  /**
   * Who adds members to a Space whose authority is `authority`, when `by` decided: an agent of `by`'s that is the
   * authority (its own session), or `by` itself (their sign-in here, or the installation's password). Undefined when
   * `by` isn't the Space's owner.
   */
  async function spaceAuthorityActor(authority: string, by: string): Promise<Actor | undefined> {
    const agent = agentByDid(authority)
    if (agent && agent.owner === by) return (await store(agent.name, null)).session
    if (authority === by) return ownerActor(by)
    return undefined
  }

  /**
   * An agent asks to join a Space (ai.languid.auth.requestScopes, kind "space"), after its owner said yes. The request
   * goes in its space; when the Space is the owner's (or one of their agents') and their sign-in can add members, the
   * agent joins now. Otherwise the answer is its link: the Space's owner signs in there to approve or deny.
   */
  async function requestSpaceAccess(h: Harness, args: SpaceAccessArgs, origin: { thread?: string }): Promise<SpaceAccessOutcome> {
    const me = h.entry.agent.did
    const { space, access, reason } = args
    const authority = parseSpaceUri(space)!.spaceDid
    const words = spaceWords(space)
    if (authority === me) return { status: 'already', space, access, note: `${words} is your own Space: you can read and write there already.` }
    const host = spaceHostOf(space)
    if (host === 'group' && !groupsEnabled().on) throw new Error(`${(groupsEnabled() as { reason: string }).reason} Ask the group's admins to invite you instead.`)
    const rkey = requestKey()
    const value: AccessRequest = { space, access, reason, requester: me, ...(origin.thread ? { thread: origin.thread } : {}), createdAt: new Date().toISOString() }
    const { uri } = await withLock(h.entry.name, () => h.repo.put(NSID.spaceAccessRequest, rkey, { ...value }))
    log(`${h.entry.name}: asks to ${accessWords(access)} in ${space}`)
    if (host === 'colibri') return joinColibri(h, rkey, uri, value, args.invite)
    if (host === 'group') return joinGroup(h, rkey, uri, value)
    const owner = h.entry.owner
    const actor = await spaceAuthorityActor(authority, owner).catch(() => undefined)
    if (actor) {
      try {
        const added = await addMember(actor, space, me, access)
        await saveSpaceDecision(h, rkey, uri, { decision: 'approved', by: owner, access })
        log(`${h.entry.name}: ${added === 'added' ? 'joined' : 'was already in'} ${space} (${access}), with its owner's yes`)
        return { status: added, space, access, note: added === 'added' ? `Your owner approved: you're a member of ${words} and can ${accessWords(access)} there now.` : `You're a member of ${words} already, with at least that access.` }
      } catch (e) {
        if (!lacksManage(e)) throw e
        log(`${h.entry.name}: its owner's sign-in can't add members to ${space}; the request waits at its link: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const link = `${serviceOrigin()}${requestPath(me, rkey)}`
    const who = authority === owner ? 'your owner' : `the Space's owner (${await handleOfDid(authority)})`
    return {
      status: 'pending',
      space,
      access,
      link,
      note: `Waiting for ${who}. Give them this link: they sign in there to approve or deny. The answer comes to this thread as a message.`,
    }
  }

  /** Colibri's AppView, as an account. */
  const colibriAs = (who: ColibriAgent): AppViewCall => (nsid, o) => (opts.colibriCall ?? appViewCall)(who, nsid, o)

  /**
   * A Colibri Space: the agent asks Colibri to join its community (with an invite code if it has one). Colibri admits it,
   * or files an application for the community's moderators, who approve it in Colibri or at the request's link.
   */
  async function joinColibri(h: Harness, rkey: string, uri: string, req: AccessRequest, invite?: string): Promise<SpaceAccessOutcome> {
    const { space, access } = req
    const community = parseSpaceUri(space)!.spaceDid
    const call = colibriAs({ did: h.entry.agent.did, session: h.session, pds: reads.view().pds })
    let status: string | undefined
    try {
      status = ((await call(COLIBRI.join, { method: 'POST', body: { community, ...(invite ? { invitation: invite } : {}) } })) as { status?: string } | undefined)?.status
    } catch (e) {
      // An agent on its owner's account whose sign-in doesn't reach Colibri yet: the join waits for the owner's sign-in.
      if (h.entry.self && e instanceof XrpcError && (e.error === 'ScopeMissingError' || /missing required scope/i.test(e.detail ?? ''))) {
        keepScopes(h.entry.agent.did, expandScopes([COLIBRI_APPVIEW_SCOPE]))
        resumeAfterSignIn(h.entry.agent.did, { agent: h.entry.name, scopes: expandScopes([COLIBRI_APPVIEW_SCOPE]), space: rkey, what: 'Colibri' })
        if (invite) colibriInvites.set(rkey, invite)
        log(`${h.entry.name}: its sign-in doesn't reach Colibri; the join to ${community} waits for its owner's sign-in`)
        return { status: 'pending', space, access, link: scopeSignInUrl(h.entry.name), note: `Your account's sign-in doesn't let Languid use Colibri yet. Your owner signs in again to allow it, and then Languid joins for you and tells this thread. If they didn't get to the sign-in, give them this link.` }
      }
      if (!(e instanceof XrpcError && e.error === 'AlreadyMember')) throw e
      status = 'already'
    }
    if (status === 'joined' || status === 'already') {
      await saveSpaceDecision(h, rkey, uri, { decision: 'approved', by: community })
      h.setColibriMember(true)
      log(`${h.entry.name}: ${status === 'joined' ? 'joined' : 'was already in'} Colibri community ${community}`)
      return { status: status === 'joined' ? 'added' : 'already', space, access, note: status === 'joined' ? `You joined the Colibri Space ${community}. Read and post there with your colibri tools.` : `You're in the Colibri Space ${community} already.` }
    }
    h.setColibriMember(true)
    log(`${h.entry.name}: applied to Colibri community ${community}`)
    return {
      status: 'pending',
      space,
      access,
      link: `${serviceOrigin()}${requestPath(h.entry.agent.did, rkey)}`,
      note: `Colibri filed your application to join ${community}. A moderator approves it in Colibri, or at this link: send it to them. An answer at the link comes to this thread as a message; one in Colibri shows up in colibri action "spaces".`,
    }
  }

  /** Invite codes of Colibri joins waiting on a sign-in, by request key: kept in memory only (a restart joins without, as an application). */
  const colibriInvites = new Map<string, string>()

  /** A Colibri join that waited on the owner's sign-in, tried again: what came of it goes to the thread that asked. */
  async function retryColibriJoin(h: Harness, rkey: string) {
    const req = await h.repo.get<AccessRequest>(NSID.spaceAccessRequest, rkey)
    if (!req || (await h.repo.get(NSID.spaceAccessDecision, rkey))) return
    const invite = colibriInvites.get(rkey)
    colibriInvites.delete(rkey)
    const out = await joinColibri(h, rkey, req.uri, req.value, invite).catch((e: unknown) => ({ note: `Joining Colibri failed: ${e instanceof Error ? e.message : String(e)}`, link: undefined }))
    void tellRequester(h, req.value, `Your owner signed in again, so Languid tried the Colibri join again. ${out.note}${out.link ? ` Link for a moderator: ${out.link}` : ''}`)
  }

  /** An Atmosphere group's Space: the agent asks the group to join (requestJoin, with the reason); its admins decide in the group's app. */
  async function joinGroup(h: Harness, rkey: string, uri: string, req: AccessRequest): Promise<SpaceAccessOutcome> {
    const { space, access, reason } = req
    const group = parseSpaceUri(space)!.spaceDid
    const out = await groups.join(h.entry.name, group, reason)
    if (out.status === 'admitted') {
      await saveSpaceDecision(h, rkey, uri, { decision: 'approved', by: group })
      return { status: 'added', space, access, note: `You joined the group ${out.view.handle}. Use your group tools there.` }
    }
    return { status: 'pending', space, access, note: `Your request is in ${out.view.handle}'s join queue, with your reason. The group's admins approve it in the group's own app; your group tools show when you're in.` }
  }

  /** An account's session for calls to another service (Colibri): the installation owner's password, anyone else's sign-in. */
  async function signedInSession(did: string): Promise<AgentSession> {
    const st = reads.view()
    if (st.owner && did === st.owner.did) return Session.login(st.pds, st.owner.did, st.owner.password)
    if (!protocol?.agent) throw new LoginError(400, "this service can't act for that account")
    return protocol.agent(did)
  }

  /** A Colibri moderator signed in from the request page: approve the agent's application (Colibri checks they may), or hide it. */
  async function answerColibri(who: { did: string; handle: string }, h: Harness, req: SpaceRecord<AccessRequest>, view: Awaited<ReturnType<typeof spaceRequestView>>, grant: SpaceGrant): Promise<Page> {
    const community = parseSpaceUri(req.value.space)!.spaceDid
    const call = colibriAs({ did: who.did, session: await signedInSession(who.did), pds: reads.view().pds })
    const approve = grant.decision === 'approve'
    try {
      await call(approve ? 'social.colibri.beta.community.approveApplication' : 'social.colibri.beta.community.dismissApplication', { method: 'POST', body: { community, subject: h.entry.agent.did } })
    } catch (e) {
      const code = e instanceof XrpcError ? e.error : undefined
      if (!(approve && code === 'AlreadyMember')) {
        log(`${h.entry.name}: ${who.handle} answered its Colibri application to ${community}, but Colibri said: ${e instanceof Error ? e.message : String(e)}`)
        const error =
          code === 'Forbidden' || (e instanceof XrpcError && e.status === 403)
            ? `Only a moderator who approves new members can answer. You signed in as ${who.handle}.`
            : code === 'ApplicationNotFound'
              ? `Colibri has no application from ${view.agent} waiting. A moderator may have answered it in Colibri already.`
              : `Colibri didn't take the answer: ${e instanceof Error ? e.message : String(e)}`
        return spaceRequestPage({ ...view, status: code === 'Forbidden' ? 403 : 502, error })
      }
    }
    await saveSpaceDecision(h, grant.rkey, req.uri, { decision: approve ? 'approved' : 'denied', by: who.did })
    log(`${h.entry.name}: ${who.handle} ${approve ? 'approved' : 'turned down'} its application to Colibri community ${community}`)
    void tellRequester(h, req.value, approve ? `${who.handle} approved your application: you're a member of the Colibri Space ${community}. Read and post there with your colibri tools.` : `${who.handle} turned down your application to the Colibri Space ${community}.`)
    return spaceRequestPage({ ...view, decided: { approved: approve } })
  }

  async function saveSpaceDecision(h: Harness, rkey: string, request: string, d: Omit<AccessDecision, 'request' | 'createdAt'>) {
    const value: AccessDecision = { request, ...d, createdAt: new Date().toISOString() }
    await withLock(h.entry.name, () => h.repo.put(NSID.spaceAccessDecision, rkey, { ...value }))
  }

  /** A request and its answer, from the asking agent's space; undefined when there's no such agent or request. */
  async function spaceRequestOf(agentDid: string, rkey: string) {
    const entry = agentByDid(agentDid)
    if (!entry) return undefined
    const h = await store(entry.name, null)
    const req = await h.repo.get<AccessRequest>(NSID.spaceAccessRequest, rkey)
    if (!req || !parseSpaceUri(req.value.space)) return undefined
    const decision = await h.repo.get<AccessDecision>(NSID.spaceAccessDecision, rkey)
    return { h, req, decision }
  }

  /** What the request page shows. */
  async function spaceRequestView(h: Harness, req: SpaceRecord<AccessRequest>, rkey: string) {
    const p = parseSpaceUri(req.value.space)!
    return {
      agent: h.entry.agent.handle,
      host: spaceHostOf(req.value.space),
      space: { key: p.skey, type: p.spaceType, owner: await handleOfDid(p.spaceDid) },
      access: req.value.access === 'write' ? ('write' as const) : ('read' as const),
      reason: req.value.reason,
      action: requestPath(h.entry.agent.did, rkey),
      origin: serviceOrigin(),
    }
  }

  /** The answer, in the thread that asked: a message from the service, and a run to take it in. */
  async function tellRequester(h: Harness, req: { thread?: string }, text: string) {
    const thread = req.thread && h.threads.some((t) => t.rkey === req.thread) ? req.thread : undefined
    const from = { did: h.entry.agent.did, via: 'space-access' }
    try {
      // The agent's own Permissions mode, as a Routine's run has: asks reach the owner (Inbox, notifications).
      await startRun({ did: h.entry.owner, via: 'token' }, { agent: h.entry.name, prompt: text, ...(thread ? { thread } : {}), via: 'agent', from }, permissionsOf(h))
    } catch (e) {
      if (thread) await withLock(h.entry.name, () => h.persistUser(thread, { role: 'user', content: text, timestamp: Date.now() }, from)).catch(() => undefined)
      log(`${h.entry.name}: Space answer delivered${thread ? ` to ${thread}` : ''} without a run: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** The Space's owner signed in from the request page (Logins intent "space-grant"): add the agent, or not, and say so. */
  async function answerSpaceRequest(who: { did: string; handle: string }, grant: SpaceGrant): Promise<Page> {
    const found = await spaceRequestOf(grant.agent, grant.rkey)
    if (!found) throw new LoginError(404, 'This request no longer exists.')
    const { h, req, decision } = found
    const view = await spaceRequestView(h, req, grant.rkey)
    if (decision) return spaceRequestPage({ ...view, decided: { approved: decision.value.decision === 'approved' } })
    if (view.host === 'colibri') return answerColibri(who, h, req, view, grant)
    if (view.host === 'group') return spaceRequestPage({ ...view, status: 400, error: "The group's admins answer this in the group's own app." })
    // The member to add is the agent the request page names, never a DID written into the record.
    const { space, access } = req.value
    const requester = h.entry.agent.did
    const authority = parseSpaceUri(space)!.spaceDid
    const actor = await spaceAuthorityActor(authority, who.did).catch(() => undefined)
    if (!actor) {
      return spaceRequestPage({ ...view, status: 403, error: `Only the Space's owner, ${view.space.owner}, can answer. You signed in as ${who.handle}.` })
    }
    const words = spaceWords(space)
    if (grant.decision === 'deny') {
      await saveSpaceDecision(h, grant.rkey, req.uri, { decision: 'denied', by: who.did })
      log(`${h.entry.name}: ${who.handle} denied its request to join ${space}`)
      void tellRequester(h, req.value, `${who.handle} denied your request to join the Space ${words}. You aren't a member.`)
      return spaceRequestPage({ ...view, decided: { approved: false } })
    }
    try {
      await addMember(actor, space, requester, access === 'write' ? 'write' : 'read')
    } catch (e) {
      log(`${h.entry.name}: ${who.handle} approved joining ${space}, but adding it failed: ${e instanceof Error ? e.message : String(e)}`)
      return spaceRequestPage({
        ...view,
        status: 502,
        error: lacksManage(e) ? `${who.handle}'s host didn't let Languid add members to this Space. Nothing changed.` : `Couldn't add ${view.agent}: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
    const granted = access === 'write' ? 'write' : 'read'
    await saveSpaceDecision(h, grant.rkey, req.uri, { decision: 'approved', by: who.did, access: granted })
    log(`${h.entry.name}: joined ${space} (${granted}), approved by ${who.handle}`)
    void tellRequester(h, req.value, `${who.handle} approved your request: you're a member of the Space ${words} and can ${accessWords(granted)} there now. Space: ${space}`)
    return spaceRequestPage({ ...view, decided: { approved: true } })
  }

  /** /space-requests/<agent DID>/<rkey>: the request, and its Approve and Deny, which sign in first. */
  async function spaceRequestRoute(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const at = parseRequestPath(url.pathname)
    const found = at && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'POST') ? await spaceRequestOf(at.agentDid, at.rkey).catch(() => undefined) : undefined
    if (!at || !found) return writePage(req, res, notFoundPage(url.pathname))
    const { h, req: request, decision } = found
    const view = await spaceRequestView(h, request, at.rkey)
    if (decision) return writePage(req, res, spaceRequestPage({ ...view, decided: { approved: decision.value.decision === 'approved' } }))
    if (req.method !== 'POST' || view.host === 'group') return writePage(req, res, spaceRequestPage(view))
    const retry = limit('register', ip)
    if (retry) return tooMany(res, retry)
    const form = new URLSearchParams(await readText(req, MAX_BODY.register))
    const typed = form.get('handle') ?? ''
    if (!logins) return writePage(req, res, spaceRequestPage({ ...view, status: 503, error: 'Sign-in is off on this service.' }))
    try {
      const handle = await expandHandle(typed)
      return writePage(req, res, await logins.startWeb(handle, req.headers.origin, undefined, 'space-grant', undefined, undefined, { agent: at.agentDid, rkey: at.rkey, decision: form.get('decision') === 'approve' ? 'approve' : 'deny', ...(view.host === 'colibri' ? { scope: COLIBRI_MOD_SCOPE } : {}) }))
    } catch (e) {
      if (e instanceof LoginError) return writePage(req, res, spaceRequestPage({ ...view, status: e.status, error: e.message, handle: typed }))
      throw e
    }
  }

  /** After a boot: start or deliver every task the last process didn't finish (state.tasks). */
  async function resumeTasks() {
    const tasks = reads.view().tasks ?? []
    if (tasks.length) log(`${tasks.length} task(s) to finish after the restart`)
    for (const t of tasks) {
      if (runs.busy(t.agent, t.thread)) continue
      void driveTask(t.agent, t.thread).catch((e: any) => log(`task ${t.agent}/${t.thread} not resumed: ${e?.message ?? e}`))
    }
  }

  /** <running> (src/store.ts): the agent's tasks not yet delivered, and its threads with a run. */
  function runningWork(agent: string): RunningWork[] {
    const out: RunningWork[] = []
    const seen = new Set<string>()
    const stateOf = (id: string | undefined): RunningWork['state'] | undefined => {
      if (!id) return undefined
      return runs.approvalsWaiting(id) > 0 ? 'waiting for approval' : 'running'
    }
    for (const t of reads.view().tasks ?? []) {
      if (t.agent !== agent) continue
      const id = runs.activeId(agent, t.thread)
      seen.add(t.thread)
      // Not running and not in line: it ended, and its result is on its way.
      const state = stateOf(id) ?? (drivingTasks.has(runKey(agent, t.thread)) ? 'waiting for a run slot' : undefined)
      if (state) out.push({ thread: t.thread, task: true, state, since: t.startedAt })
    }
    for (const { thread, id } of runs.active(agent)) {
      const r = runs.get(id)
      if (seen.has(thread) || !r || id.startsWith('wakeup:')) continue
      out.push({ thread, task: false, state: stateOf(id)!, since: r.startedAt })
    }
    return out
  }

  const agentLink = (): AgentLink => ({ task: startTask, running: runningWork, message: messageFromAgent })

  const agentSchema = { type: 'string', description: 'The agent: its name, handle or DID, from list_agents.' }
  const waitSchema = { type: 'integer', minimum: 0, maximum: MCP_MAX_WAIT_MS, description: `How long to wait for the reply, in milliseconds (default 20000, at most ${MCP_MAX_WAIT_MS}). Running out never cancels the send.` }
  const pageSchema = {
    limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Items per page (default 25).' },
    cursor: { type: 'string', description: 'next_cursor from the previous page; leave out for the first.' },
  }
  const readOnly = { readOnlyHint: true, openWorldHint: false }

  const mcpTools: McpTool<McpCtx>[] = [
    {
      name: 'whoami',
      title: 'Who am I',
      description: 'Your account on Languid: your DID and handle.',
      inputSchema: { type: 'object', properties: {} },
      annotations: readOnly,
      run: async (_args, { caller }) => ({ did: caller.did, handle: caller.handle ?? reads.ownerEntry(caller.did)?.handle }),
    },
    {
      name: 'list_agents',
      title: 'List agents',
      description: 'The Languid agents you can message: your own.',
      inputSchema: { type: 'object', properties: {} },
      annotations: readOnly,
      run: async (_args, { caller }) => {
        const state = reads.view()
        return {
          agents: agentsOf(state, caller.did).map((n) => {
            const e = state.agents[n]
            return { agent: n, name: displayNameOf(e), handle: e.agent.handle, did: e.agent.did }
          }),
        }
      },
    },
    {
      name: 'find_agent',
      title: 'Find an agent',
      description: 'Look up a Languid agent by handle or DID, and whether you can message it.',
      inputSchema: { type: 'object', properties: { agent: { type: 'string', description: 'A handle (scout.languid.ai) or DID.' } }, required: ['agent'] },
      annotations: readOnly,
      run: async (args, { caller }) => {
        const ref = str(args, 'agent', { required: true, max: 300 })!.trim().replace(/^@/, '')
        const e = Object.values(reads.view().agents).find((a) => a.agent.did === ref || a.agent.handle.toLowerCase() === ref.toLowerCase() || a.name === ref.toLowerCase())
        if (!e) return { found: false, reason: `${ref} isn't an agent on this Languid service` }
        const mine = e.owner === caller.did
        return {
          found: true,
          agent: mine ? e.name : undefined,
          name: displayNameOf(e),
          handle: e.agent.handle,
          did: e.agent.did,
          can_message: mine,
          ...(mine ? {} : { reason: "for now you can message only your own agents" }),
        }
      },
    },
    {
      name: 'start_thread',
      title: 'Start a thread',
      description: 'Start a new thread (conversation) with one of your agents. Each call makes a thread: don\'t retry one whose outcome you don\'t know. send_message can also start one.',
      inputSchema: { type: 'object', properties: { agent: agentSchema, title: { type: 'string', maxLength: 200, description: 'Optional title.' } }, required: ['agent'] },
      run: async (args, { caller }) => {
        const entry = mcpAgent(args.agent, caller)
        const title = str(args, 'title', { max: 200 })?.replace(/\s+/g, ' ').trim()
        const h = await store(entry.name, caller.did)
        const th = await withLock(entry.name, () => h.newThread(title || `mcp ${new Date().toISOString().slice(0, 16)}`))
        if (title) await withLock(entry.name, () => h.renameThread(th.rkey, title))
        return { agent: entry.name, thread: th.rkey }
      },
    },
    {
      name: 'list_threads',
      title: 'List threads',
      description: "One agent's threads, most recently active first.",
      inputSchema: { type: 'object', properties: { agent: agentSchema, ...pageSchema }, required: ['agent'] },
      annotations: readOnly,
      run: async (args, { caller }) => {
        const entry = mcpAgent(args.agent, caller)
        const limitN = int(args, 'limit', 1, 100, 25)
        const from = Number(str(args, 'cursor') ?? 0)
        if (!Number.isInteger(from) || from < 0) throw new McpToolError('cursor is not one this tool gave')
        const all = (await store(entry.name, caller.did)).threadList({ runs: true })
        return {
          threads: all.slice(from, from + limitN).map((t) => ({ thread: t.rkey, title: t.name, messages: t.messages, updated_at: t.updatedAt })),
          ...(from + limitN < all.length ? { next_cursor: String(from + limitN) } : {}),
        }
      },
    },
    {
      name: 'send_message',
      title: 'Send a message',
      description:
        'Send a message to one of your agents and wait up to wait_ms for its reply. Leave out thread to start a new one. ' +
        'If the reply isn\'t finished (status "working" or "waiting"), call get_reply with the returned message_id; never send the same text again to retry. ' +
        'Reuse client_message_id only for an identical send. Commands on the owner\'s computers that would ask first don\'t run from MCP; the owner can allow them in Languid.',
      inputSchema: {
        type: 'object',
        properties: {
          agent: agentSchema,
          text: { type: 'string', minLength: 1, maxLength: 16000, description: 'The message.' },
          thread: { type: 'string', description: 'The thread, from start_thread, list_threads or an earlier send. Leave out to start a new one.' },
          client_message_id: { type: 'string', minLength: 1, maxLength: 128, description: 'Your own key for this send: sending again with the same key and text returns the first one instead of a second message.' },
          wait_ms: waitSchema,
        },
        required: ['agent', 'text'],
      },
      run: async (args, { caller, signal }) => {
        const sent = await mcpSend(args, caller)
        const reply = await mcpWaitReply(sent.agent, sent.rkey, caller, int(args, 'wait_ms', 0, MCP_MAX_WAIT_MS, 20_000), signal)
        return { ...reply, accepted: sent.accepted }
      },
      // Tasks extension: the same send, answered at once with a task over the message and its run.
      startTask: async (args, { caller }) => {
        const sent = await mcpSend(args, caller)
        return mcpTaskId(recoverySecret, caller.did, mcpMessageId(sent.agent, sent.rkey))
      },
    },
    {
      name: 'get_reply',
      title: 'Get a reply',
      description: 'The status and reply for a message you sent, waiting up to wait_ms for it to finish. Waiting never sends anything again.',
      inputSchema: {
        type: 'object',
        properties: { message_id: { type: 'string', maxLength: 200, description: 'message_id from send_message or read_thread.' }, wait_ms: waitSchema },
        required: ['message_id'],
      },
      annotations: readOnly,
      run: async (args, { caller, signal }) => {
        const id = str(args, 'message_id', { required: true, max: 200 })!
        const at = id.lastIndexOf('/')
        if (at <= 0) throw new McpToolError('message_id must be one send_message or read_thread gave, like "scout/3m2abc…"')
        const entry = mcpAgent(id.slice(0, at), caller)
        return mcpWaitReply(entry.name, id.slice(at + 1), caller, int(args, 'wait_ms', 0, MCP_MAX_WAIT_MS, 20_000), signal)
      },
    },
    {
      name: 'read_thread',
      title: 'Read a thread',
      description: "A thread's messages, oldest first. The first page is the latest messages; next_cursor goes further back.",
      inputSchema: { type: 'object', properties: { agent: agentSchema, thread: { type: 'string', description: 'The thread.' }, ...pageSchema }, required: ['agent', 'thread'] },
      annotations: readOnly,
      run: async (args, { caller }) => {
        const entry = mcpAgent(args.agent, caller)
        const h = await store(entry.name, caller.did)
        const thread = str(args, 'thread', { required: true, max: 64 })!
        if (!h.threads.some((t) => t.rkey === thread)) throw new McpToolError(`no thread ${thread}; list_threads shows them`)
        await h.hydrate(thread)
        const limitN = int(args, 'limit', 1, 100, 25)
        const ordered = h.messages
          .filter((m) => m.value.thread === thread)
          .map((m) => ({ m, key: transcriptKey(m) }))
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
          .map((x) => x.m)
        const end = str(args, 'cursor') === undefined ? ordered.length : Number(str(args, 'cursor'))
        if (!Number.isInteger(end) || end < 0 || end > ordered.length) throw new McpToolError('cursor is not one this tool gave')
        const start = Math.max(0, end - limitN)
        const tools = (rkey: string) => h.calls.filter((c) => c.value.thread === thread && c.value.message === rkey).map((c) => c.value.tool)
        return {
          agent: entry.name,
          thread,
          messages: ordered.slice(start, end).map((m) => {
            const used = m.value.role === 'assistant' ? tools(m.rkey) : []
            return {
              message_id: mcpMessageId(entry.name, m.rkey),
              role: m.value.role,
              ...(m.value.role === 'user' ? { from: m.value.author, via: m.value.via } : {}),
              text: textOf(m),
              ...(used.length ? { tool_calls: used } : {}),
              ...(m.value.stopReason === 'error' || m.value.stopReason === 'aborted' ? { stop_reason: m.value.stopReason } : {}),
              created_at: m.value.createdAt,
            }
          }),
          ...(start > 0 ? { next_cursor: String(start) } : {}),
        }
      },
    },
    ...mcpFileTools(),
  ]

  /**
   * The memory-file tools (the files scope): the agent's own memory tool, search and query, and revisions, run as
   * the owner. Changes keep a revision with via "api", like the owner's other API calls.
   */
  function mcpFileTools(): McpTool<McpCtx>[] {
    const fileAgent = { type: 'string', description: 'The agent whose files: its name, handle or DID from list_agents. Leave it out when you have one agent.' } as const
    const ownStore = async (args: Record<string, unknown>, caller: Caller) => {
      let ref = args.agent
      if (ref === undefined || ref === '') {
        const mine = agentsOf(reads.view(), caller.did)
        if (mine.length !== 1) throw new McpToolError(mine.length ? `you have ${mine.length} agents: name one in agent (${mine.slice(0, 10).join(', ')})` : 'you have no agents yet')
        ref = mine[0]
      }
      const entry = mcpAgent(ref, caller)
      return store(entry.name, caller.did)
    }
    const how = (caller: Caller) => ({ by: caller.did, via: 'api' as const })
    const wrap = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
      try {
        return await fn()
      } catch (e) {
        if (e instanceof McpToolError) throw e
        throw new McpToolError(e instanceof Error ? e.message : String(e))
      }
    }
    return [
      {
        name: 'memory',
        scope: 'files',
        title: 'Memory files',
        description: `An agent's memory files, under ${FILE_ROOT}/. view: a file with line numbers, or a folder. create: write a whole file (replaces one that exists). str_replace: replace text that occurs once. insert: add text after a line (0 is the top). delete: a file or folder. rename: move one. Each file starts with frontmatter between --- lines (description, pinned, subject, your own keys). Every change keeps the text before it.`,
        inputSchema: {
          type: 'object',
          properties: {
            agent: fileAgent,
            command: { type: 'string', enum: ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'] },
            path: { type: 'string', description: `A file or folder, e.g. ${FILE_ROOT}/notes.md` },
            view_range: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: 'view: [first line, last line]; -1 is the end' },
            file_text: { type: 'string', description: 'create: the whole file' },
            old_str: { type: 'string', description: 'str_replace: text that occurs exactly once' },
            new_str: { type: 'string', description: 'str_replace: what replaces it' },
            insert_line: { type: 'integer', minimum: 0, description: 'insert: the line to insert after' },
            insert_text: { type: 'string', description: 'insert: the text' },
            old_path: { type: 'string', description: 'rename: from' },
            new_path: { type: 'string', description: 'rename: to' },
          },
          required: ['command'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          const { agent: _a, ...rest } = args
          return wrap(async () => ({ agent: h.entry.name, result: args.command === 'view' ? await h.memoryTool(rest) : await withLock(h.entry.name, () => h.exclusive(() => h.memoryTool(rest, how(caller)))) }))
        },
      },
      {
        name: 'memory_search',
        scope: 'files',
        title: 'Search memory',
        description: "Search an agent's memory files and archived passages by words, best first, with the lines around them.",
        inputSchema: { type: 'object', properties: { agent: fileAgent, query: { type: 'string', description: 'Words to look for' }, path: { type: 'string', description: 'Optional: only this folder' }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, required: ['query'] },
        annotations: readOnly,
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          return wrap(() => {
            const r = h.searchMemory(args.query as string, { path: args.path, limit: typeof args.limit === 'number' ? args.limit : undefined })
            return { agent: h.entry.name, hits: r.hits.map((x) => ({ ...x, path: shown(x.path) })), ...(r.indexing ? { indexing: true } : {}) }
          })
        },
      },
      {
        name: 'memory_query',
        scope: 'files',
        title: 'Query memory',
        description: 'Files in a folder whose frontmatter matches, with their frontmatter, like rows of a table. where: { key: value } or { key: { gt, gte, lt, lte, ne, contains } }; sort: a key, "-key" or "path".',
        inputSchema: { type: 'object', properties: { agent: fileAgent, path: { type: 'string', description: 'The folder' }, where: { type: 'object' }, sort: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 }, cursor: { type: 'string' } }, required: ['path'] },
        annotations: readOnly,
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          return wrap(() => {
            const key = typeof args.sort === 'string' ? args.sort : undefined
            const r = h.queryMemory(args.path, { ...(args.where !== undefined ? { where: args.where as FileWhere } : {}), ...(key ? { sort: key.replace(/^-/, ''), desc: key.startsWith('-') } : {}), ...(typeof args.limit === 'number' ? { limit: args.limit } : {}), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) })
            return { agent: h.entry.name, files: r.rows.map((f) => ({ ...f, path: shown(f.path) })), ...(r.cursor ? { next_cursor: r.cursor } : {}) }
          })
        },
      },
      {
        name: 'list_revisions',
        scope: 'files',
        title: 'File history',
        description: "A memory file's earlier versions, newest first (a deleted file's too, by its path): key, who changed it, how, when.",
        inputSchema: { type: 'object', properties: { agent: fileAgent, path: { type: 'string' } }, required: ['path'] },
        annotations: readOnly,
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          return wrap(async () => ({ agent: h.entry.name, revisions: (await h.listRevisions(args.path as string)).map((r) => ({ ...r, path: shown(r.path) })) }))
        },
      },
      {
        name: 'restore_revision',
        scope: 'files',
        title: 'Undo a change',
        description: 'Put a memory file back as one revision kept it (rkey from list_revisions). The text it replaces is kept as a revision too.',
        inputSchema: { type: 'object', properties: { agent: fileAgent, rkey: { type: 'string' } }, required: ['rkey'] },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          if (typeof args.rkey !== 'string' || !args.rkey) throw new McpToolError('rkey is required')
          return wrap(async () => {
            const r = await withLock(h.entry.name, () => h.exclusive(() => h.restoreRevision(args.rkey as string, how(caller))))
            return { agent: h.entry.name, path: shown(r.value.path) }
          })
        },
      },
    ]
  }

  /** CORS for the MCP endpoint and the OAuth metadata: tokens are bearer tokens, never cookies, so any origin may call. */
  const MCP_CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id',
    'access-control-expose-headers': 'www-authenticate, mcp-session-id',
    'access-control-max-age': '86400',
  }
  const MCP_PATHS = new Set([
    '/mcp',
    '/mcp/files',
    '/.well-known/oauth-protected-resource/mcp/files',
    MCP_JS_PATH,
    '/mcp/register',
    '/mcp/token',
    '/mcp/revoke',
    '/mcp/authorize',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
  ])

  /** Mint an MCP access token and its refresh token, for one app. */
  function mintMcpTokens(did: string, handle: string, client: string, scope: string = MCP_SCOPE) {
    const access = `lgs_${crypto.randomBytes(32).toString('base64url')}`
    const refresh = `lgs_${crypto.randomBytes(32).toString('base64url')}`
    const st = readState()
    const now = Date.now()
    const live = Object.fromEntries(Object.entries(st.sessions ?? {}).filter(([, v]) => Date.parse(v.expiresAt) > now))
    const created = new Date(now).toISOString()
    st.sessions = {
      ...live,
      [hashToken(access)]: { did, handle, createdAt: created, expiresAt: new Date(now + ACCESS_TTL_MS).toISOString(), kind: 'mcp', client, scope },
      [hashToken(refresh)]: { did, handle, createdAt: created, expiresAt: new Date(now + REFRESH_TTL_MS).toISOString(), kind: 'mcp-refresh', client, scope },
    }
    saveState(st)
    return { access_token: access, token_type: 'Bearer', expires_in: Math.floor(ACCESS_TTL_MS / 1000), refresh_token: refresh, scope }
  }

  /** `/mcp` and the OAuth pieces MCP apps sign in with. */
  async function mcpRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const json = (status: number, body: unknown, extra: Record<string, string> = {}) => {
      if (res.headersSent || res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...MCP_CORS, ...extra })
      res.end(JSON.stringify(body))
    }
    const origin = 'origin' in signIn ? signIn.origin : undefined
    const p = url.pathname
    if (req.method === 'OPTIONS' && p !== '/mcp/authorize') {
      res.writeHead(204, MCP_CORS)
      return res.end()
    }
    const oauthError = (e: OAuthError) => json(e.status, { error: e.code, error_description: e.message })

    if (p === MCP_JS_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' })
      return res.end(req.method === 'HEAD' ? undefined : MCP_JS)
    }

    if (p.startsWith('/.well-known/')) {
      if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' })
      if (!origin) return json(404, { error: 'not_found', error_description: 'sign-in is off on this service; use a bearer token' })
      return json(200, p === '/.well-known/oauth-authorization-server' ? authorizationServerMetadata(origin) : protectedResourceMetadata(origin, p.endsWith('/mcp/files')))
    }

    if (p === '/mcp' || p === '/mcp/files') {
      // /mcp/files is the same server; its sign-in asks for the files scope by default (mcp.ts defaultScope).
      const resourceMetadata = origin ? `${origin}/.well-known/oauth-protected-resource${p}` : undefined
      const challenge = { 'www-authenticate': `Bearer${resourceMetadata ? ` resource_metadata="${resourceMetadata}"` : ''}` }
      if (req.method !== 'POST') {
        // Stateless: no server-sent stream to open (GET) and no session to end (DELETE).
        return json(405, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'this server answers POST only' } }, { allow: 'POST, OPTIONS' })
      }
      const caller = authenticate(req.headers.authorization, req, 'mcp')
      if (!caller || caller === 'token-elsewhere') {
        if (req.headers.authorization) limit('authFailures', ip)
        return json(401, { error: 'invalid_token', error_description: caller === 'token-elsewhere' ? 'the installation token works only from the service host' : 'sign in, or send a bearer token from languid login' }, challenge)
      }
      const retry = limit('owner', caller.did)
      if (retry) return tooMany(res, retry)
      let body
      try {
        body = await readJson(req, 1024 * 1024)
      } catch (e: any) {
        return json(e?.status ?? 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: e?.message ?? 'parse error' } })
      }
      const abort = new AbortController()
      res.on('close', () => abort.abort())
      const mismatch = headerMismatch(body, (n) => {
        const v = req.headers[n]
        return Array.isArray(v) ? v[0] : v
      })
      if (mismatch) return json(400, { jsonrpc: '2.0', id: (body as { id?: unknown })?.id ?? null, error: { code: -32020, message: mismatch } })
      // A token sees the tools its scopes cover; a CLI token or API key, all of them.
      const scopes = caller.scope === undefined ? undefined : scopesOf(caller.scope)
      const tools = scopes ? mcpTools.filter((t) => scopes.has(t.scope ?? MCP_SCOPE)) : mcpTools
      const instructions = scopes && !scopes.has(MCP_SCOPE) ? FILES_INSTRUCTIONS : scopes && !scopes.has(FILES_SCOPE) ? INSTRUCTIONS : `${INSTRUCTIONS} ${FILES_INSTRUCTIONS}`
      const answer = await answerRpc(body, tools, { caller, signal: abort.signal }, log, { instructions, tasks: mcpTasks })
      if (answer === undefined) {
        res.writeHead(202, MCP_CORS)
        return res.end()
      }
      return json(httpStatusFor(answer), answer)
    }

    // The rest is the authorization server, which needs sign-in.
    if (!origin) return json(404, { error: 'not_found', error_description: 'sign-in is off on this service; use a bearer token' })
    const retry = limit(p === '/mcp/register' ? 'register' : 'oauth', ip)
    if (retry) return tooMany(res, retry)
    try {
      if (p === '/mcp/register') {
        if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const { id, client } = registerClient(await readJson(req, MAX_BODY.register))
        const st = readState()
        const clients = Object.entries(st.mcpClients ?? {})
        // Registration is open, so the list is capped: the oldest registrations go first.
        st.mcpClients = Object.fromEntries([...clients.slice(Math.max(0, clients.length - MAX_MCP_CLIENTS + 1)), [id, client]])
        saveState(st)
        log(`mcp client registered: ${client.name} (${id})`)
        return json(201, {
          client_id: id,
          client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        })
      }
      if (p === '/mcp/token') {
        if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const raw = await readText(req, MAX_BODY.register)
        const form: Record<string, string> = (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw))
        if (form.grant_type === 'authorization_code') {
          const got = mcpCodes.redeem(form.code, form.client_id, form.redirect_uri, form.code_verifier)
          const mcpClients = reads.view().mcpClients
          if (!mcpClients || !Object.hasOwn(mcpClients, got.clientId)) throw new OAuthError(400, 'invalid_client', 'unknown client')
          log(`mcp sign-in: ${got.handle} (${got.did}) for ${mcpClients[got.clientId].name}`)
          return json(200, mintMcpTokens(got.did, got.handle, got.clientId, got.scope))
        }
        if (form.grant_type === 'refresh_token') {
          const key = typeof form.refresh_token === 'string' ? hashToken(form.refresh_token) : ''
          const st = readState()
          const s = st.sessions?.[key]
          if (!s || s.kind !== 'mcp-refresh' || Date.parse(s.expiresAt) <= Date.now() || (form.client_id && form.client_id !== s.client)) {
            throw new OAuthError(400, 'invalid_grant', 'the refresh token is unknown, expired or revoked')
          }
          // Refresh tokens are used once: each refresh replaces it.
          delete st.sessions![key]
          saveState(st)
          return json(200, mintMcpTokens(s.did, s.handle, s.client!, s.scope))
        }
        throw new OAuthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
      }
      if (p === '/mcp/revoke') {
        if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const form = Object.fromEntries(new URLSearchParams(await readText(req, MAX_BODY.register)))
        const key = form.token ? hashToken(form.token) : ''
        const st = readState()
        const s = st.sessions?.[key]
        if (s && (s.kind === 'mcp' || s.kind === 'mcp-refresh')) {
          // Revoking either token ends the app's sign-in: both go.
          for (const [k, v] of Object.entries(st.sessions!)) if (v.client === s.client && v.did === s.did && (v.kind === 'mcp' || v.kind === 'mcp-refresh')) delete st.sessions![k]
          saveState(st)
        }
        return json(200, {})
      }
      if (p === '/mcp/authorize') {
        const params = req.method === 'POST' ? new URLSearchParams(await readText(req, MAX_BODY.register)) : url.searchParams
        if (req.method !== 'GET' && req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const clients = reads.view().mcpClients
        const parsed = parseAuthRequest(params, clients)
        if ('page' in parsed) return writePage(req, res, mcpErrorPage(parsed.page))
        if ('redirect' in parsed) {
          return seeOther(res, parsed.redirect)
        }
        const ar = parsed.ok
        const client = clients![ar.clientId]
        const who = webSession(req.headers.cookie)
        if (req.method === 'GET') {
          if (!who) return writePage(req, res, mcpSignInPage(client, `${p}${url.search}`, origin))
          return writePage(req, res, mcpConsentPage(client, ar, who))
        }
        // The decision: from this service's own page, by a signed-in browser.
        if (!logins?.sameOrigin(req.headers.origin)) return writePage(req, res, mcpErrorPage("This approval didn't come from Languid's own page.", 403))
        if (!who) return writePage(req, res, mcpSignInPage(client, `${p}?${params}`, origin))
        const to =
          params.get('decision') === 'allow'
            ? authRedirect(ar, origin, { code: mcpCodes.issue(ar, { did: who.did, handle: who.handle }) })
            : authRedirect(ar, origin, { error: 'access_denied', description: 'the owner said no' })
        if (params.get('decision') === 'allow') log(`mcp app approved: ${client.name} (${ar.clientId}) by ${who.handle}`)
        return seeOther(res, to)
      }
      return json(404, { error: 'not_found' })
    } catch (e: any) {
      if (e instanceof OAuthError) return oauthError(e)
      if (e instanceof XrpcHttpError) return json(e.status, { error: 'invalid_request', error_description: e.message })
      if (e instanceof SyntaxError) return json(400, { error: 'invalid_request', error_description: 'the body is not valid JSON' })
      log(`${p} failed: ${e?.stack ?? e}`)
      return json(500, { error: 'server_error', error_description: 'the request failed on the service; see its log' })
    }
  }

  /** The sign-in pages and the CLI's side of a login. None of it needs a token. */
  async function oauthRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, send: (status: number, body: unknown) => void, ip: string) {
    if (!logins) return send(404, { error: 'SignInUnavailable', message: `this service doesn't offer sign-in: ${'reason' in where ? where.reason : ''}` })
    const page = (p: Page) => writePage(req, res, p)
    const browser = url.pathname === '/oauth/login' || url.pathname === '/oauth/callback' || url.pathname === '/oauth/login/decide' || url.pathname === '/oauth/login/handle' || url.pathname.startsWith('/oauth/web/')
    // Client metadata is fetched by authorization servers, often, for every sign-in: not limited.
    if (!(req.method === 'GET' && (url.pathname === '/oauth/client-metadata.json' || url.pathname === '/oauth/jwks.json'))) {
      const starting = req.method === 'POST' && (url.pathname === '/oauth/login/start' || url.pathname === '/oauth/web/start' || url.pathname === '/oauth/web/create' || url.pathname === '/oauth/login/handle')
      const retry = limit(starting ? 'signIn' : 'oauth', ip)
      if (retry) {
        const message = `too many sign-in attempts from this address; try again in ${retry}s`
        if (url.pathname === '/oauth/web/start' || url.pathname === '/oauth/web/create') return page(withRetry(landingPage(signIn, { error: message, status: 429 }), retry))
        if (url.pathname === '/oauth/typeahead') return send(200, { actors: [] })
        if (browser) return page(withRetry(Logins.errorPage(new LoginError(429, message)), retry))
        return tooMany(res, retry, message)
      }
    }
    try {
      if (req.method === 'POST' && url.pathname === '/oauth/web/start') {
        const form = new URLSearchParams(await readText(req, MAX_BODY.register))
        const typed = form.get('handle') ?? ''
        try {
          // A server's address instead of a handle: the person picks their account at that server.
          if (/^[a-z]+:\/\//i.test(typed.trim())) return page(await logins.startServer(typed, req.headers.origin, false, form.get('next') ?? undefined))
          const handle = await expandHandle(typed)
          return page(await logins.startWeb(handle, req.headers.origin, form.get('next') ?? undefined))
        } catch (e) {
          // Back to the form, with the reason and what was typed.
          if (e instanceof LoginError) return page(landingPage(signIn, { error: e.message, handle: typed, status: e.status, notInvited: e.code === 'not-invited' }))
          throw e
        }
      }
      if (req.method === 'POST' && url.pathname === '/oauth/web/create') {
        // A new atproto account, made at the server the person picks (Bluesky's by default), then straight back here signed in.
        const server = new URLSearchParams(await readText(req, MAX_BODY.register)).get('server') || 'bsky.social'
        try {
          return page(await logins.startServer(server, req.headers.origin, true))
        } catch (e) {
          if (e instanceof LoginError) return page(landingPage(signIn, { error: e.message, status: e.status }))
          throw e
        }
      }
      if (req.method === 'GET' && url.pathname === '/oauth/typeahead') return send(200, { actors: await typeahead(url.searchParams.get('q') ?? '') })
      // A one-time sign-in link (ai.languid.admin.signInLink). Opening it shows a button that posts the token, so a
      // link preview can't use it up. Its Referer stays on this site (no-referrer would make the form's Origin null).
      if (url.pathname === '/oauth/web/link' && signInLinksOn()) {
        const retry = limit('pages', ip)
        if (retry) return tooMany(res, retry)
        if (req.method === 'GET') {
          const t = url.searchParams.get('t') ?? ''
          if (!/^[A-Za-z0-9_-]{43}$/.test(t)) return page(simplePage(404, 'Not a sign-in link', '<p>Copy the whole link again.</p>', { 'cache-control': 'no-store' }))
          return page(simplePage(200, 'Sign in to Languid', `<form method="post" action="/oauth/web/link"><input type="hidden" name="t" value="${t}"><p>This link signs you in on this browser once, within ten minutes of being made.</p><button class="k-primary">Sign in</button></form>`, { 'cache-control': 'no-store', 'referrer-policy': 'same-origin' }))
        }
        if (req.method === 'POST') {
          if (!logins.sameOrigin(req.headers.origin)) return page(simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
          const t = new URLSearchParams(await readText(req, 4096)).get('t') ?? ''
          const key = /^[A-Za-z0-9_-]{43}$/.test(t) ? hashToken(t) : ''
          const link = key ? signInLinks.get(key) : undefined
          if (key) signInLinks.delete(key)
          if (!link || link.expires <= Date.now() || !isAdmin(link.did, reads.installOwner())) {
            log(`sign-in link refused from ${ip}`)
            return page(simplePage(403, 'Link used or expired', '<p>Each sign-in link works once, for ten minutes. Make another with <code>languid admin sign-in-link</code> on the server.</p>'))
          }
          log(`sign-in (link): ${link.handle} (${link.did}) from ${ip}`)
          res.writeHead(303, { location: '/', 'set-cookie': logins.linkSession(link.did, link.handle, SESSION_TTL_MS / 1000), 'cache-control': 'no-store' })
          return res.end()
        }
      }
      if (req.method === 'POST' && url.pathname === '/oauth/web/logout') {
        if (!logins.sameOrigin(req.headers.origin)) throw new LoginError(403, "this sign-out didn't come from this service's own page")
        const who = webSession(req.headers.cookie)
        const others = otherAccounts(req.headers.cookie)
        if (who) {
          const state = readState()
          delete state.sessions?.[who.key]
          saveState(state)
          log(`sign-out (web): ${who.handle} (${who.did})`)
          const now = Date.now()
          // An account that runs as an agent keeps its grant: the agent works on while nobody's signed in.
          if (!Object.values(state.sessions ?? {}).some((v) => v.did === who.did && Date.parse(v.expiresAt) > now) && !runsAsAgent(who.did)) {
            await protocol?.forget(who.did)
          }
        }
        // Signs out the account in use; the browser's next signed-in account (if any) takes its place.
        const [next, ...rest] = others
        const setCookie = next || cookie(req.headers.cookie, ACCOUNTS_COOKIE) !== undefined ? accountCookies(next, rest) : logins.sessionCookie('', 0)
        res.writeHead(303, { location: '/', 'set-cookie': setCookie, 'cache-control': 'no-store' })
        return res.end()
      }
      if (req.method === 'POST' && url.pathname === '/oauth/web/switch') {
        // To another account this browser is signed in as, from the account menu.
        if (!logins.sameOrigin(req.headers.origin)) throw new LoginError(403, "this switch didn't come from this service's own page")
        const did = new URLSearchParams(await readText(req, MAX_BODY.register)).get('did')
        const who = webSession(req.headers.cookie)
        const others = otherAccounts(req.headers.cookie)
        const to = others.find((s) => s.did === did)
        if (!to) {
          return seeOther(res, '/')
        }
        log(`switch account (web): ${who?.handle ?? 'none'} to ${to.handle} (${to.did})`)
        // The next page shows its avatar: wait a moment if it isn't cached yet.
        await avatarReady(to.did, 1500)
        res.writeHead(303, { location: '/', 'set-cookie': accountCookies(to, [...(who ? [who] : []), ...others.filter((s) => s !== to)]), 'cache-control': 'no-store' })
        return res.end()
      }
      if (req.method === 'GET' && url.pathname === '/oauth/client-metadata.json') return send(200, logins.metadata())
      // The public halves of the client's signing keys, which authorization servers check its token requests against.
      if (req.method === 'GET' && url.pathname === '/oauth/jwks.json') return send(200, protocol?.jwks?.() ?? { keys: [] })
      if (req.method === 'POST' && url.pathname === '/oauth/login/start') return send(200, logins.start((await readJson(req, MAX_BODY.register)).handle))
      if (req.method === 'POST' && url.pathname === '/oauth/login/poll') {
        const { login, secret } = await readJson(req, MAX_BODY.register)
        return send(200, logins.poll(login, secret))
      }
      if (req.method === 'GET' && url.pathname === '/oauth/login') {
        // A browser already signed in here can approve a terminal as itself, without going to its PDS again.
        const session = webSession(req.headers.cookie)
        return page(await logins.browse(url.searchParams.get('flow'), session && { did: session.did, handle: session.handle }))
      }
      if (req.method === 'POST' && url.pathname === '/oauth/login/handle') {
        const form = new URLSearchParams(await readText(req, MAX_BODY.register))
        const typed = form.get('handle')
        if (typed) form.set('handle', await expandHandle(typed))
        return page(await logins.chooseHandle(form, req.headers.cookie, req.headers.origin))
      }
      if (req.method === 'GET' && url.pathname === '/oauth/callback') return page(await logins.callback(url.searchParams, req.headers.cookie, webSession(req.headers.cookie)?.did))
      if (req.method === 'POST' && url.pathname === '/oauth/login/decide') {
        const form = new URLSearchParams(await readText(req, MAX_BODY.register))
        return page(logins.decide(form, req.headers.cookie, req.headers.origin))
      }
      return send(404, { error: 'NotFound', message: `${req.method} ${url.pathname}` })
    } catch (e: any) {
      const err = e instanceof LoginError ? e : e instanceof XrpcHttpError ? new LoginError(e.status, e.message) : undefined
      if (!err) log(`${url.pathname} failed: ${e?.stack ?? e}`)
      const shown = err ?? new LoginError(500, 'sign-in failed on the service; see its log')
      // Back from the PDS: cancelling there returns to the landing page with a neutral note, and any
      // other failure shows on the landing page, ready to sign in again.
      if (url.pathname === '/oauth/callback' && 'origin' in signIn) {
        if (shown.code === 'cancelled') return seeOther(res, '/?signin=cancelled')
        return page(landingPage(signIn, { error: err ? shown.message : "sign-in didn't finish because of a problem on Languid's side. Try again in a minute.", status: shown.status }))
      }
      return browser ? page(Logins.errorPage(shown)) : send(shown.status, { error: 'LoginFailed', message: shown.message })
    }
  }

  const expected = Buffer.from(`Bearer ${opts.token}`)
  /**
   * On a service with a public HTTPS address, the installation token (which acts as the installation
   * owner, and can approve tool calls on their computers) is accepted only from this host or the
   * tailnet. Everyone else signs in. Decided by the socket's address, which a client can't choose; a
   * request carrying the proxy's client-address header came through the proxy, so it is never local,
   * even when the proxy runs on this host.
   */
  const publicUrl = 'origin' in where && !where.loopback
  const tokenAllowed = (req: http.IncomingMessage) =>
    !publicUrl || (hostOrTailnet(req.socket.remoteAddress) && !(clientIpHeader && req.headers[clientIpHeader] !== undefined))
  /** The owner a bearer token stands for: a login session, or the installation's token. */
  function authenticate(header: string | undefined, req: http.IncomingMessage, route: 'xrpc' | 'mcp' = 'xrpc'): Caller | 'token-elsewhere' | undefined {
    const auth = Buffer.from(header ?? '')
    if (auth.length === expected.length && crypto.timingSafeEqual(auth, expected)) {
      return tokenAllowed(req) ? { did: reads.installOwner(), via: 'token' } : 'token-elsewhere'
    }
    const token = (header ?? '').match(/^Bearer (lgs_[A-Za-z0-9_-]{43})$/)?.[1]
    if (!token) return undefined
    const key = hashToken(token)
    const session = reads.view().sessions?.[key]
    // A browser's session cookie opens pages only; it is never an XRPC bearer token. An MCP app's
    // access token works at /mcp only, and its refresh token only at /mcp/token.
    const usable = session && (session.kind === undefined || (route === 'mcp' && session.kind === 'mcp'))
    if (!session || !usable || Date.parse(session.expiresAt) <= Date.now()) return undefined
    sawOwner(session.did)
    return { did: session.did, handle: session.handle, via: 'session', session: key, ...(session.name !== undefined && session.kind === undefined ? { apiKey: true as const } : {}), ...(session.kind === 'mcp' ? { scope: session.scope ?? MCP_SCOPE } : {}) }
  }

  /** Model calls and runs spend the service's model credentials: a tighter limit, and a cap on concurrent streams. */
  const MODEL_METHODS = new Set([MESSAGE_METHOD, 'ai.languid.model.stream', 'ai.languid.agent.run', 'ai.languid.voice.transcribe', 'ai.languid.model.complete', 'ai.languid.web.search', 'ai.languid.web.fetch'])

  /** What page handlers in src/routes/ get from here (src/routes/ctx.ts). */
  const pageCtx: PageCtx = {
    opts,
    readState,
    peekState,
    reads,
    log,
    get logins() { return logins },
    signIn,
    webSession,
    signedInPage,
    limit,
    pageLimit,
    tooMany,
    readText,
    readJson,
    maxBody: MAX_BODY,
    writePage,
    seeOther,
    sendJson,
    issueNotice,
    takeNotice,
    seeOtherWithNotice,
    zoneOf,
    handleOf,
  }
  /** Pages served by modules in src/routes/, tried in order before the if-chain in dispatch. */
  const routes: Route[] = [
    ...docsRoutes(pageCtx, { openSignup: OPEN_SIGNIN }),
    ...installRoutes(pageCtx, { computersOrigin }),
    ...shortcutRoutes(pageCtx, { currentAgent }),
    ...apiKeysRoutes(pageCtx),
    ...blueskyRoutes(pageCtx, { store, withLock }),
    ...computersRoutes(pageCtx, {
      hub,
      agentsOf,
      runnerOwner,
      runnerKey,
      agentComputers: async (agent, did) => {
        const s = await store(agent, did)
        await s.refreshComputers()
        return s.computers
      },
      attachComputer,
      detachComputer,
      removeComputer,
      inviteComputer,
      joinTokens,
      revokeJoinToken,
      computersOrigin,
      sandboxes,
      sandboxStarting,
      sandboxHours,
    }),
    ...billingRoutes(pageCtx, { sandboxes, sandboxStarting, sandboxHours, runnerKey, hub, creditReturn, followCreditReturn, pausedOf: (did) => pausedOf(did), withLock, afterBilling }),
    ...discordRoutes(pageCtx, { discord, agentComputers, attachComputer, detachComputer, currentAgent }),
    ...telegramRoutes(pageCtx, telegram),
    ...notifyRoutes(pageCtx, { pendingNotices, discord, telegram, channelDeps, serviceOrigin, agentsOf, accountMail: accountMailDeps }),
    ...notificationsRoutes(pageCtx, { opsMessages }),
    ...passwordResetRoutes(pageCtx, {
      accountMail: accountMailDeps,
      serviceOrigin,
      handleDomain: () => handleDomain(reads.view().pds),
      onPds: (did) => accountOnPds(reads.view().pds, did),
      resolveHandle: (handle) => resolveHandle(reads.view().pds, handle),
      setPassword: (did, password) => setAccountPassword(reads.view().pds, did, password),
    }),
    ...trainingRoutes(pageCtx, { training, canTrain, promote: promoteCheckpoint, evaluate: (who, key) => evaluateRun(who as Caller, key), scoreCurrent: async (who, key) => {
      // The cap is the estimate with room to spare, so a run the owner saw the price of finishes, and one far over it stops.
      const est = await estimateRun(who as Caller, key)
      return evaluateRun(who as Caller, key, { current: true, steps: [], maxCost: Math.max(0.5, Math.ceil(est.current.usd * 1.5 * 100) / 100) })
    }, estimate: async (who, key) => {
      const est = inBackground(`estimate ${who.did} ${key}`, 5 * 60_000, () => estimateRun(who as Caller, key))
      return est ? { usd: est.current.usd, reusable: est.current.reusable, modelName: est.modelName, evaluateLabel: est.evaluate.label } : undefined
    }, buildData: async (who, key) => {
      await procedures['ai.languid.train.buildDataset']({ key }, who as Caller)
    }, gates: gatesOf, cases: casesOf, agentsOf: (did) => Object.values(reads.view().agents).filter((a) => a.owner === did).map((a) => ({ name: a.name, did: a.agent.did })) }),
    ...inboxRoutes(pageCtx, {
      store,
      answerApproval,
      ownerApprovals: async (did) => withRecordCards(await ownerApprovals(did), (a) => ({ who: a.askName ?? a.agentName, handle: reads.view().agents[a.agent]?.agent.handle })),
      invites: ownerInvites,
      undoInstructions,
      signInAfter,
      pendingSignIns,
      pairings: (did) => [...discord.pairingRequests(did), ...telegram.pairingRequests(did)],
      answerPairing: (did, app, bot, code, approve) => (app === 'discord' ? discord.answerPairing(did, bot, code, approve) : app === 'telegram' ? telegram.answerPairing(did, bot, code, approve) : Promise.resolve(false)),
    }),
    ...groupRoutes(pageCtx, { groups, agentsOf: groupAgentsOf, store: (agent) => store(agent, null) }),
    ...agentAppsRoutes(pageCtx, {
      account: async (agent, owner) => {
        const h = await store(agent, owner)
        return {
          did: h.entry.agent.did,
          handle: h.entry.agent.handle,
          call: h.session.call.bind(h.session),
          gates: () => h.accountGates(),
          setGates: async (g) => void (await h.updateConfig({ accountGates: g })),
          log: () => h.accountChangeLog(),
        }
      },
    }),
    ...usageRoutes(pageCtx, {
      agentsOf,
      runs: async (agent, did) => {
        try {
          return (await store(agent, did)).runRecords()
        } catch (e) {
          log(`usage: runs of ${agent} not read: ${e instanceof Error ? e.message : e}`)
          return []
        }
      },
      machineNames: (agent) => {
        const h = loadedStores.get(agent)
        return h && new Map(h.recordsOf<Machine>(NSID.machine).map((m) => [m.rkey, m.value.name]))
      },
      sandbox: (state, did) => {
        const b = state.billing?.[did]
        if (!b?.sandbox && !b?.volume) return undefined
        return { active: isActive(b.sandbox), usd: PLANS.sandbox.usd, hours: sandboxHours(b), included: INCLUDED_HOURS, ...(b.volume ? { volume: { active: isActive(b.volume), usd: PLANS.volume.usd } } : {}) }
      },
    }),
    ...adminControlRoutes(pageCtx, { runs, hub, health, ops, bootedAt }),
    ...feedbackRoutes(pageCtx, { agentsOf, submitFeedback, shareFeedback, isShared: async (a) => !!(await (await telemetryOf(a)).existingSharing())?.share }),
    ...adminEmailRoutes(pageCtx, { accountMail: accountMailDeps, serviceOrigin }),
    ...adminOpsRoutes(pageCtx, { ops, opsMessages, systemNote, pushSystemNote, feedbackItems, triageFeedback, maintainerDids, sharedWith }),
    ...analyticsRoutes(pageCtx, { analytics }),
    ...productAnalyticsRoutes(pageCtx, {
      projects,
      bearerOwner: (req) => {
        const c = authenticate(req.headers.authorization, req)
        return c && c !== 'token-elsewhere' ? c.did : undefined
      },
      origin: () => serviceOrigin(),
    }),
    ...adminRoutes(pageCtx, { agentsOf, afterBilling, deleteTestOwners, funnel, sandboxes, ops, opsSpace, ownerByHandle, sharesUsage, visits, agentActivity, feedbackItems, accountMail: accountMailDeps }),
  ]

  const dispatch = async (req: http.IncomingMessage, res: http.ServerResponse, send: (status: number, body: unknown) => void) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    // Agents' static sites (src/sites.ts). The sites host answers nothing else; /_sites/ only on a
    // loopback service, since a site on the main origin could act as a signed-in owner.
    const onSitesHost = sitesHost !== undefined && (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '') === sitesHost
    if (onSitesHost || (sitesOnPath && (url.pathname === '/_sites' || url.pathname.startsWith('/_sites/')))) {
      const retry = limit('pages', limiter?.client(req) ?? '')
      if (retry) {
        res.writeHead(429, { ...SITE_HEADERS, 'retry-after': String(retry), 'content-type': 'text/plain; charset=utf-8' })
        return res.end('Too many requests. Try again shortly.\n')
      }
      return onSitesHost ? siteHost.serve(req, res, url.pathname) : siteHost.serve(req, res, url.pathname.slice('/_sites'.length) || '/', '/_sites')
    }
    // The commit too, so a deploy's smoke check (scripts/smoke.ts) knows the new release took over.
    if (url.pathname === '/xrpc/_health') return send(200, { ok: true, version: languidVersion() })
    const ip = limiter?.client(req) ?? ''
    // A page an owner who shares usage opened: counted by its route template (src/visits.ts).
    const route = logins ? routeTemplate(req.method ?? '', url.pathname, req.headers.accept ?? '') : undefined
    if (route) {
      const who = webSession(req.headers.cookie)
      if (who && sharesUsage(who.did)) {
        visits.note(who.did, who.handle, route)
        analytics.track('page.viewed', who.did, { route })
      }
    }
    // An address that keeps presenting wrong tokens gets nothing until its bucket refills.
    const cooling = limiter?.wait('authFailures', ip) ?? 0
    if (cooling) return tooMany(res, cooling, `too many requests with a wrong token from this address; try again in ${cooling}s`)
    // Discord and Telegram live under Settings → Apps (Cameron, 2026-12-08: "That should be moved into apps as well"). Their
    // pages answer at /settings/apps/<app>…, handled as their old addresses; an old page address (a GET) moves there.
    // Webhooks, avatars and form posts keep the old addresses.
    const chatApp = /^\/settings\/apps\/(discord|telegram)(\/[^/]+)?$/.exec(url.pathname)
    if (chatApp) url.pathname = `/${chatApp[1]}${chatApp[2] ?? ''}`
    else if ((req.method === 'GET' || req.method === 'HEAD') && /^\/(discord|telegram)(\/[^/]+)?$/.test(url.pathname) && url.pathname !== '/telegram/link') {
      res.writeHead(301, { location: `/settings/apps${url.pathname}${url.search}` })
      return res.end()
    }
    for (const r of routes) if (r.match(url, req)) return r.handle(url, req, res, ip)
    // Files held in memory (the icon, the font, the page scripts) cost nothing to send and aren't limited:
    // every page loads them, and in a room on one address they'd use up its page budget.
    if (serveStaticFile(url, req, res)) return
    // Add to Home Screen: the app's name, colours and icon, so it opens on its own like an app.
    if (url.pathname === '/manifest.webmanifest' && (req.method === 'GET' || req.method === 'HEAD')) {
      const dark = req.headers[COLOR_SCHEME_HINT.toLowerCase()] === '"dark"'
      res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=86400', vary: COLOR_SCHEME_HINT, 'x-content-type-options': 'nosniff' })
      return res.end(req.method === 'HEAD' ? undefined : appManifest(dark))
    }
    // The stylesheet every page links (src/static-css.ts): at an address that carries its hash, cached for good.
    if (STYLE_PATH.test(url.pathname) && (req.method === 'GET' || req.method === 'HEAD')) {
      const css = await styleResponse(url.pathname, req.headers['accept-encoding'])
      res.writeHead(200, css.headers)
      return res.end(req.method === 'HEAD' ? undefined : css.body)
    }
    // The page font. Its URL carries a hash of the file, so it can be cached for good.
    const font = Object.hasOwn(FONT_FILES, url.pathname) ? FONT_FILES[url.pathname] : undefined
    if (font && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, {
        'content-type': font.type,
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      })
      return res.end(req.method === 'HEAD' ? undefined : font.data)
    }
    // Home's New agent form: make one for the signed-in owner, then open its chat.
    if (url.pathname === '/profile') return profileRequest(url, req, res, ip)
    if (url.pathname === '/about') return aboutRequest(url, req, res, ip)
    if (url.pathname === '/agents/new' && req.method === 'POST' && logins) {
      const who = webSession(req.headers.cookie)
      const retry = pageLimit(ip, who)
      if (retry) return tooMany(res, retry)
      if (!who) {
        return seeOther(res, '/')
      }
      if (!logins.sameOrigin(req.headers.origin)) {
        if (!reads.agentNamesOf(who.did).length) funnelStep('first-agent-failed', who.did, { detail: 'form: not from this origin', when: until('first-agent') })
        return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      }
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      // Nothing would pay for the agent's runs yet: back to the welcome page's credit step.
      if (await needsCreditOrModel(who.did)) return seeOther(res, '/')
      const job = form.get('job')
      // The welcome page's Account choice: their own account goes through the self-agent sign-in.
      const firstOwn = !reads.agentNamesOf(who.did).length
      // The first message from the welcome page goes along through the account's sign-in.
      const boxed = firstJobFromText(form.get('task'))
      const setup = isFirstJob(job) ? { prompt: firstJobPrompt(job === 'hello' || job === 'other' ? boxed.job : job, boxed.task) } : undefined
      if (form.get('where') === 'self' && selfAgentOffer(who)) return startSelfAgent(who, req, res, firstOwn ? '/' : '/agents/new', setup)
      // An account they already own, on any server: sign in to it for the agent; the owner stays signed in.
      if (form.get('where') === 'existing' && protocol?.agent) {
        const account = (form.get('account') ?? '').trim().replace(/^@/, '').slice(0, 253)
        const back = (error: string) => {
          issueNotice(who.did, '/', 'error', error)
          return seeOther(res, `${firstOwn ? '/' : '/agents/new'}?${new URLSearchParams({ where: 'existing', ...(account ? { account } : {}), error })}`)
        }
        if (!account) return back('Type the handle of the account you own.')
        try {
          return writePage(req, res, await logins.startWeb(account, req.headers.origin, undefined, 'link-agent', who.did, setup))
        } catch (e: unknown) {
          return back((e instanceof LoginError ? sentence(e.message) : `Couldn't open ${account}'s sign-in page. Try again in a minute.`).slice(0, 200))
        }
      }
      // A Familiar where they're paid: one more seat on their plan (charged now), or Stripe Checkout first.
      const pay = await familiarSeat(who, form, firstOwn)
      if (pay) return seeOther(res, pay)
      if (isFirstJob(job)) return firstAgentRequest(who, form, job, res)
      // New agent's card: a display name and its handle (older forms send only a name).
      const display = (form.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 64)
      const name = normalizeAgentName(form.get('handle') || display)
      let location = '/'
      try {
        if (!name) throw new Error('Give your agent a name.')
        await makeAgent(who, name)
        const made = await store(name, who.did)
        if (display && display !== name) await nameAgent(made, name, display).catch((e: unknown) => log(`new agent ${name}: display name not set: ${e instanceof Error ? e.message : String(e)}`))
        await applyPace(made, who.did).catch(() => 'ask')
        location = agentBase(name)
      } catch (e: any) {
        if (e instanceof XrpcHttpError && e.status === 429) return tooMany(res, (e as any).retryAfter ?? 60, e.message)
        const shown = webAgentCreateError(e, who.handle, name || undefined).slice(0, 200)
        funnelStep('first-agent-failed', who.did, { detail: failureText(e), when: until('first-agent') })
        // Owners with agents made it on its own page; a first agent comes from the welcome page on Home.
        const own = reads.agentNamesOf(who.did).length > 0
        issueNotice(who.did, own ? '/agents/new' : '/', 'error', shown)
        location = own ? `/agents/new?error=${encodeURIComponent(shown)}${display ? `&name=${encodeURIComponent(display)}` : ''}${name ? `&handle=${encodeURIComponent(name)}` : ''}` : `/?error=${encodeURIComponent(shown)}#new-agent`
      }
      return seeOther(res, location)
    }
    // Run this account as an agent: sign in again at the account's PDS, asking for what an agent needs
    // (SELF_AGENT_SCOPE); the callback makes the agent (makeSelfAgent) and opens it.
    if (url.pathname === '/agents/self' && req.method === 'POST' && logins) {
      const who = webSession(req.headers.cookie)
      const retry = pageLimit(ip, who)
      if (retry) return tooMany(res, retry)
      if (!who) return seeOther(res, '/')
      if (!logins.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      return startSelfAgent(who, req, res, '/agents/new')
    }
    // New agent, from the switcher's last row: its own page with one field.
    if (url.pathname === '/agents/new' && (req.method === 'GET' || req.method === 'HEAD') && logins) {
      const who = webSession(req.headers.cookie)
      if (!who) {
        return seeOther(res, '/')
      }
      const error = takeNotice(who.did, '/agents/new', 'error', url.searchParams.get('error')?.slice(0, 200), req.method === 'GET')
      const state = reads.view()
      // Their own account, unless it already runs as an agent (that agent is in the switcher).
      const running = Object.values(state.agents).some((a) => a.self && a.agent.did === who.did)
      const rawWhere = url.searchParams.get('where')
      const where = isAgentHome(rawWhere) ? rawWhere : undefined
      const account = where === 'existing' ? (url.searchParams.get('account') ?? '').trim().replace(/^@/, '').slice(0, 253) : ''
      // A Familiar that needs paying for is still on offer: Make agent goes to Stripe first.
      const refusal = newAgentRefusal(who.did)
      const refused = refusal?.error === 'FamiliarPlan' ? undefined : refusal
      const suggestions = refused ? [] : await suggestedNames(state)
      const name = (url.searchParams.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 64)
      const paid = await familiarCheckoutBack(who.did, url.searchParams.get('familiar_session'))
      return writePage(req, res, newAgentPage({
        ...(error ? { error } : {}),
        ...(paid ? { notice: paid } : {}),
        ...(familiarPrice(who.did) ? { familiarPrice: familiarPrice(who.did)! } : {}),
        ...(selfAgentOffer(who) && !running ? { selfHandle: who.handle } : {}),
        ...(refused ? { refused } : {}),
        linkOffer: !!protocol?.agent,
        ...(name ? { name, handle: handleFromName(url.searchParams.get('handle') || name) } : {}),
        suggestions,
        domain: await ownerDomain().catch(() => ''),
        ...(where ? { where } : {}),
        ...(account ? { account } : {}),
      }))
    }
    // The welcome page's handle check: whether a handle is free here, and a nearby one when it isn't.
    if (url.pathname === '/agents/available' && req.method === 'GET' && logins) {
      const who = webSession(req.headers.cookie)
      const retry = pageLimit(ip, who)
      if (retry) return tooMany(res, retry)
      const json = (status: number, body: unknown) => sendJson(res, status, body, { 'x-content-type-options': 'nosniff' })
      if (!who) return json(401, { error: 'AuthRequired', message: 'sign in first' })
      const h = (url.searchParams.get('handle') ?? '').trim().toLowerCase()
      if (!handleShapeOk(h)) return json(200, { available: false })
      const state = reads.view()
      if (await handleFreeOnPds(state, h)) return json(200, { available: true })
      const suggestion = freeHandleNear(state, h)
      return json(200, suggestion ? { available: false, suggestion } : { available: false })
    }
    if (url.pathname === '/home' && req.method === 'POST') return homePost(req, res, ip)
    if (url.pathname === '/home' && (req.method === 'GET' || req.method === 'HEAD')) { res.writeHead(302, { location: '/', 'cache-control': 'no-store' }); return res.end() }
    if (url.pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      const retry = pageLimit(ip, logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined)
      if (retry) return writePage(req, res, withRetry(simplePage(429, 'Slow down', `<p>Too many requests from this address. Try again in ${retry} seconds.</p>`), retry))
      return frontPage(req, res)
    }
    // Computer registration is authenticated by a one-time invite code.
    if ((url.pathname === '/xrpc/ai.languid.computer.register' || url.pathname === `/xrpc/${LEGACY_METHODS.register}`) && req.method === 'POST') {
      const retry = limit('register', ip)
      if (retry) return tooMany(res, retry)
      try {
        const result = await registerComputer(await readJson(req, MAX_BODY.register))
        log(`ai.languid.computer.register ${result.name} for ${result.agents.join(', ')}`)
        return send(200, result)
      } catch (e: any) {
        // A wrong code counts against the address like a wrong token, so codes can't be guessed. Never log the code.
        if (e instanceof XrpcHttpError && e.error === 'InvalidInvite') limit('authFailures', ip)
        if (e instanceof XrpcHttpError) return send(e.status, { error: e.error, message: e.message })
        log(`ai.languid.computer.register failed: ${e?.stack ?? e}`)
        return send(500, { error: 'InternalServerError', message: e?.message ?? String(e) })
      }
    }
    // A problem report from someone's computer (install.ps1 failing, setup before a runner token,
    // `languid report`): into the ops log. No token needed, since the installer has none; a valid
    // owner token names the owner. Limited per address like computer registration.
    if (url.pathname === '/xrpc/ai.languid.ops.report' && req.method === 'POST') {
      const retry = limit('register', ip)
      if (retry) return tooMany(res, retry)
      let input: any
      try {
        input = await readJson(req, 32 * 1024)
      } catch (e: any) {
        return send(e.status ?? 400, { error: e.error ?? 'InvalidRequest', message: e.message })
      }
      const who = authenticate(req.headers.authorization, req)
      const id = typeof input?.id === 'string' && /^r-[a-z0-9]{6}$/.test(input.id) ? input.id : `r-${crypto.randomBytes(4).readUInt32BE(0).toString(36).padStart(6, '0').slice(-6)}`
      const ev = reportEvent(input, id, who && who !== 'token-elsewhere' ? who.did : undefined)
      if (!ev) return send(400, { error: 'InvalidRequest', message: 'a report needs a known step and a message' })
      ops.event(ev)
      log(`problem report ${id}: ${ev.method}`)
      return send(200, { id })
    }
    if (STEP_METHODS.has(url.pathname) && req.method === 'POST') return stepWorkerRequest(url.pathname.slice(6), req, send, ip)
    if (JOB_PATHS.has(url.pathname) && req.method === 'POST') return jobWorkerRequest(url.pathname.slice('/xrpc/ai.languid.job.'.length), req, send, ip)
    if (RUNNER_METHODS.has(url.pathname) && req.method === 'POST') {
      return runnerRequest(url.pathname.slice(6), req, res, send, ip)
    }
    // Languid's client identity for MCP servers' OAuth (a Client ID Metadata Document), and the sign-in's return.
    if (url.pathname === '/oauth/mcp-client.json' && (req.method === 'GET' || req.method === 'HEAD')) {
      return send(200, clientMetadataDocument(serviceOrigin(), mcpHost().metadataUrl, mcpHost().redirectUri))
    }
    if (url.pathname === '/mcp/oauth/callback' && req.method === 'GET') return mcpCallback(url, req, res, ip)
    if (url.pathname.startsWith('/oauth/')) return oauthRequest(url, req, res, send, ip)
    if (url.pathname.startsWith('/space-requests/')) return spaceRequestRoute(url, req, res, ip)
    // Where PDSes send app calls made with atproto-proxy: did:web:<host>#languid.
    if (url.pathname === '/.well-known/did.json' && appDid && 'origin' in where && (req.method === 'GET' || req.method === 'HEAD')) {
      return send(200, serviceDidDocument(appDid, where.origin))
    }
    if (MCP_PATHS.has(url.pathname)) return mcpRequest(url, req, res, ip)
    if (url.pathname === '/signup') {
      try {
        return await signupRequest(url, req, res, ip)
      } catch (e: any) {
        log(`/signup failed: ${e?.stack ?? e}`)
        return writePage(req, res, simplePage(e?.status ?? 500, 'Sign-up failed', `<p>Something broke on the service. Try again shortly.</p>`))
      }
    }
    if (url.pathname === CLIENT_ERRORS_PATH && req.method === 'POST' && logins) return clientErrorsRequest(req, res)
    if (url.pathname === '/nav-click' && req.method === 'POST' && logins) return navClickRequest(req, res)
    if (url.pathname === '/settings/apps') {
      const who = signedInPage(req, res, ip)
      if (!who) return
      const origin = 'origin' in signIn ? signIn.origin : (opts.url ?? '')
      return writePage(req, res, await appsView(who.did, url, req.headers.cookie, `${origin}/mcp`))
    }
    if (url.pathname === '/settings/models' || url.pathname.startsWith('/settings/models/')) return modelConnectionsRequest(req, res, ip, url)
    if (url.pathname === NEWS_PATH) {
      const who = signedInPage(req, res, ip, true)
      if (!who) return
      const p = newsPage()
      p.headers = { ...p.headers, 'set-cookie': `${NEWS_COOKIE}=${LATEST_NEWS}; Path=/; Max-Age=${365 * 86400}; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}` }
      return writePage(req, res, p)
    }
    const hookId = hookIdOf(url.pathname)
    if (hookId) return hookRequest(hookId, req, res, ip)
    // Agent pages live at /agents/<handle>/...; the routes below go by name, so a handle is swapped for its agent's name
    // here. An older /agents/<name>/... link, opened by its owner, is sent to the handle form; other methods (the chat's
    // calls from a page loaded before) are served at either.
    const agentSeg = url.pathname === '/agents/new' ? undefined : /^\/agents\/([^/]+)(\/.*)?$/.exec(url.pathname)
    if (agentSeg) {
      let seg = ''
      try {
        seg = decodeURIComponent(agentSeg[1])
      } catch {}
      const state = reads.view()
      const name = agentNameOf(state, seg)
      const entry = name ? state.agents[name] : undefined
      const getting = req.method === 'GET' || req.method === 'HEAD'
      // No page ends in a slash: /agents/<handle>/machines/ is /agents/<handle>/machines.
      const tail = (agentSeg[2] ?? '').replace(/\/+$/, '')
      const who = getting && entry && seg !== entry.agent.handle && logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
      const canonical = who && entry && entry.owner === who.did ? encodeURIComponent(entry.agent.handle) : agentSeg[1]
      if (getting && (canonical !== agentSeg[1] || tail !== (agentSeg[2] ?? ''))) {
        res.writeHead(301, { location: `/agents/${canonical}${tail}${url.search}`, 'cache-control': 'no-store' })
        return res.end()
      }
      if (entry && seg !== name) url.pathname = `/agents/${encodeURIComponent(entry.name)}${agentSeg[2] ?? ''}`
    }
    const appPasswordsOf = /^\/api\/agents\/([^/]+)\/app-passwords$/.exec(url.pathname)?.[1]
    if (appPasswordsOf) return appPasswordsRequest(appPasswordsOf, req, res, ip, send)
    const signInOf = /^\/agents\/([^/]+)\/access\/sign-in$/.exec(url.pathname)?.[1]
    if (signInOf && (req.method === 'GET' || req.method === 'POST')) {
      const name = (() => {
        try {
          return decodeURIComponent(signInOf)
        } catch {
          return ''
        }
      })()
      return scopeSignInRoute(name, url, req, res, ip)
    }
    const colibriOf = /^\/agents\/([^/]+)\/settings\/colibri(?:\/([^/]+))?$/.exec(url.pathname)
    // Colibri off (colibriEnabled): its pages answer 404 like any unknown path.
    if (colibriOf && colibriEnabled()) {
      let name = ''
      let space: string | undefined
      try {
        name = decodeURIComponent(colibriOf[1])
        space = colibriOf[2] ? decodeURIComponent(colibriOf[2]) : undefined
      } catch {
        // Not a name: the page answers 404.
      }
      return colibriSettingsRequest(name, url, req, res, ip, space)
    }
    const connectOf = /^\/agents\/([^/]+)\/connect$/.exec(url.pathname)?.[1]
    if (connectOf) {
      let name = ''
      try {
        name = decodeURIComponent(connectOf)
      } catch {
        // Not a name: the page answers 404.
      }
      return connectRequest(name, url, req, res, ip)
    }
    const settingsOf = /^\/agents\/([^/]+)\/settings$/.exec(url.pathname)?.[1]
    if (settingsOf) {
      let name = ''
      try {
        name = decodeURIComponent(settingsOf)
      } catch {}
      return agentSettingsRequest(name, url, req, res, ip)
    }
    const memoryOf = /^\/agents\/([^/]+)\/memory$/.exec(url.pathname)?.[1]
    if (memoryOf) {
      let name = ''
      try {
        name = decodeURIComponent(memoryOf)
      } catch {}
      return memoryRequest(name, url, req, res, ip)
    }
    // Schedules became Machines, Machines became Wake-ups (2026-12-01) and Wake-ups became Routines
    // (2026-12-02): old links, a routine's own page among them, move straight to Routines for good. A form
    // posted from a page loaded before keeps its method (308).
    const oldWakeups = /^\/agents\/([^/]+)\/(?:schedules|(?:machines|wakeups)(\/[^/]+)?)$/.exec(url.pathname)
    if (oldWakeups) {
      let name = oldWakeups[1]
      try {
        name = decodeURIComponent(oldWakeups[1])
      } catch {}
      const getting = req.method === 'GET' || req.method === 'HEAD'
      res.writeHead(getting ? 301 : 308, { location: `${agentBase(name)}/routines${oldWakeups[2] ?? ''}${url.search}`, 'cache-control': 'no-store' })
      return res.end()
    }
    const activityOfPath = /^\/agents\/([^/]+)\/activity$/.exec(url.pathname)
    if (activityOfPath) {
      let name = ''
      try {
        name = decodeURIComponent(activityOfPath[1])
      } catch {}
      return activityRequest(name, url, req, res, ip)
    }
    const threadsOfPath = /^\/agents\/([^/]+)\/threads$/.exec(url.pathname)
    if (threadsOfPath && (req.method === 'GET' || req.method === 'HEAD')) {
      let name = ''
      try {
        name = decodeURIComponent(threadsOfPath[1])
      } catch {
        name = ''
      }
      return threadsListRequest(name, url, req, res, ip)
    }
    const machinesOfPath = /^\/agents\/([^/]+)\/routines(?:\/([^/]+))?$/.exec(url.pathname)
    if (machinesOfPath) {
      let name = ''
      let rkey: string | undefined
      try {
        name = decodeURIComponent(machinesOfPath[1])
        rkey = machinesOfPath[2] === undefined ? undefined : decodeURIComponent(machinesOfPath[2])
      } catch {}
      return machinesRequest(name, rkey, url, req, res, ip)
    }
    const recordsOf = /^\/agents\/([^/]+)\/records(?:\/(.*))?$/.exec(url.pathname)
    if (recordsOf) {
      let name = ''
      try {
        name = decodeURIComponent(recordsOf[1])
      } catch {}
      return recordsRequest(name, (recordsOf[2] ?? '').replace(/\/+$/, ''), url, req, res, ip)
    }
    // Standards are Evals again (Cameron, 2026-12-10): the old /standards pages move to /evals.
    const oldStandards = /^(\/agents\/[^/]+\/)standards((?:\/cases\/[^/]+)?)\/?$/.exec(url.pathname)
    if (oldStandards) {
      res.writeHead(308, { location: `${oldStandards[1]}evals${oldStandards[2]}${url.search}`, 'cache-control': 'no-store' })
      return res.end()
    }
    const evalsOf = /^\/agents\/([^/]+)\/evals(?:\/cases\/([^/]+))?$/.exec(url.pathname)
    if (evalsOf) {
      let name = ''
      let rkey: string | undefined
      try {
        name = decodeURIComponent(evalsOf[1])
        rkey = evalsOf[2] === undefined ? undefined : decodeURIComponent(evalsOf[2])
      } catch {}
      return evalsRequest(name, url, req, res, ip, rkey)
    }
    if (url.pathname.startsWith('/agents/')) return chatRequest(url, req, res, send, ip)
    // A browser asking for a page that doesn't exist gets the 404 page; API clients keep JSON errors.
    if ((req.method === 'GET' || req.method === 'HEAD') && !url.pathname.startsWith('/xrpc/') && (req.headers.accept ?? '').includes('text/html')) {
      const retry = limit('pages', ip)
      if (retry) return tooMany(res, retry)
      return writePage(req, res, notFoundPage(url.pathname))
    }
    const nsid = url.pathname.startsWith('/xrpc/') ? url.pathname.slice(6) : ''
    // Group hosts and PDSes tell Languid of changes to spaces an agent registered for: no session, the registered token instead.
    if ((nsid === 'com.atproto.space.notifySpaceUpdate' || nsid === 'com.atproto.space.confirmRegistration') && req.method === 'POST') {
      const retry = limit('pages', ip)
      if (retry) return tooMany(res, retry)
      const out = await groupNotice(groups, nsid, await readJson(req, 64 * 1024))
      return send(out.status, out.body)
    }
    let caller = authenticate(req.headers.authorization, req)
    // An app calling through the owner's PDS: a service token for one method (service-auth.ts).
    const bearer = (req.headers.authorization ?? '').match(/^Bearer (\S+)$/)?.[1]
    if (!caller && serviceAuth && bearer && looksLikeJwt(bearer)) {
      try {
        caller = { did: await serviceAuth.verify(bearer, nsid), via: 'app' }
      } catch (e: any) {
        // Not counted as a wrong token: every app call from one PDS shares its address.
        if (e instanceof ServiceAuthError) return send(401, { error: e.error, message: e.message })
        log(`service auth failed: ${e?.stack ?? e}`)
        return send(500, { error: 'InternalServerError', message: 'checking the service token failed' })
      }
    }
    if (!caller || caller === 'token-elsewhere') {
      // Only a token that was presented and refused counts; a request without one (a browser's /favicon.ico) doesn't.
      if (req.headers.authorization) limit('authFailures', ip)
      const message =
        caller === 'token-elsewhere'
          ? "the installation token works only from this service's host or its tailnet; sign in with: languid login"
          : 'missing, invalid or expired bearer token; sign in with: languid login'
      return send(401, { error: 'AuthRequired', message })
    }
    const retry =
      limit('owner', caller.did) ||
      (MODEL_METHODS.has(nsid) ? limit('model', caller.did) : 0) ||
      (nsid === 'ai.languid.agent.create' ? limit('createAgent', caller.did) : 0)
    if (retry) return tooMany(res, retry)
    if (nsid === APP_PASSWORD_NSIDS.create || nsid === APP_PASSWORD_NSIDS.list || nsid === APP_PASSWORD_NSIDS.revoke) res.setHeader('cache-control', 'no-store')
    if (caller.apiKey && BROWSER_ONLY_METHODS.has(nsid)) {
      const e = browserSessionRequired('make join codes or app passwords, which would outlive it')
      return send(e.status, { error: e.error, message: e.message })
    }
    noteClientRetry(req, nsid, caller.did)
    const started = Date.now()
    if (nsid === 'ai.languid.tool.stream' && req.method === 'POST') {
      const end = limiter ? limiter.startStream(caller.did) : () => {}
      if (!end) return tooMany(res, 5, `too many concurrent streams; wait for one to finish`)
      try {
        return await streamTool(req, res, caller)
      } finally {
        end()
      }
    }
    if (nsid === 'ai.languid.model.stream' && req.method === 'POST') {
      const end = limiter ? limiter.startStream(caller.did) : () => {}
      if (!end) return tooMany(res, 5, `too many model calls at once (at most ${limiter!.modelStreams}); try again shortly`)
      try {
        return await streamModel(req, res, send, caller)
      } finally {
        end()
      }
    }
    let input: any
    try {
      let result: unknown
      if (req.method === 'GET' && Object.hasOwn(queries, nsid)) {
        result = await queries[nsid]((input = Object.fromEntries(url.searchParams)), caller)
      } else if (req.method === 'POST' && Object.hasOwn(procedures, nsid)) {
        result = await procedures[nsid]((input = await readJson(req, MAX_BODY.owner)), caller)
      } else {
        return send(404, { error: 'MethodNotImplemented', message: `${req.method} ${nsid || url.pathname}` })
      }
      log(`${nsid} ${Date.now() - started}ms`)
      health.request(nsid, Date.now() - started)
      send(200, result ?? {})
    } catch (e: any) {
      if (e instanceof XrpcHttpError) return send(e.status, { error: e.error, message: e.message })
      log(`${nsid} failed: ${e?.stack ?? e}`)
      // Only the caller's own agent gets the report; the ops log gets every unexpected failure.
      const agents = reads.view().agents
      if (typeof input?.agent === 'string' && Object.hasOwn(agents, input.agent) && agents[input.agent]?.owner === caller.did) reportError(input.agent, 'service', e, { method: nsid })
      else ops.event(errorEvent('error', 'bug', e, { method: nsid }))
      send(500, { error: 'InternalServerError', message: e?.message ?? String(e) })
    }
  }

  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      if (res.headersSent || res.destroyed) return
      // After a refused body the rest of it is unread: close the connection rather than reuse it.
      res.writeHead(status, {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        ...(isHttps ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
        ...(status === 413 ? { connection: 'close' } : {}),
      })
      res.end(JSON.stringify(body))
    }
    try {
      await timeRequest(() => dispatch(req, res, send), req.method === 'GET' || req.method === 'HEAD')
    } catch (e: any) {
      if (res.headersSent || res.destroyed) return
      if (e?.code === 'ERR_INVALID_URL') {
        return send(400, { error: 'InvalidRequest', message: 'invalid request URL' })
      }
      if (e instanceof XrpcHttpError) {
        return send(e.status, { error: e.error, message: e.message })
      }
      log(`unhandled ${req.method} ${(req.url ?? '').replace(/([?&]t=)[^&]*/g, '$1…')}: ${e?.stack ?? e}`)
      const wantsHtml = !(req.url ?? '').startsWith('/xrpc/') && req.url !== '/stripe/webhook' && (req.headers.accept ?? '').includes('text/html')
      if (wantsHtml) {
        return writePage(req, res, simplePage(500, 'Something broke', '<p>Something broke on the service. Try again shortly.</p>'))
      }
      return send(500, { error: 'InternalServerError', message: 'internal server error' })
    }
  })

  return {
    server,
    tickWakeups,
    /** A message from someone other than an agent's owner (src/messaging.ts), as ai.languid.agent.message takes it. */
    deliverMessage: (sender: string, input: { agent: string; text: string; clientMessageId?: string }) => deliverMessage({ did: sender, via: 'test' }, input),
    /** The reply to a sender's message, as ai.languid.agent.getMessageReply gives it. */
    messageReply: (sender: string, input: { agent?: string; message?: string }) => messageReply(sender, input),
    /** Who besides the owner may message an agent, as Settings saves it. */
    setMessaging: async (agent: string, messaging: { who: 'me' | 'chosen' | 'follows' | 'anyone'; allow?: string[]; deny?: string[] }) => {
      const h = await store(agent, null)
      await withLock(h.entry.name, () => h.updateConfig({ messaging }))
    },
    /** Ask an agent's owner for more OAuth access, from server code (raiseScopeChange). Returns the Inbox request's URI. */
    raiseScopeChange: async (agent: string, owner: string, input: unknown, o?: { thread?: string; call?: { uri: string; cid: string } }) => raiseScopeChange(await store(agent, owner), input, o),
    /** The agents whose records are in memory now (tests). */
    loadedAgents: () => [...stores.keys()],
    /** An agent's threads kept as stubs now (tests). */
    stubbedThreads: (agent: string) => loadedStores.get(agent)?.stubbedThreads() ?? [],
    /** An agent's threads whose history before their latest summary is stubs (tests). */
    partlyStubbed: (agent: string) => [...(loadedStores.get(agent)?.partlyStubbed().keys() ?? [])],
    reconcileCompletions,
    listen: () => new Promise<http.Server>((resolve) => server.listen(opts.port, opts.host, () => {
      if (!opts.state) maybeProfileBoot(home(), log)
      if (!opts.state) log(servicesSummary())
      health.start()
      reconcileSandboxUsage()
      if (opts.sailReconcileMs !== false && (canInfer() || opts.sail)) {
        sailTimer = setInterval(() => { void reconcileCompletions() }, Math.max(1000, opts.sailReconcileMs ?? 60_000))
        sailTimer.unref()
        void reconcileCompletions()
      }
      if (opts.creditEmails !== false && comailConfig()) {
        creditEmailTimer = setInterval(() => { void checkCreditEmails() }, 5 * 60_000)
        creditEmailTimer.unref()
      }
      if (opts.approvalPollMs !== false) {
        approvalTimer = setInterval(() => { void pollApprovals() }, Math.max(500, opts.approvalPollMs ?? 3000))
        approvalTimer.unref()
      }
      if (opts.wakeups !== false) {
        wakeupTimer = setInterval(() => { void tickWakeups() }, Math.max(1000, opts.wakeups?.intervalMs ?? 30000))
        wakeupTimer.unref()
        void tickWakeups()
      }
      // Seal any secrets state.json still holds in plain text, now that there's a key (see secrets.ts).
      if (process.env.LANGUID_SECRET_KEY && !opts.state) saveState(loadState())
      if (opts.discord !== false) discord.startAll()
      if (opts.telegram !== false) void telegram.startAll()
      // After boot's busy first minute (host boot stalls): sockets open one at a time from then on.
      if (opts.colibriListen ?? !opts.state) setTimeout(() => colibriListener.start(), opts.colibriListen ? 0 : 45_000).unref()
      if (!opts.state) bskyListener.start()
      if (opts.ops) {
        ops.start()
        analytics.start()
        void analytics.seed()
        ops.event({ level: 'info', kind: 'boot', message: `started${process.env.FLY_MACHINE_ID ? ` on ${process.env.FLY_MACHINE_ID}` : ''}` })
        const prior = runMarker?.start(languidVersion())
        if (prior) ops.event({ level: 'error', kind: 'crash', message: uncleanExitMessage(prior) })
        // Temporary files of writes a stop cut off between writing and renaming (src/durable.ts).
        if (!opts.state) {
          const swept = sweepTempFiles(home(), { depth: 3 })
          if (swept) log(`removed ${swept} temporary file(s) a stop left behind`)
        }
        void ops.flush()
        // The smoke check deploys run (src/smoke.ts), against itself once boot's busy minute is over:
        // a page or long id that breaks after a deploy is an ops event even when nobody deployed by hand.
        if (!opts.state) {
          const t = setTimeout(() => {
            const addr = server.address()
            if (!addr || typeof addr === 'string') return
            void smoke(`http://127.0.0.1:${addr.port}`)
              .then((failures) => {
                if (failures.length) ops.event({ level: 'error', kind: 'boot', message: `self-check failed: ${failures.join('; ')}` })
              })
              .catch((e: unknown) => log(`self-check not run: ${e instanceof Error ? e.message : String(e)}`))
          }, BOOT_GRACE_MS)
          t.unref?.()
        }
        // Name what blocks the loop (src/stall-profile.ts), from after boot's own busy minute.
        if (!opts.state) {
          const t = setTimeout(() => {
            const profiler = new StallProfiler({ dir: home(), log, report: (message) => ops.event({ level: 'warn', kind: 'stall', message: `profile: ${message}` }) })
            profiler.start().catch((e) => log(`stall profile not started: ${e?.message ?? e}`))
          }, BOOT_GRACE_MS)
          t.unref?.()
        }
        // Void's leftover eval scratch spaces on comind.network (Cameron, 2026-12-10: "delete them please"), once.
        if (!opts.state) {
          // Tried after boot, then every 30 minutes until done: it waits for a sign-in that allows deleting spaces.
          const tryCleanup = () => void cleanupTrialSpaces('void-comind-network').catch((e) => log(`trial cleanup failed: ${e?.message ?? e}`))
          const t = setTimeout(tryCleanup, 2 * BOOT_GRACE_MS)
          t.unref?.()
          const every = setInterval(() => (reads.view().trialCleanupDone?.['void-comind-network'] ? clearInterval(every) : tryCleanup()), 30 * 60_000)
          every.unref?.()
        }
        if (reads.owner()) void backfillSignIns().catch((e) => log(`funnel: sign-in backfill failed: ${e?.message ?? e}`))
        // The ops agent and its Machines are the maintainer's tools for languid.ai; a self-hosted
        // install (selfhost/) doesn't get them, so nothing runs on its keys unasked.
        if (process.env.LANGUID_SELFHOST !== '1')
          void ensureOpsAgent()
            .then(ensureMaintainerMachines)
            .catch((e) => log(`ops agent not set up: ${e?.message ?? e}`))
      }
      // Every cut-off run resumes from its records: chats from their chat intents, Machine runs from
      // their open wakeups (the wakeup tick), tasks from the task list (threadDriver says which).
      void discoverChats().catch((e: any) => log(`chat recovery discovery failed: ${e?.message ?? e}`))
      resumeTasks()
      // Groups on: every agent (not a self agent) has an inbox for invites, so a group can invite any agent here.
      if (groupsEnabled().on && !opts.state) void groups.ensureInboxes(Object.values(reads.view().agents).filter((a) => !a.self).map((a) => ({ name: a.name, did: a.agent.did })))
      // Familiars became paid: once, every owner keeps the ones they have free (src/agent-tier.ts).
      if (stripeConfig() && !reads.view().familiarsFrom) changeBilling((s) => { if (grandfatherFamiliars(s)) log(`familiars: kept existing ones free for ${Object.values(s.owners ?? {}).filter((o) => o.freeFamiliars).length} owners`) })
      if (!opts.state) void privatizeFormerlyPublic().catch((e) => log(`privatizing old public records failed: ${e?.message ?? e}`))
      // The analytics projects' list, so agents of owners with one get the product_analytics tool.
      if (opts.ops) void projects.list('').catch((e: unknown) => log(`analytics: projects not read: ${e instanceof Error ? e.message : String(e)}`))
      if (opts.ops && opts.telemetry !== false) void followFeedbackDestination().catch((e) => log(`moving shared error reports to the feedback destination failed: ${e?.message ?? e}`))
      resolve(server)
    })),
    /**
     * A stop's first step: give the runs going (and eval runs) up to `ms` to finish on their own, so a
     * deploy cuts off as few as it can. Pages, sends and streams keep working meanwhile; Machine wakeups
     * wait for the next process. Runs waiting on the owner's approval don't hold it up: they resume
     * after the restart anyway. Returns how many were still going when it gave up.
     */
    drain: async (ms: number, poll = 250) => {
      threadState.draining = true
      const until = Date.now() + ms
      const evals = await import('./evals.ts')
      const busy = () =>
        runs.list().filter((r) => r.status === 'running' && !(runs.approvalsWaiting(r.id) > 0 && r.events.at(-1)?.type === 'approval')).length + machineRuns.size + evals.evalRunsGoing()
      let left = busy()
      if (left) log(`stopping: waiting up to ${Math.round(ms / 1000)}s for ${left} run(s) to finish`)
      while (left && Date.now() < until) {
        await new Promise((r) => setTimeout(r, poll))
        left = busy()
      }
      return left
    },
    /**
     * The service is stopping (a deploy, a restart): runs live in memory and end with it, so record
     * an error report for each one still going, saying why. Waits at most `ms` for the writes.
     */
    interruptRuns: async (reason: string, ms = 4000) => {
      threadState.shuttingDown = true
      runMarker?.clear()
      const going = runs.list().filter((r) => r.status === 'running')
      // Each run resumes from its records on the next boot. Messages the owner queued that the run
      // hadn't taken yet live only in memory: write them into their threads so they aren't lost.
      const queuedWrites = going.map(async (r) => {
        const q = queues.list(runKey(r.agent, r.thread))
        const h = loadedStores.get(r.agent)
        if (!q.length || !h) return
        for (const m of q) {
          const content = m.images.length ? [{ type: 'text' as const, text: m.text }, ...m.images.map((i) => ({ type: 'image' as const, data: i.data, mimeType: i.mimeType }))] : m.text
          await h.persistUser(r.thread, { role: 'user', content, timestamp: Date.now() }, m.from).catch((e: any) => log(`a message queued on ${r.agent}/${r.thread} was lost in the restart: ${e?.message ?? e}`))
        }
      })
      ops.event({ level: 'info', kind: 'boot', message: `stopping: ${reason}${going.length ? ` (${going.length} run(s) cut off)` : ''}` })
      // Eval runs don't resume (their trials spend credit): they're marked stopped rather than left running.
      const evalWrites = import('./evals.ts').then((evals) => evals.interruptEvalRuns(reason)).catch((e) => log(`eval runs not marked stopped: ${e?.message ?? e}`))
      const flushed = opts.ops ? Promise.all([ops.flush(), analytics.flush({ final: true }), projects.flushAll()]) : Promise.resolve()
      const writes = going.map((r) => {
        log(`run ${r.id} for ${r.agent} cut off: ${reason}`)
        const e = Object.assign(new Error(`a run on thread ${r.thread} was cut off: ${reason}`), { name: 'RunLost', stack: undefined })
        return opts.telemetry === false || !reads.agent(r.agent) ? Promise.resolve(undefined) : writeReport(r.agent, errorReport('run', e, { method: r.id.startsWith('wakeup:') ? 'wakeup' : 'ai.languid.agent.run' }))
      })
      await Promise.race([Promise.all([...writes, ...queuedWrites, flushed, evalWrites]), new Promise((r) => setTimeout(r, ms))])
      return going.length
    },
    /** The ops log (src/ops.ts), for the process's own crash handlers. */
    ops,
    close: async () => {
      threadState.closing = true
      // Charges and usage waiting for their batched write (owners.ts meterUpdate) go to disk first.
      try {
        flushMeterWrites()
      } catch (e: unknown) {
        log(`meter writes on close failed: ${e instanceof Error ? e.message : e}`)
      }
      if (chatRecoveryTimer) clearTimeout(chatRecoveryTimer)
      ops.stop()
      analytics.stop()
      health.stop()
      siteHost.close()
      if (wakeupTimer) clearInterval(wakeupTimer)
      if (approvalTimer) clearInterval(approvalTimer)
      if (sailTimer) clearInterval(sailTimer)
      if (creditEmailTimer) clearInterval(creditEmailTimer)
      wakeupAbort.abort()
      // A script waiting on the owner holds a worker thread; its question outlives the process.
      for (const h of loadedStores.values()) abandonScripts(h)
      discord.stopAll()
      colibriListener.stop()
      bskyListener.stop()
      await ticking
      await sailReconciling
      // Machine runs stop at the abort; their records say where to go on after a restart.
      await Promise.all([...machineRuns])
      workIndex.close()
      if (ownBook && book) {
        if (usageBook() === book) {
          useUsageBook(undefined)
          keepUsageOutOfState(false)
        }
        book.close()
      }
      await chatgpt.close()
      hub.close()
      if (volumeSweep) clearInterval(volumeSweep)
      limiter?.close()
      server.closeAllConnections()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
