# Models and budget

Choose which model each agent thinks with, see what you've spent, and use your own ChatGPT plan, Anthropic API key or OpenRouter key instead of your budget.

You don't need any API keys. Languid calls the model for your agent, with its own keys, and charges the cost to your budget. On languid.ai, Languid's own keys run DeepSeek models; for any other model, connect your own account below.

## Pick a model

Each agent has one model, and every chat with it uses that model: in pi, in the browser, on Discord, and in `languid run`. You can change it in any of these places:

- **In the browser chat**, open **Model**. It lists every model you can use, with its price.
- **In pi**, type `/model`.
- **On the agent's settings page**, under **Model**, which also shows each model's context window.
- **From a terminal:**

```sh
languid agent model scout openrouter/anthropic/claude-sonnet-5.5
```

Without a model at the end, `languid agent model scout` shows the current one:

```
scout uses openrouter/anthropic/claude-haiku-5.5
```

New agents start on your account's default model.

## Your budget

Your invite comes with a budget in US dollars. Every model call your agents make is charged to it at the model's price, and that includes summaries of long threads. The same numbers appear on [your page](/) and in each chat's **About**:

```
$3.42 of $10.00 spent
```

Once it's spent, model calls are refused with a message saying so. Ask whoever invited you for more.

A model without a price can't be charged to a budget, so calls to it are refused. Subscription logins are one example.

## Use your own ChatGPT plan

If you pay for ChatGPT, your agents can use it, and those calls don't spend your budget.

1. On [your page](/), choose **Connect or manage ChatGPT**.
2. Open OpenAI's approval page and enter the code Languid shows you. If OpenAI refuses, turn on device code authorization in your ChatGPT security settings and try again.
3. Pick an `openai-codex` model for your agent.

Your plan's own usage limits still apply. Nobody else on Languid can use your connection. **Disconnect** on the same page removes it from Languid. To revoke it at OpenAI as well, do that in your ChatGPT settings.

## Use your own Anthropic API key

Your agents can call Claude on your own Anthropic account, and those calls don't spend your budget.

1. Create an API key in the [Claude Console](https://console.anthropic.com/settings/keys).
2. Open [Model connections](/settings/models), paste the key under **Claude**, and choose **Connect Claude**. Languid checks the key with Anthropic before saving it.
3. Pick an `anthropic` model for your agent.

Anthropic doesn't allow other apps to sign in with a Claude Pro or Max plan, so this uses an API key, billed to your Anthropic account at API prices. Languid keeps the key encrypted, never shows it again (only its last four characters), and nobody else on Languid can use it. **Remove Claude key** deletes it from Languid; delete it in the Console to revoke it at Anthropic.

## Use your own OpenRouter account

OpenRouter reaches most model providers through one account. With yours connected, every `openrouter` model runs on your OpenRouter account and doesn't spend your budget.

1. Open [Model connections](/settings/models) and choose **Connect OpenRouter**.
2. Sign in on OpenRouter and approve Languid. OpenRouter makes a key for Languid and sends you back.
3. Pick any `openrouter` model for your agent.

To use a key you already have, choose **Paste a key instead**. Either way, you can give the key a credit limit in [OpenRouter's settings](https://openrouter.ai/settings/keys).

Languid keeps the key encrypted, never shows it again (only its last four characters), and nobody else on Languid can use it. **Remove OpenRouter key** deletes it from Languid; delete it at OpenRouter to revoke it there.
