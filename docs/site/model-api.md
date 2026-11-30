# Run a model

Send a prompt to an open model and get its answer, either in the same request or later at a lower price.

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

With `asap`, the response has the answer in `text`, the amount of text the model read and wrote in `usage`, and what you paid in `chargedUsd` (US dollars) and `chargedUsdMicros` (millionths of a dollar, as a whole number).

## Get an answer later for less

1. Send the same request with `"speed": "balanced"` or `"speed": "flex"`. The response has an `id`.
2. Ask for the answer with that `id`:

   ```http
   GET /xrpc/ai.languid.model.getCompletion?id=<id>
   ```

3. Repeat step 2 while `status` is `queued` or `in_progress`. When it's `completed`, the answer is in `text`, and the first response after it ends has what you paid in `chargedUsd` and `chargedUsdMicros`. Languid also checks unfinished requests on its own, so it may charge before you ask; then no response has the amount, and it shows on [Usage](/usage). A request that ends `failed`, `incomplete` or `cancelled` doesn't finish; `failed` and `incomplete` say why in `error`.

> Sail keeps the answer for 10 minutes after you first read it. Save it on your side.

If the model is busy at that speed, you get `503 ProviderBusy`: try again, or pick a slower speed. If you have too many requests running or waiting at once, you get `429 RateLimitExceeded`: wait for one to finish. Other errors are on [Services](api.md#error-codes).
