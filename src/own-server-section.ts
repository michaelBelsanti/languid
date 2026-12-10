// The own-server rows at the end of Model connections' list (/settings/models#own-server): the owner's
// Anthropic-compatible model servers (custom-endpoints.ts), each a row whose edit form folds away
// under it, then a "Your own server" row whose Add opens the same form empty. Styles: MODELS_CSS.

import { DEFAULT_CONTEXT, DEFAULT_MAX_TOKENS, type EndpointView } from './custom-endpoints.ts'
import { tag } from './ui-kit.ts'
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
function serverForm(v: Values, o: { allowLocal: boolean; id?: string; hint?: string }): string {
  const p = o.id ? `own-${o.id}` : 'own'
  const bearer = v.auth === 'bearer'
  const field = (key: string, label: string, input: string, help = '') => `<div><label for="${p}-${key}">${label}</label>${input}${help ? `<p class="help">${help}</p>` : ''}</div>`
  return `<form method="post" action="/settings/models" class="k-form"><input type="hidden" name="action" value="${o.id ? 'custom-edit' : 'custom-save'}">` +
    (o.id ? `<input type="hidden" name="id" value="${esc(o.id)}">` : '') +
    `<label for="${p}-name">Name</label><input id="${p}-name" name="name" maxlength="60" placeholder="Home GPU" value="${esc(v.name)}" required>` +
    `<label for="${p}-url">Server address</label><input id="${p}-url" name="baseUrl" type="url" inputmode="url" spellcheck="false" placeholder="https://models.example.com" value="${esc(v.baseUrl)}" required>` +
    `<p class="help">Before /v1/messages${o.allowLocal ? '' : '. Public https:// only'}</p>` +
    `<label for="${p}-key">API key</label><input id="${p}-key" type="password" name="key" autocomplete="off" spellcheck="false"${o.id ? ` placeholder="Ends ${esc(o.hint ?? '')}"` : ' required'}>` +
    `<label for="${p}-auth">Send the key as</label><select id="${p}-auth" name="auth"><option value="x-api-key"${bearer ? '' : ' selected'}>x-api-key header (Anthropic’s way)</option><option value="bearer"${bearer ? ' selected' : ''}>Authorization: Bearer header</option></select>` +
    `<label for="${p}-models">Model ids</label><input id="${p}-models" name="models" spellcheck="false" placeholder="Every model at /v1/models" value="${esc(v.models)}">` +
    `<div class="pair">` +
    field('context', 'Context window (tokens)', `<input id="${p}-context" name="contextWindow" inputmode="numeric" placeholder="128000" value="${esc(v.contextWindow)}">`) +
    field('max', 'Longest reply (tokens)', `<input id="${p}-max" name="maxTokens" inputmode="numeric" placeholder="8192" value="${esc(v.maxTokens)}">`) +
    `</div>` +
    `<label class="check"><input type="checkbox" name="reasoning"${v.reasoning ? ' checked' : ''}> The models can think before they answer</label>` +
    `<label class="check"><input type="checkbox" name="images"${v.images ? ' checked' : ''}> The models can read images</label>` +
    `<button>${o.id ? 'Save changes' : 'Add server'}</button></form>`
}

const removeForm = (e: EndpointView) =>
  `<form method="post" action="/settings/models"><input type="hidden" name="action" value="custom-remove"><input type="hidden" name="id" value="${esc(e.id)}"><button class="k-quiet">Remove ${esc(e.name)}</button></form>`

/** The servers' rows and the add row, as <li>s for Model connections' one list. */
export function ownServerRows(o: { servers: EndpointView[]; allowLocal: boolean; error?: string; input?: URLSearchParams }): string {
  const servers = o.servers
  // An error belongs to the form it came from: one server's edit form, or the add form.
  const errorFor = o.error ? (o.input?.get('id') ?? '') : undefined
  const alert = `<p class="alert" role="alert">${esc(o.error ?? '')}</p>`
  let rows = ''
  for (const e of servers) {
    const failed = errorFor === e.id
    const count = e.models.length === 1 ? e.models[0].id : `${e.models.length} models`
    rows += `<li><details class="m-fold"${failed ? ' open' : ''}><summary class="k-row"><span class="k-main"><span class="k-title">${esc(e.name)}</span>` +
      `<span class="k-sub">${esc(e.baseUrl.replace(/^https?:\/\//, ''))} · ${esc(count)}</span></span><span class="k-do"><span class="m-quiet">Edit</span>${tag('Connected', 'on')}</span></summary>` +
      `<div class="m-body">${failed ? alert : ''}` +
      `<p class="models">${e.models.map((m) => `<code>${esc(`${e.provider}/${m.id}`)}</code>`).join(', ')} · key ending <code>${esc(e.hint)}</code></p>` +
      serverForm(failed && o.input ? typed(o.input) : valuesOf(e), { allowLocal: o.allowLocal, id: e.id, hint: e.hint }) +
      `<div class="acts">${removeForm(e)}</div></div></details></li>`
  }
  const addFailed = errorFor === '' || (errorFor !== undefined && !servers.some((e) => e.id === errorFor))
  rows += `<li id="own-server"><details class="m-fold"${addFailed ? ' open' : ''}><summary class="k-row"><span class="k-main"><span class="k-title">Your own server</span>` +
    `<span class="k-sub">Anthropic Messages API</span></span><span class="m-btn">Add</span></summary>` +
    `<div class="m-body">${addFailed ? alert : ''}${serverForm(addFailed && o.input ? typed(o.input) : EMPTY, { allowLocal: o.allowLocal })}</div></details></li>`
  return rows
}
