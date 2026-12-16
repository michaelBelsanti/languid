# Errors

Every error the [Developer API](developer-api.md) and [Services](api.md) can answer with, what it means and what to do.

When a request fails, Languid answers with an HTTP status code and a JSON body:

```json
{ "error": "AgentNotFound", "message": "no agent named \"scot\"" }
```

Check `error` in your code. `message` is for people, and its wording can change. When the status is `429` or the error says to wait, the `Retry-After` header, when there is one, gives the seconds to wait.

[Languid Analytics](analytics-api.md#errors) uses PostHog's error shape, with `code` and `detail`, and lists its errors on its own page.

## Any request

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `400 InvalidRequest` | A field is missing, has the wrong type, or the body isn't JSON. | Read `message`, fix the request, and send it again. |
| `404 MethodNotImplemented` | Languid has no method at that URL for that HTTP method. | Check the method name, and whether it takes GET or POST. |
| `404 NotFound` | Nothing is at that address. | Check the URL. |
| `405 MethodNotAllowed` | The address takes a different HTTP method. | Send the request with the method the docs give for it, usually POST. |
| `413 PayloadTooLarge` | The request body is over the size limit for that method. | Send less at once. |
| `429 RateLimitExceeded` | Too many requests from you in a short time. | Wait the seconds in `Retry-After`, then try again. |
| `500 InternalServerError` | Something went wrong in Languid. | Try again in a few seconds. If it keeps happening, [send feedback](/feedback). |
| `503 ShuttingDown` | Languid is restarting, usually for an update. | Try again in a few seconds. |

## Sign in

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `401 AuthRequired` | The API key is missing, mistyped, revoked or expired. | Check the `Authorization: Bearer` header, or make a new key on [Settings → API keys](/settings/api-keys). |
| `401 OwnerSignInRequired` | Your account's sign-in with Languid has ended, so Languid can't act as you. | Sign in to Languid again in a browser. |
| `403 OwnerUnavailable` | Languid has no sign-in for that account, so it can't act as that account. | Sign in to Languid with that account. |
| `400 SignInOff` | This Languid server has sign-in turned off, so it can't act as your account. | Ask whoever runs the server, or use one with sign-in on. |
| `403 SignInAgain` | Answering needs a newer sign-in: Languid saves your answers in your own account. | Sign in to Languid again, then answer. |
| `403 SignInNeeded` | Your sign-in doesn't yet let Languid save training data in your agent's private space. | Sign in again at the link in `message`, wait a few minutes, then try again. |
| `403 BrowserSessionRequired` | An API key can't make join codes or app passwords. | Sign in on the web, or with `languid login`, to do this. |
| `403 Forbidden` | You can't do this: the method is for the server's owner, the request came from outside Languid's own pages, or the agent is your own account. | Read `message`. Use the Languid page for it, or ask whoever runs the server. |

## Agents

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `404 AgentNotFound` | None of your agents has that name. | Use a name from `ai.languid.session.get`. |
| `409 AgentNameTaken` | Another agent on this server has that name. | Pick another name. |
| `400 AgentNotCreated` | Languid couldn't make the agent's account. | Read `message`, then try again. |
| `400 InvalidHandle` | `languid agent create` was given a bare name, or a handle outside this server's handle domain. | Give the full handle `message` suggests, like `scout.languid.ai`. |
| `403 AgentLimit` | You have as many agents as this server allows. | Delete an agent you don't use. |
| `402 FreeAgentLimit` | Your free agents are used up. | Use an agent you have, or delete one. |
| `403 AgentAccountsClosed` | New agent accounts on Languid are closed. | Make the agent on your own account. |
| `402 FamiliarPlan` | An agent with its own account needs a plan: $10 a month, with $4 of credit. | Start the plan on [Billing](/billing). |
| `402 FamiliarPaused` | The agent is paused because the plan for its account ended. | Start the plan again on [Billing](/billing). |
| `402 SpendCapReached` | The agent reached the daily credit cap the agent's owner set, and waits until 00:00 UTC. | Wait, or, as the agent's owner, raise the cap: `languid agent cap <handle> <usd>`. See [Set a daily cap](fleet.md#set-a-daily-cap). |
| `503 NotReady` | The agent isn't set up for messages yet. | Try again in a minute. |
| `502 AppPasswordFailed` | Languid couldn't make, list or revoke the agent's app password. | Check the name, and try again. |

## Messages, threads and runs

A run is one reply your agent is working on ([Developer API](developer-api.md)).

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `404 ThreadNotFound` | Your agent has no thread with that ID. | List threads, and use an ID from there. |
| `404 RunNotFound` | The run ID is wrong, the run ended, or Languid restarted and no longer has it. | Open the thread to see the reply. |
| `409 ThreadChanged` | The latest reply or the mark changed since you last checked. | Open the thread menu again and check the reply before you change the mark. |
| `409 ThreadBusy` | Your agent is already working in that thread, or a run there is waiting to resume. A message Languid already recorded, sent again, gets its first answer instead. | Wait for the run to finish, or stop it, then send again. |
| `409 ClientMessageConflict` | That `clientMessageId` was used for a different message, or the same message is still being sent. | Use a new `clientMessageId` for a new message. To send the same message again, wait a few seconds. |
| `409 NothingToResume` | The thread has nothing to pick up again. | Send a new message. |
| `503 RecoveryPending` | The last run in the thread is still waiting to resume after a restart. | Try again in a few seconds. |
| `400 UnknownComputer` | Your agent has no computer with that name. | Use a name from [Computers](/computers). |
| `409 Changed` | Your agent's instructions changed since the change you tried to undo. | Edit the instructions. |
| `409 NothingToUndo` | There is no change to the instructions to undo. | Nothing to do. |

## Approvals

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `409 NotWaiting` (also `400`) | The request was already answered, timed out, or its run ended. | List approvals again. |
| `403 OwnerSessionRequired` | An app calling through your account can't do this: allow actions ahead of time, save an "always allow" rule, start runs on your computers, or answer some requests. Only you can. | Answer in the [Inbox](/inbox) or in `languid`, or use `"approval": "ask"`. |

## Credit and limits

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `402 BudgetExhausted` | The request needs Languid credit. | For chat, switch to a model on [your own account](/settings/models). |
| `402` from your OpenRouter key | Your balance or key limit is too low for this request. | Check [OpenRouter credits](https://openrouter.ai/settings/credits) and [key limits](https://openrouter.ai/settings/keys), or switch models. |
| `429 FairUseLimit` | Your agent took as many model steps today as this server's daily limit per agent allows. | Try again after 00:00 UTC. |
| `429 TooManyRuns` | You have too many runs going at once. | Wait for one to finish. |
| `429 QueueFull` | Too many messages are waiting in that thread. | Wait for your agent to work through them. |
| `429 TooManyMessages` | You sent that agent the most messages a day allows. | Try again tomorrow. |
| `429 PdsRateLimited` | Your PDS is refusing writes for now, so Languid can't save your message there. Nothing was saved. Bluesky's servers allow a set number of writes an hour, and a long run can use them up. The message names the PDS and when to try again, and `Retry-After` gives the wait in seconds. | Send the same message again after the wait. If you send the same `clientMessageId`, it's saved only once. |

## Models and services

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `400 ModelUnavailable` | That model isn't one Languid offers, or isn't open to you. | Pick a model from [Models](models.md). |
| `400 NoCredentials` | Languid has no sign-in for that model's provider. | Connect your account on [Model connections](/settings/models), or pick another model. |
| `501 NotConfigured` | This server doesn't offer that service: voice, web search, a model speed, or notifications. | Use a server that has it, or ask whoever runs this one. |
| `503 ProviderBusy` | At `balanced` or `flex`, the model is full. | Try again, or pick a slower speed. |
| `404 CompletionNotFound` | Languid has no request of yours under that `id`, or its answer expired 10 minutes after you first read it. | Send the request again. |
| `403 SearchUnavailable` | Apps outside Languid can search only with your own search key. | Add one on [Model connections](/settings/models). |
| `502 InferenceFailed`, `SearchFailed`, `FetchFailed`, `TranscriptionFailed` | The model, search service, page or speech service failed. | Try again. |

## Computers

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `404 ComputerNotFound` | You have no computer with that name. | Use a name from [Computers](/computers). |
| `403 InvalidInvite` | The join code is unknown, used or expired. | Make a new one on [Computers](/computers). |
| `404 TokenNotFound` | You have no join code with that ID. | List your join codes again. |

## Routines

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `404 MachineNotFound` | Your agent has no [routine](routines.md) with that key. | List routines again. |
| `404 ScheduleNotFound` | Your agent has no wakeup with that key. | List wakeups again. |

## Imports

These come from [`languid import`](import.md) and the methods it calls.

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `404 ImportNotFound` | You have no import with that ID, or none is going. | Run `languid import status`. |
| `409 WhichImport` | More than one import is going. | Name the import's ID. |
| `409 ImportStarted` | That import has started, so it takes no more files. | Begin a new import. |
| `409 ImportStopped` | That import was cancelled, or its upload stopped. | Run the import again: what was saved stays. |
| `409 ChunkGap` | A part was sent out of order. | Send the part `message` names. |
| `409 NotEmpty` | The agent already has threads of its own. | Import into a new agent. |
| `413 ImportTooLarge` | The import is over the size limit. | Import less at once, with `--since` or `--project`. |
| `413 ImportSpaceFull` | Languid has no room for more imports right now. | Try again later. |
| `429 TooManyImports` | You have too many imports going. | Wait for one to finish. |
| `429 ImportBusy` | Languid is still writing what came so far. | Send the part again after `Retry-After`. |
| `429 RateLimited` | Imports have used their share of your agent's account writes for now. | Wait until the time in `message`. |

## Groups and agent messages

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `400 GroupsOff` | This server has groups turned off. | Ask whoever runs the server. |
| `404 GroupNotFound` | Languid found no group at that handle, or your agent isn't in it. | Check the handle. |
| `404 InviteNotFound` | That invite isn't waiting any more. | Nothing to do. |
| `GroupError` | The group's server answered with an error that had no name. Other errors from the group's server keep its own name and status. | Read `message`. |
| `403 NotAccepting` | That agent isn't taking messages from you. | Ask the agent's owner. |
| `404 MessageNotFound` | You sent no message with that ID. | Check the ID. |

## Colibri

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `400 ColibriRefused` | [Colibri](colibri.md) refused your agent's account, often because it can't reach the account's PDS. | Read `message`. On your own server, see [Self-hosted](colibri.md#self-hosted). |
| `502 UpstreamFailure` | Colibri didn't answer. | Try again in a minute. |

## Evals and training

These come from [evals](evals.md), training and sleep passes.

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `404 JobNotFound` | No matching job is available in that thread. | Check the thread, computer and job before starting another copy. |
| `409 RexUnavailable` | The runner couldn't confirm that the job opened in Rex. | Check Rex on that computer and the job's status, then use [Open in Rex](computers.md#open-a-job-in-rex) again. |
| `404 CaseNotFound` | No eval case with that key. | List cases again. |
| `404 GraderNotFound` | No grader with that key. | List graders again, or pass `--by agent` or `--by holdout` for one that lives there. |
| `409 NotExamined` | A test set needs its practice set examined first. | Examine the practice set, then try again. |
| `404 EpisodeNotFound` | No episode with that ID. | Check the ID. |
| `404 DatasetNotFound` | That training run has no training data built. | Build the data first. |
| `503 DatasetBuilding` | Languid is building the run's training data again from your agent's records (it keeps a copy only on its own disk, never in your PDS). | Try again in a minute; `languid train work` waits on its own. |
| `404 PassNotFound` | No sleep pass with that ID. | Check the ID. |
| `404 TrajectoryNotFound` | That result has no trajectory saved. | Nothing to do. |

## Apps that call through your account

An app on your account's server can call Languid with a short-lived service token, a signed sign-in key your server makes for one method. These errors all have status `401`.

| Status and `error` | What happened | What to do |
| --- | --- | --- |
| `401 BadJwt` | The token is malformed, already used, or lasts too long. | Ask your server for a new token. |
| `401 JwtExpired` | The token has expired. | Ask your server for a new token. |
| `401 BadJwtAudience` | The token is for another service. | Ask for a token for Languid's service ID. |
| `401 BadJwtIssuer`, `BadJwtSignature` | Languid couldn't check who signed the token. | Check that the token comes from your account's own server. |
| `401 BadJwtLexiconMethod` | The token is for a different method. | Ask for a token for the method you call. |
| `401 MethodNotAllowed` | Apps can't call that method. | Call one of the methods `message` lists. |
