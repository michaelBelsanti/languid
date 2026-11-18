# Inkling 2 Small on Modal

Our own copy of Inkling 2 Small (NVFP4, 594B MoE, 17B active), served by vLLM on Modal GPUs. While Languid points at it, the house Inkling 2 Small runs here instead of on Together, and calls to it are free to everyone: we pay for the GPUs by the hour, not the tokens.

- `download.py`: the weights (~394 GB) into the `inkling-weights` volume. Run once: `modal run --detach infra/modal/download.py`.
- `inkling.py`: the server, app `inkling`. One container (`B200:4`, TP4, 131k context), up to 256 requests at once. It scales to zero after 20 idle minutes.
- The API key lives in the Modal secret `inkling-api-key` and in `~/.config/languid/inkling-modal.key`.

Endpoint: `https://cpfiffer--inkling-serve.us-east.modal.run/v1` (OpenAI-compatible, model `thinkingmachines/Inkling-2-Small`).

## Languid

Two secrets on `languid-nimbus` switch it on, both in `~/.config/languid/hosted.env`:

```
LANGUID_INKLING_BASE_URL=https://cpfiffer--inkling-serve.us-east.modal.run/v1
LANGUID_INKLING_API_KEY=<the key>
```

The model keeps its id (`together/thinkingmachines/Inkling-2-Small`), so agents and the default model don't change. See `selfHostedInkling` and `flatRate` in `src/models.ts`.

## Before a demo: warm it

A cold start loads 394 GB onto the GPUs and takes several minutes. Wake it 15 minutes ahead:

```sh
curl -s https://cpfiffer--inkling-serve.us-east.modal.run/v1/models -H "Authorization: Bearer $(cat ~/.config/languid/inkling-modal.key)"
```

Or keep one container up for the whole demo (about $25/hour on B200:4), then set it back to 0 afterwards:

```sh
INKLING_MIN=1 MODAL_IMAGE_BUILDER_VERSION=2025.06 modal deploy infra/modal/inkling.py
```

## Stop the GPUs

```sh
modal app stop inkling
```

After a stop, run `MODAL_IMAGE_BUILDER_VERSION=2025.06 modal deploy infra/modal/inkling.py` before the next use.

## Back to Together

Remove both `LANGUID_INKLING_*` lines from `~/.config/languid/hosted.env`, then:

```sh
fly secrets unset LANGUID_INKLING_BASE_URL LANGUID_INKLING_API_KEY -a languid-nimbus
```

The host restarts, and Inkling goes back to Together at Together's prices.
