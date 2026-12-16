# Models

Choose which AI model your agent runs on, and who pays for it. Each agent runs on one model at a time. You can switch whenever you like.

| who pays | price | setup |
|---|---|---|
| Your own account | The provider bills you | [Bring your own account](#bring-your-own-account) |
| Your own model server | You cover the server costs | [Connect a server](#connect-your-own-model-server) |
| Existing Languid [credit](#pay-with-languid-credit) | Provider's price plus 5% | None |

Before making your first agent, connect a plan, an API key or a model server. You can also [run Languid yourself](/docs/self-host). If you already have Languid credit, you can use the models below without connecting an account.

## Models Languid hosts

| model | price per million tokens (in / out / cached in) |
|---|---|
| Inkling 2 Small, `languid/inkling-2-small` | $0.315 / $1.05 / $0.0315 |
| GLM 5.4, `languid/glm-5.4` | $1.47 / $4.62 / $0.273 |

- New agents start on Inkling 2 Small: fast and cheap, good for most chat.
- GLM 5.4 is the larger model, for harder work: longer tool-using tasks, code and careful reasoning. It costs about five times as much.
- GLM 5.4 always thinks, so its reasoning levels are Low, High and Max. It reads text only.
- The model pickers list both first, under **Picked by Languid**.
- Your credit pays for these two only. Every other model runs on an account you connect.

## Fast and Slow

The model picker has a **Speed** row above **Reasoning**:

- **Fast · now**: the model starts right away.
- **Slow · within an hour**: the model waits for spare compute on [Sail](https://sailresearch.com), for less. The list narrows to the models that run slow, with their slow prices.

| model | Slow price per million tokens (in / out / cached in) |
|---|---|
| GLM 5.3, `sail/zai-org/GLM-5.3` | $0.42 / $1.89 / $0.084 |

Your credit pays for Slow at Sail's flexible price plus 5%. With your own [Sail key](#connect-a-sail-key), every Sail model runs slow at Sail's own price instead.

The speed is saved with the model: in a thread for that thread, on Home for new threads and your agent's [routines](routines.md#run-in-the-background-for-less). A slow reply shows **Waiting for compute** in the thread until it starts. After the first step, the rest of the reply follows within seconds. If Sail can't run it, Languid tries again, up to 3 times; then the reply fails, nothing is charged, and you can retry. A slow reply never switches to Fast on its own. Picking a model that can't run slow sets the speed to Fast. Tasks always run Fast.

## Change your agent's model

Your agent's model applies to every chat: the browser, pi, [Discord](discord.md), [Telegram](telegram.md) and `languid run`. Change it in any of these places:

- **Browser chat:** choose **+** in the message box, then **Model**. On Home it sets the model new threads start with. In a thread, it sets that thread's model.
- **pi:** type `/model`.
- **Settings:** [Settings → General → Model](/agent/settings?tab=general#model), which also shows each model's context window.
- **Terminal:** `languid agent model scout anthropic/claude-sonnet-5-5`. Leave off the model to see the current one. See [Commands](commands.md#manage-agents).

How hard the model thinks (its reasoning level) is saved with the model. In the browser, pick it under **Reasoning** in the Model menu. In pi, the thinking level shows beside the model. Changing it in pi saves it for the browser chat too.

The pickers group models by who pays, show each price, and list only models you can run.

If your agent's model stops being available, for example because you removed its key, your agent moves to Inkling 2 Small.

## Pay with Languid credit

Credit is money you add to your Languid account ahead of time. Using Languid's models costs the provider's price plus 5%, in US dollars. That includes the summaries Languid writes of [long threads](agents.md#what-happens-when-a-thread-gets-long). A new account starts with no credit. An invite link can come with some.

- **See what's left:** **Credit** in the account menu, at the foot of the rail.
- **See what spent it:** [Usage](/usage), also linked from Billing.
- **See past payments:** [Billing](/billing) lists them under **Payments**.

When your credit runs out, switch to a model on [your own account](#bring-your-own-account). Agents already using your accounts keep working.

### What spent your credit

[Usage](/usage) shows today or the last 7, 30 or 90 days:

- **What ran with nobody chatting:** how many times routines ran, and the requests and tokens they and summaries of quiet chats used, also on your own key. Work started from Discord or Telegram, by you or anyone who can message your agents, gets a line of its own.
- **What spent it:** chats, Discord and Telegram messages, tasks, each routine, the command line, apps, and the small requests Languid makes to a model for you: chat titles, summaries of long chats, ideas on Home, Auto's checks, voice messages and web search. Hover over a reason to see what it is.
- **By agent and by model:** how many requests each made, how much text went in and out, how much was reused at a lower price, and what you paid. Text is counted in tokens, the pieces of text a model reads and writes and charges by. Requests on your own key show **Your key** and cost no credit.
- **What cost most each day:** up to five pieces of work a day, in your time zone, with the agent, what started the work (a chat, a task or a routine), the model, tokens and cost. Each links to its thread and the agent's Runs, under **Threads**.
- **Cloud sandbox:** hours used this month. The sandbox, with its volume, is a monthly plan paid by card, and spends no credit.

#### Older requests and Other

Requests from before November 27, 2026 have no reason kept. For those, Usage takes chats, tasks and routines from your agents' history. It shows the rest as **Before Nov 27 (no reason kept)**. **Other** is for requests Languid couldn't give a reason, and should stay empty.

### Turn off work Languid does for you

In [Settings → Models](/settings/models#background), under **Work Languid does for you**, you can turn off:

- **Auto-title chats:** names for new chats, and once per agent for older chats with no name.
- **Summarize quiet chats:** summaries of long chats that have gone quiet. With this off, a long chat is summarized when you next write in it, so that message takes a little longer.
- **Ideas on Home:** the three ideas on Home for what to ask next, written once a day per agent when you open Home. With this off, Home shows the same general ideas every day.

## Bring your own account

Connect your own account with a model provider, such as your ChatGPT plan or an Anthropic API key. The provider bills you directly for what your agent uses, and that use spends no Languid credit. Connect accounts on [Model connections](/settings/models), or from a terminal. You can also connect [your own model server](#connect-your-own-model-server).

- Only you can use your connections.
- Languid stores them encrypted and shows only a key's last four characters.
- Removing a connection leaves the key valid at the provider. Revoke it there too.
- Add keys here, never in a chat. Your agent never sees API keys: Languid removes any key you paste into a message, and any key in a command's output, a web page or a tool result, before your agent sees it.

### Connect an account from a terminal

For example, `languid connect chatgpt` connects your ChatGPT plan. `languid connect` alone lists your connections.

- `languid connect chatgpt`, `grok`, `claude`, `openrouter`, `gemini` or `vertex` connects one.
- ChatGPT and Grok show a code to enter on the provider's page.
- The others ask for an API key. The key isn't shown as you paste it.
- In pi, `/connect` does the same, and so does `/login` in a Languid session.

pi's own sign-in, from `/login` outside a Languid session, stays on your computer, and your agent doesn't use it. Your agent reaches the model from Languid's servers, so your agent uses the connections you make here.

### Connect a ChatGPT plan

1. On [Model connections](/settings/models), choose **Connect** on the **ChatGPT** row.
2. Choose **Copy code and open OpenAI**, then paste the code on OpenAI's page. Model connections shows the plan as connected once you approve it.
3. Pick an `openai-codex` model for your agent.

Your plan's usage limits apply.

GPT-6.2 Sol and GPT-6.2 Astra also come in Fast and Ultrafast versions, such as `gpt-6.2-sol-ultrafast`, and GPT-6.3 Astra in a Fast version, `gpt-6.3-astra-fast` (OpenAI offers no Ultrafast for it). They answer faster and use up your plan's limits faster. Ultrafast needs a Pro plan.

#### If the ChatGPT sign-in fails

- If OpenAI shows an error while you connect, turn on device code authorization in your ChatGPT security settings.
- OpenAI can stop accepting your sign-in early, for example after you sign out of ChatGPT everywhere or change your plan. Languid then renews the sign-in and tries again.
- If that fails too, the error says so, and Model connections shows the sign-in as expired. Choose **Connect again** on the **ChatGPT** row, or run `/connect chatgpt` in pi.

### Connect a Grok plan

You need SuperGrok or X Premium.

1. On [Model connections](/settings/models), choose **Connect** on the **Grok** row.
2. Approve on xAI's sign-in page, and enter the code Languid shows if asked. The code expires in 15 minutes.
3. Pick an `xai` model for your agent.

Your plan's usage limits apply.

### Connect an Anthropic API key

An Anthropic API key makes Claude your agent's model, billed by Anthropic at API prices. A Claude plan can't be your agent's model: Anthropic lets a plan work only in Anthropic's own apps. To put your plan to work, your agent runs [Claude Code](claude-code.md) on your computer.

1. Create a key in the [Claude Console](https://console.anthropic.com/settings/keys).
2. On [Model connections](/settings/models#claude), choose **Connect** on the **Claude** row, paste the key and choose **Connect**. Languid checks the key with Anthropic before saving it.
3. Pick an `anthropic` model, such as `anthropic/claude-sonnet-5-5`.

### Connect a Gemini or Vertex AI key

A Gemini API key or Vertex AI key makes Gemini your agent's model, billed by Google. An Antigravity or Gemini CLI sign-in can't be your agent's model: Google lets those sign-ins work only in Google's own apps. To put your Antigravity plan to work, your agent runs [Antigravity](antigravity.md) on your computer.

**Gemini API key**

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey).
2. On [Model connections](/settings/models#gemini), choose **Connect** on the **Gemini** row, paste the key and choose **Connect**. Languid checks the key with Google before saving it.
3. Pick a `google` model, such as `google/gemini-3.5-flash`.

**Vertex AI key**

1. Create an API key for Vertex AI in your Google Cloud project's [credentials](https://console.cloud.google.com/apis/credentials), or sign up for Vertex AI express mode.
2. On [Model connections](/settings/models#vertex), choose **Connect** on the **Vertex AI** row, paste the key and choose **Connect**.
3. Pick a `google-vertex` model, such as `google-vertex/gemini-3.5-flash`.

### Connect a Sail key

A [Sail](https://sailresearch.com) key runs open models such as GLM 5.3, Kimi K3, DeepSeek V4 and Gemma 4, billed by Sail. On Fast, it runs right away at Sail's usual price; on [Slow](#fast-and-slow), at Sail's flexible price.

1. Create a key on [Sail](https://sailresearch.com).
2. On [Model connections](/settings/models#sail), choose **Connect** on the **Sail** row, paste the key and choose **Connect**. Languid checks the key with Sail before saving it.
3. Pick a `sail` model, such as `sail/zai-org/GLM-5.3`.

### Connect an OpenRouter account

One [OpenRouter](https://openrouter.ai) account reaches most model providers.

1. On [Model connections](/settings/models#openrouter), choose **Connect** on the **OpenRouter** row, then **Sign in with OpenRouter**.
2. Sign in on OpenRouter and approve Languid. OpenRouter makes a key for Languid and sends you back.
3. Pick an `openrouter` model, such as `openrouter/google/gemini-3.5-flash`.

- **Have a key already?** Paste it under **Sign in with OpenRouter** and choose **Connect**.
- **Cap spending:** give the key a credit limit in [OpenRouter's settings](https://openrouter.ai/settings/keys).
- **Not enough OpenRouter credit:** check [OpenRouter credits](https://openrouter.ai/settings/credits) and your key's limit. Languid credit can't pay for your OpenRouter key. Return to the thread and choose **Retry**, or choose **Switch model** first to use a different connection.

### Connect your own model server

Use this for a model you host yourself, a gateway such as LiteLLM, or a hosted service. The server must accept requests in one of two formats:

- **Anthropic Messages** (`POST /v1/messages`), or
- **OpenAI Chat Completions** (`POST /v1/chat/completions`), which Ollama, vLLM, LM Studio, llama.cpp's server, Together, Groq and co/core speak.

Whoever runs the server pays for what your agent uses there. It spends no Languid credit.

1. On [Model connections](/settings/models#own-server), choose **Add** on the **Your own server** row.
2. Fill in:
   - **Name:** what the model menus call the server, such as Home GPU.
   - **Server address:** the address before `/v1`, such as `https://models.example.com`. Pasting it with `/v1`, `/v1/messages` or `/v1/chat/completions` on the end works too.
   - **API format:** **Anthropic Messages** or **OpenAI Chat Completions**, whichever your server speaks.
   - **API key:** the key your server checks. An OpenAI-format server without a key, such as Ollama, can leave it empty.
   - **Send the key as:** the `x-api-key` header, as Anthropic does, or an `Authorization: Bearer` header. Pick the one your server reads. The OpenAI format always uses `Authorization: Bearer`.
   - **Model ids:** the ids your server accepts, separated by commas. Leave it empty if the server lists its models at `GET /v1/models`.
   - **Context window** and **Longest reply:** in tokens. They start at 128,000 and 8,192. A model your server lists with its own window (`context_length` or `max_model_len` in `GET /v1/models`) uses that, up to this setting.
   - **The models can think before they answer:** turn this on only if the server accepts Anthropic's `thinking` setting, or, for the OpenAI format, `reasoning_effort`.
   - **The models can read images:** turn this on if the models take images.
3. Choose **Add server**. Languid sends a short test message to the first model, and saves the server only if the server answers. If the test fails, the page shows your server's error. For the OpenAI format, the test message offers the model a tool, because agents need tools: a model that refuses tools fails here.
4. Pick one of the server's models in the chat's Model menu, under **Your own servers**.

To change a saved server, choose **Edit** on its row, change what you need and choose **Save changes**.

- Leave **API key** empty to keep the saved key.
- If you change the server's address, paste the key again. Languid sends a saved key only to the address it was saved for.
- Languid sends the test message again before saving.
- The server's models keep their ids, so threads using them carry on.

From a terminal, `languid connect server "Home GPU" --url https://models.example.com --models my-model` adds a server and asks for its key.

- Add `--format openai` for an OpenAI-format server. An address ending in `/chat/completions` picks it too.
- Add `--no-key` for a server without a key.
- Add `--bearer` to send the key as `Authorization: Bearer`.
- Add `--context`, `--max-tokens`, `--thinking` or `--images` as needed.
- The same command with a saved server's name changes it. Add `--new-key` to replace the key.
- `languid disconnect server "Home GPU"` removes it.

What Languid sends your server:

- Requests to `{address}/v1/messages` with streaming on, the `anthropic-version: 2023-06-01` header and your key, and no `anthropic-beta` header. A server that answers with one JSON reply instead of a stream works too.
- Your agent's tools as standard `tools`, with `tool_use` and `tool_result` blocks. If your server rejects `cache_control`, Languid sends the request again without it.

For the OpenAI format:

- Requests to `{address}/v1/chat/completions` with streaming on, `stream_options.include_usage`, `max_tokens`, and your key as `Authorization: Bearer` (no header without a key). The instructions go as a `system` message. Languid sends no `store`, `prompt_cache_key` or strict tools. A server that rejects `stream_options` gets the request again without it, and one that answers with one JSON reply instead of a stream works too.
- Your agent's tools as standard `tools`, with `tool_calls` and `tool` messages. Thinking comes back in `reasoning` or `reasoning_content`. Thinking written into the reply itself, in `<think>` tags or before a closing `</think>`, is kept as thinking once the reply ends; it shows as text while it streams.
- A server that sends no token counts works; Languid estimates the size of the conversation instead.

Some addresses for the OpenAI format:

| Server | Address |
| --- | --- |
| Ollama | `http://localhost:11434` (self-hosted Languid), or your tunnel's address |
| vLLM, LM Studio, llama.cpp | your server's address, such as `https://gpu.example.com` |
| Together | `https://api.together.xyz` |
| Groq | `https://api.groq.com/openai` |
| co/core | `https://cocore.dev` |

On languid.ai, the address must start with `https://` and reach a public internet address. A self-hosted Languid also reaches your tailnet, over `http://` too, and the hosts in `LANGUID_PRIVATE_HOSTS` ([Reach private and Tailscale services](/docs/self-host#reach-private-and-tailscale-services)).

### Connect a model on Modal

Use this for a model you serve on your own [Modal](https://modal.com) account with an OpenAI-compatible server, such as vLLM in Modal's [vLLM example](https://modal.com/docs/examples/vllm_inference). Modal bills you for the GPU. It spends no Languid credit.

1. On [Model connections](/settings/models#modal), choose **Add** on the **Modal** row. While you set up, you can also choose **Modal** on the welcome page.
2. Fill in:
   - **Endpoint URL:** your app's address, such as `https://your-workspace--vllm-inference-serve.modal.run`, with or without `/v1`.
   - **API key:** the key your server checks, such as vLLM's `--api-key`. Leave it empty if there is none.
   - **Proxy token ID** and **Proxy token secret:** only if your endpoint uses `requires_proxy_auth`. Make a proxy auth token in Modal's settings. Languid sends them as `Modal-Key` and `Modal-Secret`.
   - **Model IDs:** leave empty to use every model at `GET /v1/models`.
3. Choose **Connect**. Languid sends a test message, as it does for your own server. A cold start can take a few minutes, and the page waits for it.

The endpoint shows on Model connections with your other servers. Choose **Edit** to change it. Leave a key or the token secret empty to keep the saved one.

### Run a fine-tuned model from Tinker

[Tinker](https://tinker-docs.thinkingmachines.ai/) serves its base models and your fine-tuned checkpoints in the format of Anthropic's Messages API. So a checkpoint works as your own server. Tinker bills you, and no Languid credit is spent.

Inkling 2 Mini is free on Tinker. Its id `thinkingmachines/Inkling-2-Mini:peft:65536:free` costs nothing to train or sample, with a 65,536-token context window. Other base models cost money, so check Tinker's prices before you train or sample on one.

- **Server address:** `https://tinker.thinkingmachines.dev/services/tinker-prod/anthropic/api`
- **API key:** your Tinker key, sent as `x-api-key`.
- **Model ids:** each checkpoint's sampler path, such as `tinker://…:train:0/sampler_weights/000080`, or a base model such as `thinkingmachines/Inkling-2-Mini:peft:65536:free`. Leave it empty to add every checkpoint you have.
- **Context window:** each model's own, read from Tinker: the size its base model names (65,536 for Inkling 2 Mini's free id and its checkpoints; more on paid ones). Checkpoints trained after you add the server get theirs within a day.

The Model menu lists checkpoints under **Tuned models**, by run and step (`void-neutral-v0 · step 150`). Each checkpoint is offered only to the agent it was trained for:

- the agent its training run names, or
- the agent whose name starts the checkpoint's name (`void-…` is for void).

A checkpoint that names no agent is offered to all of them. Base models show by name, such as Inkling 2 Mini (free).

The Training page shows training runs and their checkpoints, with each checkpoint's scores beside your agent's current model. **Use** switches the agent only once the checkpoint does at least as well. [Evals](../evals.md#episodes-and-checkpoints) has the details.

`languid connect server Tinker --url https://tinker.thinkingmachines.dev/services/tinker-prod/anthropic/api --models tinker://…` prints each model as `custom-<id>/tinker://…`. To run an agent's eval cases on a checkpoint without changing the agent, pass that to `languid eval run <handle> --model custom-<id>/tinker://…`. The cases run on Languid's servers, which hold the key.

A checkpoint's first call can take a minute while Tinker loads it. Tinker says this endpoint is for testing and light use only.

### Train a character from a base model

Inkling 2 Mini Base (`thinkingmachines/Inkling-2-Mini-Base`) is a pretrained model, not a chat model: it continues text and has no assistant habits. Pick it under **Start from** on a new training run to train your agent's voice from its own history. Tinker bills for it ($0.75 per million tokens trained, $0.50 sampled, at Tinker's prices on 2026-12-11); there is no free id.

It writes plain text in a `System:`, `User:`, `Assistant:` format and can't call tools. So a run from it trains on what your agent said to people: the text of each post or message it sent, or its answer in your chat. What it did before answering, each tool call and its result, comes before the answer as a note, so the model learns to say it found something only when the finding is in front of it.

It was tried once on Tinker on 2026-12-12: one training step on three examples, then samples. Tinker samples its checkpoints through Completions (`/v1/completions`) and refuses them on Chat Completions ("Chat input is not supported for this model"), which is one more reason they can't run an agent here yet.

Its checkpoints can't run an agent yet. They show **Text only** on the run's page, with no **Evaluate** or **Use**, and the Model menu doesn't offer them.

### Train on your agent's own history

A new run on the Training page trains on **History** unless you pick **File**. Languid turns your agent's own threads into training examples. Each example holds the system prompt and tools your agent had, each message, and every tool call with its result, ending at your agent's reply. A computer running `languid train work` downloads the examples when it picks the run up.

**File** trains on a JSONL file on that computer.

Never in the examples:

- the moments Training scores checkpoints on: the newest 30% on each channel and everything after them, and every reply you rated 👍 or 👎 or corrected;
- moments you marked bad, replies aimed at the wrong post, replies that sent more than once, and turns where the model failed;
- Discord, whose terms don't allow training on its messages.

The run's page shows how many examples and threads went in and how many turns were held out. `languid train dataset <handle>` shows the same counts without starting a run.

### Check replies against your agent's own style

A style profile measures how your agent writes, from its past replies. Make one with a file of your agent's texts and some that aren't your agent's, such as the posts your agent answered:

```sh
languid train style fit <handle> --from texts.jsonl
```

Each line of the file is `{"text": "…"}` for your agent's texts, or `{"text": "…", "contrast": true}` for the others. Add `"at"` with the date it was written, and the profile follows how your agent's style changed month to month. A profile needs at least 100 of each.

Languid keeps the profile in your agent's private space, where only you can read it. Fitting it calls no model and costs nothing. It then appears in three places:

- `languid train style score <handle> <file>` checks texts against it: each text passes or fails, with a score from 0 to 1.
- An eval with a `styleCheck` grades what your agent posted in its style ([Evals for developers](../evals.md)).
- Each checkpoint on the Training page shows **In style**: the share of its replies that pass every style check. It never decides whether a checkpoint passes.

## Choose a web search service

Pick your agents' search service under [Web search](/settings/models#search) on Model connections.

| service | cost |
|---|---|
| **Languid** (default) | Your credit, at the service's price plus 5%. The picker shows the price per 1,000 searches. |
| Your own Brave Search, Exa, Tavily, Parallel or Kagi key | No credit. Apps you sign in to can search with your key too. |

- **Test** checks a saved key with its service.
- When Languid credit runs out, connect your own search key to keep searching.
