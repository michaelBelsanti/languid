import { esc } from './web.ts'

export const APP_PASSWORD_JS_HREF = '/agent-app-passwords.js'

export function appPasswordsCard(agent: string): string {
  const endpoint = `/api/agents/${encodeURIComponent(agent)}/app-passwords`
  return `<section class="card" id="app-passwords" data-endpoint="${esc(endpoint)}"><h2>App passwords</h2>` +
    '<p class="muted">Create an app password to sign in as your agent in another app. Use a different name for each app so you can revoke its access separately.</p>' +
    '<p role="status" data-status></p><p class="notice error" role="alert" data-error hidden></p>' +
    '<button type="button" class="small" data-retry hidden>Reload passwords</button>' +
    '<ul class="rows" aria-label="App passwords" data-list></ul>' +
    '<form method="post" autocomplete="off" hidden><div class="field"><label for="app-password-name">Name</label>' +
    '<input id="app-password-name" required maxlength="32" aria-describedby="app-password-name-help" autocomplete="off" placeholder="For example, Delvetown">' +
    '<button class="small">Create</button></div><small class="muted" id="app-password-name-help">Use up to 32 characters.</small></form>' +
    '<section class="notice" data-reveal hidden><h3 tabindex="-1">Your new app password</h3>' +
    '<p>Copy this password now. Languid shows it once.</p><p><code></code></p>' +
    '<button type="button" class="small" data-done>Done</button></section>' +
    '<noscript><p>Enable JavaScript to manage app passwords.</p></noscript>' +
    `<script src="${APP_PASSWORD_JS_HREF}" defer></script></section>`
}

export const APP_PASSWORD_JS = String.raw`(() => {
  const card = document.querySelector('#app-passwords');
  if (!card) return;
  const endpoint = card.dataset.endpoint;
  const find = (selector) => card.querySelector(selector);
  const form = find('form');
  const input = find('input');
  const create = find('form button');
  const list = find('[data-list]');
  const status = find('[data-status]');
  const error = find('[data-error]');
  const retry = find('[data-retry]');
  const reveal = find('[data-reveal]');
  const code = find('[data-reveal] code');
  let passwords = [];
  let busy = false;
  let loaded = false;
  let pageVersion = 0;

  // Do not display server error bodies: an upstream error might contain a credential.
  async function request(method, name) {
    const response = await fetch(endpoint, {
      method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(name === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }),
    });
    if (!response.ok) throw new Error('App password request failed');
    return response.json();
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
  // Clear the credential before the browser can retain the page in its back/forward cache.
  window.addEventListener('pagehide', () => { pageVersion++; clearReveal(); });

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function render() {
    list.replaceChildren();
    for (const { name, createdAt } of passwords) {
      const row = document.createElement('li');
      const what = document.createElement('div');
      what.className = 'what';
      what.style.overflowWrap = 'anywhere';
      what.textContent = name;
      const when = document.createElement('small');
      const time = document.createElement('time');
      const date = new Date(createdAt);
      time.dateTime = createdAt;
      time.textContent = Number.isNaN(date.valueOf()) ? 'Date unavailable' : date.toLocaleDateString(undefined, { dateStyle: 'medium' });
      when.append('Created ', time);
      what.append(when);
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'small';
      revoke.textContent = 'Revoke';
      revoke.setAttribute('aria-label', 'Revoke ' + name);
      revoke.addEventListener('click', async () => {
        if (busy || !reveal.hidden || !window.confirm('Revoke the app password “' + name + '”?')) return;
        showError('');
        setBusy(true);
        try {
          const result = await request('DELETE', name);
          if (result.ok !== true) throw new Error('App password request failed');
          passwords = passwords.filter((entry) => entry.name !== name);
          render();
          status.textContent = passwords.length ? 'Password revoked.' : 'Password revoked. No app passwords remain.';
          input.focus();
        } catch {
          showError('Languid couldn’t confirm the revocation. Reload passwords and try again.');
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
    status.textContent = 'Loading app passwords…';
    try {
      const result = await request('GET');
      passwords = result.passwords.map(({ name, createdAt }) => ({ name, createdAt }));
      render();
      status.textContent = passwords.length ? '' : 'No app passwords yet.';
      loaded = true;
      if (!retry.hidden) input.focus();
      retry.hidden = true;
    } catch {
      status.textContent = '';
      showError('Languid couldn’t load app passwords.');
      retry.hidden = false;
    } finally { setBusy(false); }
  }
  retry.addEventListener('click', load);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (busy || !loaded || !reveal.hidden) return;
    if (!name || /[\x00-\x1f\x7f]/u.test(name)) {
      showError('Enter a name with at least one character and no control characters.');
      input.focus();
      return;
    }
    const version = pageVersion;
    showError('');
    setBusy(true);
    try {
      const created = await request('POST', name);
      if (typeof created.password !== 'string' || !created.password) throw new Error('App password request failed');
      if (version === pageVersion) {
        code.textContent = created.password;
        reveal.hidden = false;
        find('[data-reveal] h3').focus();
      }
      passwords.unshift({ name: created.name, createdAt: created.createdAt });
      render();
      status.textContent = 'Password created.';
      input.value = '';
    } catch {
      loaded = false;
      showError('Languid couldn’t create the password. Reload passwords before you try again.');
      retry.hidden = false;
    } finally { setBusy(false); }
  });
  form.hidden = false;
  load();
})();`
