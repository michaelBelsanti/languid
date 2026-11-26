// The Web search section of the Model connections page (/settings/models): which search service the
// owner's agents use (Languid, on their credit, or one of their own keys), and the owner's own
// Brave Search, Exa, Tavily or Parallel keys. Plain forms posting to
// /settings/models. Pages carry only a key's last four characters.

import { esc } from './web.ts'

export interface SearchSettingsView {
  providers: { id: string; name: string; blurb: string; priceUsd: number }[]
  selected?: string
  /** The Languid option isn't set up on this server (no hosted key behind it). */
  languidUnavailable?: boolean
  /** They search on Languid and their credit has run out. */
  creditOut?: boolean
  /** Every provider, and whether this service has its key. */
  all: { id: string; name: string; hosted: boolean }[]
  /** The owner's own keys, by provider. */
  own: Partial<Record<string, { hint: string; addedAt: string }>>
  notice?: { text: string; error?: boolean }
}

export const SEARCH_ACTIONS = ['search-provider', 'search-key-add', 'search-key-test', 'search-key-remove']

const ACTION = '/settings/models'

const CSS =
  '<style>' +
  '#search .field{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.5rem 0}' +
  '#search .field select,#search .field input[type=password]{flex:1;min-width:12rem;width:auto;margin:0}' +
  '#search .choice{display:flex;gap:.6rem;align-items:flex-start;margin:.5rem 0;cursor:pointer;font-weight:400}' +
  '#search .choice input{flex:none;width:auto;margin:.3rem 0 0;accent-color:var(--green)}' +
  '#search .choice.off{cursor:default;color:var(--muted)}' +
  '#search .choice small{display:block;color:var(--muted)}' +
  '#search .muted{color:var(--muted)}' +
  '#search ul.keys{margin:.5rem 0;padding:0}' +
  '#search ul.keys li{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:.5rem;padding:.35rem 0;border-bottom:1px solid var(--line);text-indent:0}' +
  '#search ul.keys li::before{content:none}' +
  '#search ul.keys form{display:inline}' +
  '#search .notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}' +
  '#search .notice.error{border-color:#dc2626}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const form = (action: string, inner: string, cls = 'field') => `<form method="post" action="${ACTION}" class="${cls}">${hidden('action', action)}${inner}</form>`

export function webSearchSection(s: SearchSettingsView): string {
  const price = (x: { id: string; priceUsd: number }) => (x.id !== 'languid' && s.own[x.id] ? 'your key' : `$${(x.priceUsd * 1000).toFixed(2)} per 1,000 searches`)
  const off = s.languidUnavailable
    ? `<label class="choice off"><input type="radio" name="provider" value="languid" disabled><span>Languid <span class="muted">· not available</span><small>Searching on Languid credit isn't set up on this server yet.</small></span></label>`
    : ''
  const ownList = s.all.filter((x) => s.own[x.id])
  const addable = s.all.filter((x) => !s.own[x.id])
  const picker = s.providers.length
    ? form(
        'search-provider',
        `<div>${off}${s.providers
          .map(
            (x) =>
              `<label class="choice"><input type="radio" name="provider" value="${esc(x.id)}"${x.id === s.selected ? ' checked' : ''}><span>${esc(x.name)} <span class="muted">· ${price(x)}</span><small>${esc(x.blurb)}</small></span></label>`,
          )
          .join('')}<p><button>Save</button></p></div>`,
        '',
      ) + `<p class="muted">Your agents search with this. Languid bills each search to your credit; your own keys cost nothing.</p>`
    : `${off}<p class="muted">Add a key below to turn on web search.</p>`
  const keys =
    `<h3 id="search-keys">Your own keys</h3>` +
    `<p class="muted">Your own key costs no Languid credit, and apps you sign in to can search with it too.</p>` +
    (ownList.length
      ? `<ul class="keys">${ownList
          .map(
            (x) =>
              `<li><span>${esc(x.name)} <span class="muted">· ends ${esc(s.own[x.id]!.hint)} · added ${esc(s.own[x.id]!.addedAt.slice(0, 10))}</span></span><span>` +
              form('search-key-test', `${hidden('provider', x.id)}<button>Test</button>`, '') +
              ' ' +
              form('search-key-remove', `${hidden('provider', x.id)}<button class="k-quiet">Remove</button>`, '') +
              `</span></li>`,
          )
          .join('')}</ul>`
      : '') +
    (addable.length
      ? form(
          'search-key-add',
          `<select name="provider" aria-label="Search service">${addable.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>` +
            `<input type="password" name="key" autocomplete="off" spellcheck="false" required maxlength="500" aria-label="API key" placeholder="API key"><button>Add key</button>`,
        )
      : '')
  const credit = s.creditOut
    ? `<p class="notice error" role="alert">Your Languid credit has run out, so your agents can't search. <a href="/billing">Add credit on Billing</a>, or add your own key below.</p>`
    : ''
  const notice = s.notice ? `<p class="notice${s.notice.error ? ' error' : ''}" role="${s.notice.error ? 'alert' : 'status'}">${esc(s.notice.text)}</p>` : ''
  return `${CSS}<section id="search"><h2>Web search</h2>${notice}${credit}${picker}${keys}</section>`
}
