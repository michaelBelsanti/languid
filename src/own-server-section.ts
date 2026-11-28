// The "Your own server" section of Model connections (/settings/models#own-server): the owner's
// Anthropic-compatible model servers (custom-endpoints.ts), a form to edit each one, and a form to add one.

import { DEFAULT_CONTEXT, DEFAULT_MAX_TOKENS, type EndpointView } from './custom-endpoints.ts'
import { esc } from './web.ts'

/** What a form shows: what the owner just typed, after an error, or the saved server. */
type Values = { name: string; baseUrl: string; auth: string; models: string; contextWindow: string; maxTokens: string; reasoning: boolean; images: boolean }

function valuesOf(e: EndpointView): Values {
  return {
    name: e.name,
    baseUrl: e.baseUrl,
    auth: e.auth,
    models: e.models.map((m) => m.id).join(', '),
    contextWindow: e.contextWindow === DEFAULT_CONTEXT ? '' : String(e.contextWindow),
    maxTokens: e.maxTokens === DEFAULT_MAX_TOKENS ? '' : String(e.maxTokens),
    reasoning: e.reasoning,
    images: e.images,
  }
}

function typed(input: URLSearchParams): Values {
  const g = (k: string) => input.get(k) ?? ''
  return { name: g('name'), baseUrl: g('baseUrl'), auth: g('auth'), models: g('models'), contextWindow: g('contextWindow'), maxTokens: g('maxTokens'), reasoning: g('reasoning') === 'on', images: g('images') === 'on' }
}

const EMPTY: Values = { name: '', baseUrl: '', auth: 'x-api-key', models: '', contextWindow: '', maxTokens: '', reasoning: false, images: false }

/** The add form (no `id`) or one server's edit form. Ids are prefixed so several forms share a page. */
function serverForm(v: Values, o: { allowLocal: boolean; id?: string; hint?: string; error?: string }): string {
  const p = o.id ? `own-${o.id}` : 'own'
  const bearer = v.auth === 'bearer'
  return `<form method="post" action="/settings/models"><input type="hidden" name="action" value="${o.id ? 'custom-edit' : 'custom-save'}">` +
    (o.id ? `<input type="hidden" name="id" value="${esc(o.id)}">` : '') +
    (o.error ? `<p role="alert">${esc(o.error)}</p>` : '') +
    `<label for="${p}-name">Name</label><input id="${p}-name" name="name" maxlength="60" placeholder="Home GPU" value="${esc(v.name)}" required>` +
    `<label for="${p}-url">Server address</label><input id="${p}-url" name="baseUrl" type="url" inputmode="url" spellcheck="false" placeholder="https://models.example.com" value="${esc(v.baseUrl)}" required>` +
    `<p class="muted">The address before /v1/messages. ${o.allowLocal ? 'http:// and addresses on your own network work on this server.' : 'It must start with https:// and be reachable from the internet.'}</p>` +
    `<label for="${p}-key">API key</label><input id="${p}-key" type="password" name="key" autocomplete="off" spellcheck="false"${o.id ? '' : ' required'}>` +
    (o.id ? `<p class="muted">Leave this empty to keep the key ending ${esc(o.hint ?? '')}.</p>` : '') +
    `<label for="${p}-auth">Send the key as</label><select id="${p}-auth" name="auth"><option value="x-api-key"${bearer ? '' : ' selected'}>x-api-key header (Anthropic’s way)</option><option value="bearer"${bearer ? ' selected' : ''}>Authorization: Bearer header</option></select>` +
    `<label for="${p}-models">Model ids</label><input id="${p}-models" name="models" spellcheck="false" placeholder="my-model, my-model-large" value="${esc(v.models)}">` +
    `<p class="muted">Separate ids with commas. Leave this empty to use every model the server lists at /v1/models.</p>` +
    `<label for="${p}-context">Context window (tokens)</label><input id="${p}-context" name="contextWindow" inputmode="numeric" placeholder="200000" value="${esc(v.contextWindow)}">` +
    `<label for="${p}-max">Longest reply (tokens)</label><input id="${p}-max" name="maxTokens" inputmode="numeric" placeholder="8192" value="${esc(v.maxTokens)}">` +
    `<label class="check"><input type="checkbox" name="reasoning"${v.reasoning ? ' checked' : ''}> The models can think before they answer</label>` +
    `<label class="check"><input type="checkbox" name="images"${v.images ? ' checked' : ''}> The models can read images</label>` +
    `<p class="muted">Languid sends a short test message to the first model before saving.</p>` +
    `<p><button>${o.id ? 'Save changes' : 'Add server'}</button></p></form>`
}

export function ownServerSection(o: { servers: EndpointView[]; allowLocal: boolean; error?: string; input?: URLSearchParams }): string {
  const servers = o.servers
  // An error belongs to the form it came from: one server's edit form, or the add form.
  const errorFor = o.error ? (o.input?.get('id') ?? '') : undefined
  let mine = '<p>Connect a model server that speaks Anthropic’s Messages API, such as a model you host yourself or a gateway like LiteLLM. Whoever runs the server pays for its use, and it spends no Languid credit.</p>'
  for (const e of servers) {
    const failed = errorFor === e.id
    mine += `<h3>${esc(e.name)}</h3><p><code>${esc(e.baseUrl)}</code> · key ending <code>${esc(e.hint)}</code> · sent as ${e.auth === 'bearer' ? 'Authorization: Bearer' : 'x-api-key'}</p>` +
      `<p>Models: ${e.models.map((m) => `<code>${esc(`${e.provider}/${m.id}`)}</code>`).join(', ')}</p>` +
      `<details${failed ? ' open' : ''}><summary>Edit ${esc(e.name)}</summary>${serverForm(failed && o.input ? typed(o.input) : valuesOf(e), { allowLocal: o.allowLocal, id: e.id, hint: e.hint, ...(failed ? { error: o.error } : {}) })}</details>` +
      `<form method="post" action="/settings/models"><input type="hidden" name="action" value="custom-remove"><input type="hidden" name="id" value="${esc(e.id)}"><button>Remove ${esc(e.name)}</button></form>`
  }
  const addFailed = errorFor === '' || (errorFor !== undefined && !servers.some((e) => e.id === errorFor))
  mine += `<details${addFailed || !servers.length ? ' open' : ''}><summary>Add a server</summary>` +
    serverForm(addFailed && o.input ? typed(o.input) : EMPTY, { allowLocal: o.allowLocal, ...(addFailed ? { error: o.error } : {}) }) +
    '</details>'
  return mine
}
