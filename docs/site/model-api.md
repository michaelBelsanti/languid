# Run a model

Send a prompt to an open model and get its answer. The answer comes in the same request, or later at a lower price.

- **Price:** the provider's list price for that model and speed, plus 5%, from your [credit](models.md#pay-with-languid-credit). You're charged once, when the answer is done.
- **Privacy:** Languid doesn't keep your prompts or answers.
- **Sign-in:** your sign-in key, as on [Services](api.md#sign-in).

## Choose a speed

| `speed` | When the answer comes | Runs on | `model` is |
| --- | --- | --- | --- |
| `asap` (default) | In the same request | [Together](https://www.together.ai/pricing) | A Together model ID |
| `balanced` | Starts within 5 minutes | [Sail Research](https://docs.sailresearch.com/pricing) | A Sail model ID |
| `flex` | Starts within an hour, for the lowest price | [Sail Research](https://docs.sailresearch.com/pricing) | A Sail model ID |

## Get an answer right away

```http
POST /xrpc/ai.languid.model.complete
{"agent": "scout", "model": "deepseek-ai/DeepSeek-V4.1-Flash",
 "system": "Answer in one line.", "messages": [{"role": "user", "content": "Name a snail."}]}
```

With `asap`, the response has:

- `text`: the answer
- `usage`: the amount of text the model read and wrote
- `chargedUsd` and `chargedUsdMicros`: what you paid, in US dollars and in millionths of a dollar (a whole number)

## Get an answer later for less

1. Send the same request with `"speed": "balanced"` or `"speed": "flex"`. The response has an `id`.
2. Ask for the answer with that `id`:

   ```http
   GET /xrpc/ai.languid.model.getCompletion?id=<id>
   ```

3. Repeat step 2 while `status` is `queued` or `in_progress`. When it's `completed`, the answer is in `text`. The first response after it ends has what you paid in `chargedUsd` and `chargedUsdMicros`.

> Sail keeps the answer for 10 minutes after you first read it. Save it on your side.

### Charges and failed requests

- Languid also checks unfinished requests on its own, so it can charge before you ask. Then no response has the amount, and it shows on [Usage](/usage).
- A request that ends `failed`, `incomplete` or `cancelled` has no answer. `failed` and `incomplete` say why in `error`.

## If the model is busy or you send too many requests

- `503 ProviderBusy`: the model is busy at that speed. Try again, or pick a slower speed.
- `429 RateLimitExceeded`: you have too many requests running or waiting at once. Wait for one to finish.

Other errors are on [Services](api.md#error-codes).
