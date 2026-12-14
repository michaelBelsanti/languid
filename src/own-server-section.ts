// The own-server rows at the end of Model connections' list: the owner's Anthropic- or OpenAI-compatible model
// servers (custom-endpoints.ts), each a row whose Edit opens its page (/settings/models/own-server/<id>),
// then a "Your own server" row whose Add opens the same form empty (/settings/models/own-server).
// Styles: MODELS_CSS.

import { DEFAULT_CONTEXT, DEFAULT_MAX_TOKENS, type EndpointInput, type EndpointView, formatOf } from './custom-endpoints.ts'
import { connectionHead, MODELS_CSS } from './models-page.ts'
import { KIT_CSS, tag } from './ui-kit.ts'
import { esc } from './web.ts'

export const OWN_SERVER_PATH = '/settings/models/own-server'
/** Modal's own form: an OpenAI-format server on the owner's Modal account (custom-endpoints.ts, preset modal). */
export const MODAL_PATH = '/settings/models/modal'

/** A server's page: Modal's form for a Modal endpoint, else the own-server form. */
export const serverPath = (e: EndpointView) => `${e.preset === 'modal' ? MODAL_PATH : OWN_SERVER_PATH}/${encodeURIComponent(e.id)}`

/** What Modal's form shows. */
export type ModalValues = { name: string; baseUrl: string; proxyKey: string; models: string; reasoning: boolean; images: boolean }

export const modalValuesOf = (e: EndpointView): ModalValues => ({ name: e.name, baseUrl: e.baseUrl, proxyKey: e.proxyKey ?? '', models: e.models.map((m) => m.id).join(', '), reasoning: e.reasoning, images: e.images })

/** What the owner typed, from a form or a failed background save (no secrets in either). */
export function modalTyped(input: URLSearchParams | Omit<EndpointInput, 'key' | 'proxySecret'>): ModalValues {
  if (input instanceof URLSearchParams) {
    const g = (k: string) => input.get(k) ?? ''
    return { name: g('name'), baseUrl: g('baseUrl'), proxyKey: g('proxyKey'), models: g('models'), reasoning: g('reasoning') === 'on', images: g('images') === 'on' }
  }
  return { name: input.name ?? '', baseUrl: input.baseUrl ?? '', proxyKey: input.proxyKey ?? '', models: input.models ?? '', reasoning: !!input.reasoning, images: !!input.images }
}

/** The form's fields, for Settings and the welcome card alike (labels and placeholders only). */
export function modalFields(v: ModalValues, o: { id?: string; hint?: string; proxy?: boolean; autofocus?: boolean } = {}): string {
  const saved = (has: boolean | undefined, tail?: string) => (o.id ? (has ? `Saved${tail ? `, ends ${esc(tail)}` : ''}` : 'Optional') : 'Optional')
  return `<label for="modal-url">Endpoint URL</label><input id="modal-url" name="baseUrl" type="url" inputmode="url" spellcheck="false" placeholder="https://workspace--app.modal.run" value="${esc(v.baseUrl)}" required${o.autofocus ? ' autofocus' : ''}>` +
    `<label for="modal-key">API key</label><input id="modal-key" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="${saved(!!o.hint, o.hint)}">` +
    `<label for="modal-token">Proxy token ID</label><input id="modal-token" name="proxyKey" autocomplete="off" spellcheck="false" placeholder="wk-… (optional)" value="${esc(v.proxyKey)}">` +
    `<label for="modal-secret">Proxy token secret</label><input id="modal-secret" type="password" name="proxySecret" autocomplete="off" spellcheck="false" placeholder="${o.proxy ? 'Saved' : 'ws-… (optional)'}">` +
    `<label for="modal-models">Model IDs</label><input id="modal-models" name="models" spellcheck="false" placeholder="Every model at /v1/models" value="${esc(v.models)}">`
}

/** Modal's add form (no `id`) or one Modal endpoint's edit form. */
function modalForm(v: ModalValues, o: { id?: string; hint?: string; proxy?: boolean }): string {
  return `<form method="post" action="${MODAL_PATH}${o.id ? `/${esc(o.id)}` : ''}" class="k-form"><input type="hidden" name="action" value="${o.id ? 'modal-edit' : 'modal-save'}">` +
    (o.id ? `<input type="hidden" name="id" value="${esc(o.id)}"><label for="modal-name">Name</label><input id="modal-name" name="name" maxlength="60" value="${esc(v.name)}" required>` : '') +
    modalFields(v, { ...o, autofocus: !o.id }) +
    `<label class="check"><input type="checkbox" name="reasoning"${v.reasoning ? ' checked' : ''}> The models can think before they answer</label>` +
    `<label class="check"><input type="checkbox" name="images"${v.images ? ' checked' : ''}> The models can read images</label>` +
    `<div class="acts"><button class="k-primary">${o.id ? 'Save changes' : 'Connect'}</button><a href="/settings/models">Cancel</a></div></form>`
}

/** Modal's page while the check runs (the page looks again every 3 seconds): a cold start can take minutes. */
export function modalWaitingPage(title = 'Modal'): string {
  return KIT_CSS + MODELS_CSS + `<div class="m-page">` + connectionHead(title) + `<p class="models" role="status">Waiting for Modal</p></div>`
}

/** Modal's add page, or one Modal endpoint's page with Remove at the foot. */
export function modalPage(o: { server?: EndpointView; error?: string; values?: ModalValues } = {}): string {
  const e = o.server
  const v = o.values ?? (e ? modalValuesOf(e) : { name: '', baseUrl: '', proxyKey: '', models: '', reasoning: false, images: false })
  return KIT_CSS + MODELS_CSS + `<div class="m-page">` + connectionHead(e ? e.name : 'Modal') + alert(o.error) +
    (e ? `<p class="models">${e.models.map((m) => `<code>${esc(`${e.provider}/${m.id}`)}</code>`).join(', ')}</p>` : '') +
    modalForm(v, e ? { id: e.id, hint: e.hint, proxy: e.proxy } : {}) +
    (e ? `<form method="post" action="${MODAL_PATH}/${esc(e.id)}" class="m-remove"><input type="hidden" name="action" value="custom-remove"><input type="hidden" name="id" value="${esc(e.id)}"><button class="k-quiet">Remove ${esc(e.name)}</button></form>` : '') +
    `</div>`
}

/** What a form shows: what the owner just typed, after an error, or the saved server. */
export type Values = { name: string; baseUrl: string; format: string; auth: string; models: string; contextWindow: string; maxTokens: string; reasoning: boolean; images: boolean }

export function valuesOf(e: EndpointView): Values {
  return {
    name: e.name,
    baseUrl: e.baseUrl,
    format: formatOf(e),
    auth: e.auth,
    models: e.models.map((m) => m.id).join(', '),
    contextWindow: e.contextWindow === DEFAULT_CONTEXT ? '' : String(e.contextWindow),
    maxTokens: e.maxTokens === DEFAULT_MAX_TOKENS ? '' : String(e.maxTokens),
    reasoning: e.reasoning,
    images: e.images,
  }
}

export function typed(input: URLSearchParams): Values {
  const g = (k: string) => input.get(k) ?? ''
  return { name: g('name'), baseUrl: g('baseUrl'), format: g('format'), auth: g('auth'), models: g('models'), contextWindow: g('contextWindow'), maxTokens: g('maxTokens'), reasoning: g('reasoning') === 'on', images: g('images') === 'on' }
}

export const EMPTY: Values = { name: '', baseUrl: '', format: 'anthropic', auth: 'x-api-key', models: '', contextWindow: '', maxTokens: '', reasoning: false, images: false }

/** The add form (no `id`) or one server's edit form. */
function serverForm(v: Values, o: { id?: string; hint?: string }): string {
  const bearer = v.auth === 'bearer'
  const openai = v.format === 'openai'
  const field = (key: string, label: string, input: string) => `<div><label for="own-${key}">${label}</label>${input}</div>`
  return `<form method="post" action="${OWN_SERVER_PATH}${o.id ? `/${esc(o.id)}` : ''}" class="k-form"><input type="hidden" name="action" value="${o.id ? 'custom-edit' : 'custom-save'}">` +
    (o.id ? `<input type="hidden" name="id" value="${esc(o.id)}">` : '') +
    `<label for="own-name">Name</label><input id="own-name" name="name" maxlength="60" placeholder="Home GPU" value="${esc(v.name)}" required${o.id ? '' : ' autofocus'}>` +
    `<label for="own-url">Server address</label><input id="own-url" name="baseUrl" type="url" inputmode="url" spellcheck="false" placeholder="https://models.example.com" value="${esc(v.baseUrl)}" required>` +
    `<label for="own-format">API format</label><select id="own-format" name="format"><option value="anthropic"${openai ? '' : ' selected'}>Anthropic Messages (/v1/messages)</option><option value="openai"${openai ? ' selected' : ''}>OpenAI Chat Completions (/v1/chat/completions)</option></select>` +
    `<label for="own-key">API key</label><input id="own-key" type="password" name="key" autocomplete="off" spellcheck="false"${o.id ? ` placeholder="${o.hint ? `Ends ${esc(o.hint)}` : 'No key'}"` : ''}>` +
    `<label for="own-auth">Send the key as</label><select id="own-auth" name="auth"><option value="x-api-key"${bearer ? '' : ' selected'}>x-api-key header (Anthropic’s way)</option><option value="bearer"${bearer ? ' selected' : ''}>Authorization: Bearer header</option></select>` +
    `<label for="own-models">Model ids</label><input id="own-models" name="models" spellcheck="false" placeholder="Every model at /v1/models" value="${esc(v.models)}">` +
    `<div class="pair">` +
    field('context', 'Context window (tokens)', `<input id="own-context" name="contextWindow" inputmode="numeric" placeholder="128000" value="${esc(v.contextWindow)}">`) +
    field('max', 'Longest reply (tokens)', `<input id="own-max" name="maxTokens" inputmode="numeric" placeholder="8192" value="${esc(v.maxTokens)}">`) +
    `</div>` +
    `<label class="check"><input type="checkbox" name="reasoning"${v.reasoning ? ' checked' : ''}> The models can think before they answer</label>` +
    `<label class="check"><input type="checkbox" name="images"${v.images ? ' checked' : ''}> The models can read images</label>` +
    `<div class="acts"><button class="k-primary">${o.id ? 'Save changes' : 'Add server'}</button><a href="/settings/models">Cancel</a></div></form>`
}

const alert = (error?: string) => (error ? `<p class="alert" role="alert">${esc(error)}</p>` : '')

/** The page that adds a server: the empty form, or what the owner typed after an error. */
export function addServerPage(o: { error?: string; input?: URLSearchParams } = {}): string {
  return KIT_CSS + MODELS_CSS + `<div class="m-page">` + connectionHead('Your own server') + alert(o.error) +
    serverForm(o.input ? typed(o.input) : EMPTY, {}) + `</div>`
}

/** One server's page: its models and key, the edit form, and Remove at the foot. */
export function editServerPage(e: EndpointView, o: { error?: string; input?: URLSearchParams } = {}): string {
  return KIT_CSS + MODELS_CSS + `<div class="m-page">` + connectionHead(e.name) + alert(o.error) +
    `<p class="models">${e.models.map((m) => `<code>${esc(`${e.provider}/${m.id}`)}</code>`).join(', ')} · ${e.hint ? `key ending <code>${esc(e.hint)}</code>` : 'no key'}</p>` +
    serverForm(o.input ? typed(o.input) : valuesOf(e), { id: e.id, hint: e.hint }) +
    `<form method="post" action="${OWN_SERVER_PATH}/${esc(e.id)}" class="m-remove"><input type="hidden" name="action" value="custom-remove"><input type="hidden" name="id" value="${esc(e.id)}"><button class="k-quiet">Remove ${esc(e.name)}</button></form>` +
    `</div>`
}

/** The servers' rows and the add row, as <li>s for Model connections' one list. */
export function ownServerRows(servers: EndpointView[]): string {
  let rows = ''
  for (const e of servers) {
    const count = e.models.length === 1 ? e.models[0].id : `${e.models.length} models`
    rows += `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(e.name)}</span>` +
      `<span class="k-sub">${esc(e.baseUrl.replace(/^https?:\/\//, ''))}${e.preset === 'modal' ? ' · Modal' : formatOf(e) === 'openai' ? ' · OpenAI format' : ''} · ${esc(count)}</span></span>` +
      `<span class="k-do"><a class="k-quiet" href="${esc(serverPath(e))}">Edit</a>${tag('Connected', 'on')}</span></div></li>`
  }
  rows += `<li id="modal"><div class="k-row"><span class="k-main"><span class="k-title">Modal</span>` +
    `<span class="k-sub">Your endpoint</span></span><a class="k-btn" href="${MODAL_PATH}">Add</a></div></li>`
  rows += `<li id="own-server"><div class="k-row"><span class="k-main"><span class="k-title">Your own server</span>` +
    `<span class="k-sub">Anthropic or OpenAI API format</span></span><a class="k-btn" href="${OWN_SERVER_PATH}">Add</a></div></li>`
  return rows
}
