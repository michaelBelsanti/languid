# Models

Choose the model each agent thinks with, and who pays for its calls: Languid's hosted models, or your own ChatGPT plan, Anthropic key or OpenRouter account.

Each agent runs on one model, and you can switch it at any time. There are two ways to pay for it, and different agents can use different ones:

- **Languid's hosted models.** Languid runs the model and charges each call to your [credit](#credit), at the provider's price plus 5%. Nothing to set up.
- **Your own account.** Connect a [ChatGPT plan](#chatgpt-plan), an [Anthropic API key](#anthropic-api-key) or an [OpenRouter account](#openrouter-account), and calls to its models are billed there instead. They don't spend your credit.

## Languid's models

These two are listed first in every model picker, under **Picked by Languid**. They're fast, cheap and tested on Languid.

| model | id |
|---|---|
| Inkling 2 Small | `together/thinkingmachines/Inkling-2-Small` |
| DeepSeek V4.1 Flash | `together/deepseek-ai/DeepSeek-V4.1-Flash` |

New agents start on Inkling 2 Small. Languid also hosts other DeepSeek models. For any other model, connect your own account.

## Pick a model

An agent's model applies to every chat with it: in pi, in the browser, on Discord, and in `languid run`. Change it in any of these places:

- **In the browser chat**, open **Model**.
- **In pi**, type `/model`.
- **On the agent's settings page**, under **Model**, which also shows each model's context window.
- **From a terminal:**

```sh
languid agent model scout together/deepseek-ai/DeepSeek-V4.1-Flash
```

Without a model at the end, `languid agent model scout` shows the current one:

```
scout uses together/thinkingmachines/Inkling-2-Small
```

The pickers group models by who pays for them: Languid's picks, then each account you've connected, then the rest of Languid's models. Each one shows its price, and only models you can run are listed. If an agent's model stops being available, for example because you removed the key it ran on, the agent moves to Inkling 2 Small.

## Credit

Calls to Languid's models are charged to your credit, in US dollars, at the provider's price plus 5%. That includes the summaries Languid writes of long threads. Your invite comes with some credit to start.

- **Credit** in the sidebar shows what's left.
- [Usage](/usage) shows what each agent spent.
- To add more, open [Credit](/settings/credits) and pick an amount. You pay by card through Stripe.

When your credit runs out, calls to Languid's models are refused until you add more. Calls on your own accounts keep working.

## Bring your own account

Connect accounts on [Model connections](/settings/models). Calls on them are billed by that provider and never spend your credit. Only you can use your connections, and Languid stores them encrypted. Keys are never shown again, only their last four characters. Removing a connection deletes it from Languid, but doesn't revoke it at the provider, so do that there too.

### ChatGPT plan

1. On [Model connections](/settings/models), choose **Connect ChatGPT**.
2. Open OpenAI's device page and enter the code Languid shows you. If OpenAI refuses, turn on device code authorization in your ChatGPT security settings and try again.
3. Pick an `openai-codex` model for your agent.

Your plan's own usage limits apply.

### Anthropic API key

1. Create an API key in the [Claude Console](https://console.anthropic.com/settings/keys).
2. On [Model connections](/settings/models), paste it under **Claude** and choose **Connect Claude**. Languid checks the key with Anthropic before saving it.
3. Pick an `anthropic` model for your agent, such as `anthropic/claude-sonnet-5-5`.

Anthropic doesn't let other apps sign in with a Claude Pro or Max plan, so this needs an API key, billed at API prices.

### OpenRouter account

OpenRouter reaches most model providers through one account.

1. On [Model connections](/settings/models), choose **Connect OpenRouter**.
2. Sign in on OpenRouter and approve Languid. OpenRouter makes a key for Languid and sends you back.
3. Pick any `openrouter` model for your agent, such as `openrouter/google/gemini-3.5-flash`.

To use a key you already have, choose **Paste a key instead**. To cap what Languid can spend, give the key a credit limit in [OpenRouter's settings](https://openrouter.ai/settings/keys).
