# Speech and models API

Call Languid from your own scripts and servers to turn speech into text and to run models. Each call is billed to your credit and shows on Usage under the agent you name.

## Sign in

Send `Authorization: Bearer` with the token from `languid login`:

```sh
jq -r .server.token ~/.languid/state.json
```

Every call names one of your agents in `agent`. Any other name gets `404 AgentNotFound`.

## Speech to text

```http
POST /xrpc/ai.languid.voice.transcribe
{"agent": "scout", "audio": "<base64>", "mimeType": "audio/webm"}
```

You get `{"text": "..."}`. Send WebM, Ogg, MP4, MP3 or WAV, up to 8 MB. A minute costs $0.0015 plus 5%.

## Run a model

```http
POST /xrpc/ai.languid.model.complete
{"agent": "scout", "model": "deepseek-ai/DeepSeek-V4.1-Flash",
 "system": "Answer in one line.", "messages": [{"role": "user", "content": "Name a snail."}]}
```

Models run on [Together](https://www.together.ai/pricing) at Together's list price plus 5%. `model` is a Together model id. The answer comes back in the call, with `text`, `usage` and `chargedUsd`.

Languid doesn't store your prompts or answers.

## Errors

- `402 BudgetExhausted`: add credit on [Billing](/billing).
- `429 RateLimitExceeded`: wait for the seconds in `Retry-After`.
