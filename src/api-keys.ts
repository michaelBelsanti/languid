/**
 * Settings → API keys: named, long-lived sign-in keys for the owner's own scripts. Each key is a CLI
 * session (State.sessions, no `kind`) with a `name`, so it works as an `Authorization: Bearer` key
 * wherever `languid login`'s key does. Only the key's hash is kept, as for every session; the key
 * itself is shown once, when it's created.
 */
import crypto from 'node:crypto'
import { hashToken } from './hub.ts'
import type { SessionEntry, State } from './state.ts'
import { COPY_INNER, DOCS_JS_HREF, esc, page, type Page } from './web.ts'

export const API_KEYS_JS_HREF = '/api-keys.js'
/** A key lasts a year; Settings → API keys shows when. */
export const API_KEY_TTL_MS = 365 * 24 * 60 * 60_000
export const MAX_API_KEYS = 20
export const API_KEY_NAME_MAX = 40

/** A key as Settings lists it: never the key, only its last four characters. */
export interface ApiKeyView {
  id: string
  name: string
  hint: string
  createdAt: string
  expiresAt: string
}

/** The id the page uses for a key: the start of its hash, which can't be turned back into the key. */
const idOf = (key: string) => key.slice(0, 16)

export function apiKeyName(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const name = input.trim()
  if (!name || name.length > API_KEY_NAME_MAX || /[\x00-\x1f\x7f]/u.test(name)) return undefined
  return name
}

export function listApiKeys(state: { readonly sessions?: Readonly<Record<string, Readonly<SessionEntry>>> }, did: string, now = Date.now()): ApiKeyView[] {
  return Object.entries(state.sessions ?? {})
    .filter(([, s]) => s.did === did && s.kind === undefined && s.name !== undefined && Date.parse(s.expiresAt) > now)
    .map(([key, s]) => ({ id: idOf(key), name: s.name!, hint: s.hint ?? '', createdAt: s.createdAt, expiresAt: s.expiresAt }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Add a key for `did` to `state` (the caller saves it). Returns the key, once, or why not. */
export function createApiKey(state: State, owner: { did: string; handle: string }, name: string, now = Date.now()): { key: string; view: ApiKeyView } | { error: string } {
  if (listApiKeys(state, owner.did, now).length >= MAX_API_KEYS) return { error: `You can have up to ${MAX_API_KEYS} API keys. Revoke one first.` }
  const key = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const entry: SessionEntry = {
    did: owner.did,
    handle: owner.handle,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + API_KEY_TTL_MS).toISOString(),
    name,
    hint: key.slice(-4),
  }
  const hash = hashToken(key)
  state.sessions = { ...state.sessions, [hash]: entry }
  return { key, view: { id: idOf(hash), name, hint: entry.hint!, createdAt: entry.createdAt, expiresAt: entry.expiresAt } }
}

/** Remove `did`'s key with this id from `state`. False when there's no such key. */
export function revokeApiKey(state: State, did: string, id: unknown): boolean {
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return false
  const hit = Object.entries(state.sessions ?? {}).find(([k, s]) => idOf(k) === id && s.did === did && s.kind === undefined && s.name !== undefined)
  if (!hit) return false
  delete state.sessions![hit[0]]
  return true
}

export function apiKeysPage(serviceUrl: string): Page {
  const sample = `curl ${serviceUrl}/xrpc/ai.languid.session.get \\\n  -H "Authorization: Bearer $LANGUID_API_KEY"`
  return page(
    200,
    'API keys · Languid',
    `<h1>API keys</h1><p class="lede">Use an API key to send your agents messages and use Languid’s services from your own code.</p>` +
      `<style>${ROWS_STYLE}</style><section id="api-keys"><h2>Your keys</h2>` +
      '<p class="muted">Anyone with a key can do almost anything you can in Languid, but it can’t make join codes, app passwords or more keys, or use admin methods. Give each script its own key, so you can revoke one without breaking the others. Keys last a year.</p>' +
      '<p role="status" data-status></p><p class="notice error" role="alert" data-error hidden></p>' +
      '<button type="button" class="small" data-retry hidden>Reload keys</button>' +
      '<ul class="rows" aria-label="API keys" data-list></ul>' +
      '<form method="post" autocomplete="off" hidden><div class="field"><label for="api-key-name">Name</label>' +
      `<input id="api-key-name" required maxlength="${API_KEY_NAME_MAX}" aria-describedby="api-key-name-help" autocomplete="off" placeholder="For example, Nightly report">` +
      `<button class="small">Create key</button></div><small class="muted" id="api-key-name-help">Name it after the script or server that uses it, in up to ${API_KEY_NAME_MAX} characters.</small></form>` +
      '<section class="notice" data-reveal hidden><h3 tabindex="-1">Your new API key</h3>' +
      '<p>Copy this key now. Languid shows it once.</p>' +
      `<div class="cmd"><pre><code></code></pre><button type="button" class="copy" aria-label="Copy key" hidden>${COPY_INNER}</button></div>` +
      '<button type="button" class="small" data-done>Done</button></section>' +
      '<noscript><p>Turn on JavaScript to manage API keys.</p></noscript></section>' +
      `<h2>Try your key</h2><p>Save the key in <code>LANGUID_API_KEY</code>, then run this. Languid answers with your account and the names of your agents.</p>` +
      `<div class="cmd"><pre><code>${esc(sample)}</code></pre><button type="button" class="copy" aria-label="Copy command" hidden>${COPY_INNER}</button></div>` +
      `<p class="muted"><a href="/docs/developer-api" target="_blank" rel="noopener">Developer API guide</a></p>` +
      `<script src="${API_KEYS_JS_HREF}" defer></script><script src="${DOCS_JS_HREF}" defer></script>`,
    { app: true, settings: true, script: 'only' },
  )
}

/** The key list: name and dates on the left, Revoke on the right, as Settings → App passwords lays out its rows. */
const ROWS_STYLE =
  '#api-keys .rows{list-style:none;padding:0;margin:.5rem 0}' +
  '#api-keys .rows li{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:center;justify-content:space-between}' +
  '#api-keys .rows li::before{content:none}#api-keys .rows li{text-indent:0;padding-left:0}' +
  '#api-keys .rows .what{flex:1 1 16rem;min-width:0}' +
  '#api-keys .rows .what small{display:block;color:var(--muted);font-size:var(--t-sm)}'

export const API_KEYS_JS = String.raw`(() => {
  const card = document.querySelector('#api-keys');
  if (!card) return;
  const endpoint = '/api/keys';
  const find = (selector) => card.querySelector(selector);
  const form = find('form');
  const input = find('form input');
  const create = find('form button');
  const list = find('[data-list]');
  const status = find('[data-status]');
  const error = find('[data-error]');
  const retry = find('[data-retry]');
  const reveal = find('[data-reveal]');
  const code = find('[data-reveal] code');
  let keys = [];
  let busy = false;
  let loaded = false;
  let pageVersion = 0;

  async function request(method, body) {
    const response = await fetch(endpoint, {
      method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof data.message === 'string' ? data.message : '');
    return data;
  }

  function setBusy(value) {
    busy = value;
    create.disabled = value || !loaded || !reveal.hidden;
    retry.disabled = value;
    for (const button of list.querySelectorAll('button')) button.disabled = value || !reveal.hidden;
  }
  function clearReveal() {
    code.textContent = '';
    reveal.hidden = true;
    setBusy(busy);
  }
  find('[data-done]').addEventListener('click', () => { clearReveal(); input.focus(); });
  // Clear the key before the browser can keep the page in its back/forward cache.
  window.addEventListener('pagehide', () => { pageVersion++; clearReveal(); });

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }
  const day = (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.valueOf()) ? 'unknown date' : date.toLocaleDateString(undefined, { dateStyle: 'medium' });
  };

  function render() {
    list.replaceChildren();
    for (const key of keys) {
      const row = document.createElement('li');
      const what = document.createElement('div');
      what.className = 'what';
      what.style.overflowWrap = 'anywhere';
      what.textContent = key.name;
      const when = document.createElement('small');
      when.textContent = (key.hint ? 'Ends in ' + key.hint + ' · ' : '') + 'Created ' + day(key.createdAt) + ' · Expires ' + day(key.expiresAt);
      what.append(when);
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'small';
      revoke.textContent = 'Revoke';
      revoke.setAttribute('aria-label', 'Revoke ' + key.name);
      revoke.addEventListener('click', async () => {
        if (busy || !reveal.hidden || !window.confirm('Revoke the key “' + key.name + '”? Scripts using it stop working right away.')) return;
        showError('');
        setBusy(true);
        try {
          await request('DELETE', { id: key.id });
          keys = keys.filter((k) => k.id !== key.id);
          render();
          status.textContent = keys.length ? 'Key revoked.' : 'Key revoked. You have no API keys.';
          input.focus();
        } catch {
          showError('Languid couldn’t revoke the key. Reload keys and try again.');
          retry.hidden = false;
        } finally { setBusy(false); }
      });
      row.append(what, revoke);
      list.append(row);
    }
  }

  async function load() {
    if (busy || !reveal.hidden) return;
    setBusy(true);
    showError('');
    status.textContent = 'Loading keys…';
    try {
      keys = (await request('GET')).keys;
      render();
      status.textContent = keys.length ? '' : 'You have no API keys yet.';
      loaded = true;
      retry.hidden = true;
    } catch {
      status.textContent = '';
      showError('Languid couldn’t load your keys.');
      retry.hidden = false;
    } finally { setBusy(false); }
  }
  retry.addEventListener('click', load);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (busy || !loaded || !reveal.hidden) return;
    if (!name || /[\x00-\x1f\x7f]/u.test(name)) {
      showError('Enter a name.');
      input.focus();
      return;
    }
    const version = pageVersion;
    showError('');
    setBusy(true);
    try {
      const created = await request('POST', { name });
      if (typeof created.key !== 'string' || !created.key) throw new Error('');
      if (version === pageVersion) {
        code.textContent = created.key;
        reveal.hidden = false;
        find('[data-reveal] h3').focus();
      }
      keys.unshift(created.view);
      render();
      status.textContent = 'Key created.';
      input.value = '';
    } catch (e) {
      showError((e && e.message) || 'Languid couldn’t create the key. Try again.');
    } finally { setBusy(false); }
  });
  form.hidden = false;
  load();
})();`
