// The "Your own server" section of Model connections (/settings/models#own-server): the owner's
// Anthropic-compatible model servers (custom-endpoints.ts) and the form that adds one.

import type { EndpointView } from './custom-endpoints.ts'
import { esc } from './web.ts'

export function ownServerSection(o: { servers: EndpointView[]; allowLocal: boolean; error?: string; input?: URLSearchParams }): string {
  const servers = o.servers
  const input = o.input ?? new URLSearchParams()
  const field = (name: string) => esc(input.get(name) ?? '')
  let mine = '<p>Connect a model server that speaks Anthropic’s Messages API, such as a model you host yourself or a gateway like LiteLLM. Whoever runs the server pays for its use, and it spends no Languid credit.</p>'
  if (o.error) mine += `<p role="alert">${esc(o.error)}</p>`
  for (const e of servers) {
    mine += `<h3>${esc(e.name)}</h3><p><code>${esc(e.baseUrl)}</code> · key ending <code>${esc(e.hint)}</code> · sent as ${e.auth === 'bearer' ? 'Authorization: Bearer' : 'x-api-key'}</p>` +
      `<p>Models: ${e.models.map((m) => `<code>${esc(`${e.provider}/${m.id}`)}</code>`).join(', ')}</p>` +
      `<form method="post" action="/settings/models"><input type="hidden" name="action" value="custom-remove"><input type="hidden" name="id" value="${esc(e.id)}"><button>Remove ${esc(e.name)}</button></form>`
  }
  mine += `<details${o.error || !servers.length ? ' open' : ''}><summary>Add a server</summary>` +
    `<form method="post" action="/settings/models"><input type="hidden" name="action" value="custom-save">` +
    `<label for="own-name">Name</label><input id="own-name" name="name" maxlength="60" placeholder="Home GPU" value="${field('name')}" required>` +
    `<label for="own-url">Server address</label><input id="own-url" name="baseUrl" type="url" inputmode="url" spellcheck="false" placeholder="https://models.example.com" value="${field('baseUrl')}" required>` +
    `<p class="muted">The address before /v1/messages. ${o.allowLocal ? 'http:// and addresses on your own network work on this server.' : 'It must start with https:// and be reachable from the internet.'}</p>` +
    `<label for="own-key">API key</label><input id="own-key" type="password" name="key" autocomplete="off" spellcheck="false" required>` +
    `<label for="own-auth">Send the key as</label><select id="own-auth" name="auth"><option value="x-api-key"${input.get('auth') === 'bearer' ? '' : ' selected'}>x-api-key header (Anthropic’s way)</option><option value="bearer"${input.get('auth') === 'bearer' ? ' selected' : ''}>Authorization: Bearer header</option></select>` +
    `<label for="own-models">Model ids</label><input id="own-models" name="models" spellcheck="false" placeholder="my-model, my-model-large" value="${field('models')}">` +
    `<p class="muted">Separate ids with commas. Leave this empty to use every model the server lists at /v1/models.</p>` +
    `<label for="own-context">Context window (tokens)</label><input id="own-context" name="contextWindow" inputmode="numeric" placeholder="200000" value="${field('contextWindow')}">` +
    `<label for="own-max">Longest reply (tokens)</label><input id="own-max" name="maxTokens" inputmode="numeric" placeholder="8192" value="${field('maxTokens')}">` +
    `<label class="check"><input type="checkbox" name="reasoning"${input.get('reasoning') === 'on' ? ' checked' : ''}> The models can think before they answer</label>` +
    `<label class="check"><input type="checkbox" name="images"${input.get('images') === 'on' ? ' checked' : ''}> The models can read images</label>` +
    `<p class="muted">Languid sends a short test message to the first model before saving.</p>` +
    `<p><button>Add server</button></p></form></details>`
  return mine
}
