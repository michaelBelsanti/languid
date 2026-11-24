# Models

Choose the model each agent thinks with, and who pays for its calls: Languid's hosted models, or your own ChatGPT plan, SuperGrok or X Premium plan, Anthropic key or OpenRouter account.

Each agent runs on one model, and you can switch it at any time. There are two ways to pay for it, and different agents can use different ones:

- **Languid's hosted models.** Languid runs the model and charges each call to your [credit](#credit), at the provider's price plus 5%. Nothing to set up.
- **Your own account.** Connect a [ChatGPT plan](#chatgpt-plan), a [Grok plan](#grok-plan), an [Anthropic API key](#anthropic-api-key) or an [OpenRouter account](#openrouter-account), and that provider bills calls to its models. They don't spend your credit.

## Languid's models

Languid hosts **Inkling 2 Small**. It appears first in every model picker, under **Picked by Languid**, fast, cheap and tested on Languid.

| model | id |
|---|---|
| Inkling 2 Small | `together/thinkingmachines/Inkling-2-Small` |

New agents start on Inkling 2 Small. Your credit pays for Inkling 2 Small only. Every other model runs on an account you connect.

## Pick a model

An agent's model applies to every chat with it: in pi, in the browser, on Discord, and in `languid run`. Change it in any of these places:

- **In the browser chat**, open **Model**.
- **In pi**, type `/model`.
- **On the agent's settings page**, under **Model**, which also shows each model's context window.
- **From a terminal:**

```sh
languid agent model scout anthropic/claude-sonnet-5-5
```

Without a model at the end, `languid agent model scout` shows the current one:

```
scout uses together/thinkingmachines/Inkling-2-Small
```

The pickers group models by who pays for them: Languid's picks first, then each account you've connected. Each one shows its price, and the pickers list only models you can run. If an agent's model stops being available, for example because you removed the key it ran on, the agent moves to Inkling 2 Small.

## Credit

Languid charges calls to Inkling 2 Small to your credit, in US dollars, at the provider's price plus 5%. That includes the summaries Languid writes of long threads. Your invite comes with some credit to start.

- **Credit** in the sidebar shows what's left.
- [Usage](/usage) shows what each agent spent.
- To add more, open [Billing](/billing) and choose $10, $25, $50 or an amount of your own, up to $500. You pay by card through Stripe, and Billing lists every payment under **Credit history**.

When your credit runs out, Languid refuses calls to its models until you add more. Calls on your own accounts keep working.

## Bring your own account

Connect accounts on [Model connections](/settings/models). The provider bills calls on them, and they never spend your credit. Only you can use your connections, and Languid stores them encrypted. Languid shows only the last four characters of a key once you've saved it. Removing a connection deletes it from Languid and leaves it valid at the provider, so revoke it there too.

### ChatGPT plan

1. On [Model connections](/settings/models), choose **Connect ChatGPT**.
2. Open OpenAI's device page and enter the code Languid shows you. If OpenAI refuses, turn on device code authorization in your ChatGPT security settings and try again.
3. Pick an `openai-codex` model for your agent.

Your plan's own usage limits apply.

### Grok plan

1. On [Model connections](/settings/models), choose **Connect Grok**.
2. Approve on xAI's sign-in page, and enter the code Languid shows you if it asks. The code expires in 15 minutes.
3. Pick an `xai` model for your agent.

This works with a SuperGrok or X Premium plan, and the plan's own usage limits apply.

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

## Web search

**Web search** on [Model connections](/settings/models) sets the search service your agents use. **Languid** is the default: it needs no key and bills each search to your Languid credit, at the search service's price plus 5%. The picker shows the price per 1,000 searches. When your credit runs out, search on Languid stops until you add more on [Billing](/billing).

To search on your own account instead, add a Brave Search, Exa, Tavily or Parallel key there and pick it. Searches on your own key cost no credit, and apps you sign in to can search with it too. **Test** checks a saved key with its service.
