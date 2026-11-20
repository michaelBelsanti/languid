# Inkling response diagnostics

## Incident and boundary

The November 20 feedback investigation found a literal `<|end_message|>` in a stored assistant text and calls named `bash` whose arguments instead matched `read` or `feedback`. Languid does not rename these calls. pi-ai 1.5.2 takes the provider's OpenAI-compatible `delta.content` and `delta.tool_calls[].function.name` as supplied. A regression test now exercises this path from mocked HTTP SSE through the real adapter and Languid's strict-tools wrapper. It preserves quoted tokens and does not infer tool names from arguments. The declared `bash` schema rejects a read-shaped call before execution.

Inkling requests use strict function schemas: `strict: true`, every property required (optional properties nullable), and `additionalProperties: false`. Tests inspect the actual adapter payload. Strict mode is a provider capability, not a guarantee: previous synthetic Together probes accepted responses omitting required nullable fields. Strict request rejection also has an existing non-strict retry path.

The incident's serving route is not established. Synthetic live requests did not reproduce the reported text or wrong name. Do not claim an exact upstream parser defect or a completed behavior fix without boundary evidence. If raw SSE shows the same text or name/schema mismatch, the upstream issue is the serving stack emitting a control token as assistant content or emitting function arguments inconsistent with its selected function despite the advertised strict schema. The provider should enforce its schema and investigate its chat template/tool parser. Do not strip tokens globally or rename tools by argument shape.

## Capture without content logging

After deploying the diagnostic code, an operator may explicitly enable `LANGUID_PROVIDER_DIAGNOSTICS=1` on the process running agent model calls. It is off by default. No deployment or environment change is implied by adding this code.

For Inkling's OpenAI-completions requests passing through `strictModels`, the HTTP transport examines SSE before pi parses it. Each fully consumed SSE response writes one JSON `provider-sse` summary to stderr:

- Route: `together` for the two known Together API domains, `custom` otherwise. No endpoint is logged.
- HTTP status, offered/strict tool counts, and JSON event count.
- Number of literal `<|end_message|>` occurrences in content deltas, including split tokens. This is evidence only: quoted tokens count too.
- For each call: the zero-based index of its supplied name in the request's offered tools (`-1` if unknown), whether arguments fail to parse as an object, missing required-property count, and unexpected-property count when additional properties are forbidden. These are structural checks, not full schema validation. Compare the index with the offered tool snapshot; names are not logged.
- `truncated` when inspection bounds were exceeded. Such summaries are partial evidence.

No prompts, output text, argument keys or values, names, headers, errors, credentials, or raw SSE are logged. The inspector passes bytes through unchanged, retains bounded buffers (64 KiB per line/call, 64 calls and content tails), uses the caller's transport, and installs no global HTTP hook. Non-SSE responses are untouched. Cancelled/failed streams may have no final summary. Diagnostics are not an audit log or a repair mechanism.

## Mitigation and validation

Keep normal argument validation enabled. A call named `bash` without `command` must fail rather than run or be silently reinterpreted as another tool. If failures persist, choose a different model until the provider fixes the serving issue. Switching models and enabling production diagnostics are operator decisions.

Run:

```sh
node --test test/provider-diagnostics.test.ts test/strict-tools.test.ts test/thread-tools.test.ts test/discord.test.ts
npm run typecheck
```

The Discord schema fix remains covered by `thread-tools.test.ts`: offered schemas and execution schemas agree for Discord, non-Discord and no-bot reaches, and an explicit execution snapshot is honored.
