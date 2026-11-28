// The Web search section of the Model connections page (/settings/models): which search service the
// owner's agents use (Languid, on their credit, or one of their own keys), and the owner's own
// Brave Search, Exa, Tavily or Parallel keys. Plain forms posting to
// /settings/models. Pages carry only a key's last four characters.

import { notice, section } from './ui-kit.ts'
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

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const form = (action: string, inner: string, cls = '') => `<form method="post" action="${ACTION}"${cls ? ` class="${cls}"` : ''}>${hidden('action', action)}${inner}</form>`

/** The Web search sections, as kit rows (src/ui-kit.ts; the page adds KIT_CSS and MODELS_CSS). */
export function webSearchSection(s: SearchSettingsView): string {
  const price = (x: { id: string; priceUsd: number }) => (x.id !== 'languid' && s.own[x.id] ? 'Your key' : `$${(x.priceUsd * 1000).toFixed(2)} per 1,000 searches`)
  const choice = (x: { id: string; name: string; blurb: string; priceUsd: number }) =>
    `<li><label class="k-row"><input type="radio" name="provider" value="${esc(x.id)}"${x.id === s.selected ? ' checked' : ''}>` +
    `<span class="k-main"><span class="k-title">${esc(x.name)}</span>${x.blurb ? `<span class="k-sub">${esc(x.blurb)}</span>` : ''}</span><span class="k-meta">${esc(price(x))}</span></label></li>`
  const off = s.languidUnavailable
    ? `<li><label class="k-row off"><input type="radio" name="provider" value="languid" disabled><span class="k-main"><span class="k-title">Languid</span><span class="k-sub">Searching on Languid credit isn't set up on this server yet.</span></span><span class="k-meta">not available</span></label></li>`
    : ''
  const picker = s.providers.length
    ? form('search-provider', `<ul class="k-list">${off}${s.providers.map(choice).join('')}</ul><p class="m-save"><button>Save</button></p>`) +
      `<p class="k-tip">Your agents search with this. Languid bills each search to your credit; your own keys cost nothing.</p>`
    : (off ? `<ul class="k-list">${off}</ul>` : '') + `<p class="k-tip">Add a key below to turn on web search.</p>`
  const ownList = s.all.filter((x) => s.own[x.id])
  const addable = s.all.filter((x) => !s.own[x.id])
  const keyRows = ownList
    .map(
      (x) =>
        `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(x.name)}</span><span class="k-sub">Key ending <code>${esc(s.own[x.id]!.hint)}</code> · added ${esc(s.own[x.id]!.addedAt.slice(0, 10))}</span></span>` +
        `<span class="k-do">${form('search-key-remove', `${hidden('provider', x.id)}<button class="k-quiet">Remove</button>`)}${form('search-key-test', `${hidden('provider', x.id)}<button>Test</button>`)}</span></div></li>`,
    )
    .join('')
  const add = addable.length
    ? form(
        'search-key-add',
        `<select name="provider" aria-label="Search service">${addable.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>` +
          `<input type="password" name="key" autocomplete="off" spellcheck="false" required maxlength="500" aria-label="API key" placeholder="API key"><button>Add key</button>`,
        'k-inline m-addkey',
      )
    : ''
  const credit = s.creditOut
    ? `<p class="k-notice error" role="alert">Your Languid credit has run out, so your agents can't search. <a href="/billing">Add credit on Billing</a>, or add your own key below.</p>`
    : ''
  return `<div id="search">${section('Web search', notice(s.notice) + credit + picker)}</div>` +
    `<div id="search-keys">${section('Search keys', (keyRows ? `<ul class="k-list">${keyRows}</ul>` : '') + add + `<p class="k-tip">Your own key costs no Languid credit, and apps you sign in to can search with it too.</p>`)}</div>`
}
