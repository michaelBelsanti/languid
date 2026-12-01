// Settings → Groups (/settings/groups): ask to join a group by its handle, the groups each agent is in
// with its role and what it can read and write, requests waiting with Withdraw, and one group's page
// (spaces, threads, credit cap, read everything, leave). Also the Inbox's invite cards.
// Built from the kit (src/ui-kit.ts); state is drawn with the shell and the asking icon, never colour.

import type { GroupSettings } from './groups-service.ts'
import { sortCards, type CardPointer, type CardState, type GroupPointer, type GroupSpace } from './groups.ts'
import { CHEVRON, KIT_CSS, notice, section } from './ui-kit.ts'
import { esc, ICON_GROUP, ICON_NEEDS_YOU, page, shellGlyph, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }
type AgentRef = { name: string; did: string; handle: string; displayName?: string }

/** One group of one agent, as Settings → Groups lists it. */
export interface GroupRow {
  agent: AgentRef
  group: GroupPointer
}

/** An invite waiting in an agent's inbox, as the Inbox shows it. */
export interface InviteCard {
  agent: AgentRef
  group: string
  handle: string
  displayName?: string
  /** The role the invite offers and the spaces it lets the agent read and write, when the host shows them before joining. */
  roles?: string[]
  spaces?: GroupSpace[]
  message?: string
  createdAt: string
}

const icon = (body: string, size = 20) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
/** An eye: the agent can read this space. */
export const ICON_EYE = icon('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.5"/>', 14)
/** A pen: the agent can write this space. */
export const ICON_PEN = icon('<path d="M4 20l1-4L16 5l3 3L8 19l-4 1z"/>', 14)

const CSS =
  '<style>' +
  '.g-row .k-av{border:0}.g-row .k-av svg{width:1.25rem;height:1.25rem;color:var(--fg)}' +
  '.g-row .k-title .k-badge,.g-badge{display:inline-flex;align-items:center;height:1.375rem;padding:0 var(--s-2);margin-left:var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);vertical-align:middle;white-space:nowrap}' +
  '.g-row .k-av .shell{width:1.25rem;height:1.25rem;stroke-width:3}.g-row .k-av .shell.idle{color:var(--faint)}' +
  '.g-chips{display:flex;flex-wrap:wrap;gap:var(--s-1) var(--s-2);margin:var(--s-2) 0 0}.g-chips .g-badge{margin:0;gap:.3rem;color:var(--ink2)}.g-chips svg{flex:none}' +
  '.g-join{display:flex;flex-wrap:wrap;gap:var(--s-2);max-width:46rem;margin:0 0 var(--s-6)}.g-join input{flex:1 1 14rem;min-width:0}.g-join select{flex:0 1 12rem;min-width:0}' +
  '.g-form{display:grid;gap:var(--s-3);max-width:46rem}.g-form .g-line{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-3)}' +
  '.g-form label{font-size:var(--t-sm);color:var(--ink2);min-width:7.5rem}.g-form .g-line input{flex:0 0 7rem;width:7rem;min-width:0}.g-form select{flex:0 1 14rem;min-width:0}.g-form .g-unit{font-size:var(--t-sm);color:var(--muted)}' +
  '.g-sw{display:grid;gap:var(--s-1);max-width:46rem;margin:0 0 var(--s-4)}.g-sw form{margin:0}.g-sw p{margin:0;font-size:var(--t-sm);color:var(--muted)}' +
  '.g-form button{justify-self:start}' +
  '.g-invite .q .g-badge{margin-left:var(--s-2)}.g-invite .said{margin:var(--s-2) 0 0;padding:var(--s-1) var(--s-3);border-left:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-sm)}' +
  '.g-invite .help{margin:var(--s-2) 0 var(--s-3);font-size:var(--t-sm);color:var(--muted)}.g-invite .buttons form{margin:0}' +
  '.g-threads .k-row .shell{flex:none;width:1.125rem;height:1.125rem;stroke-width:3}' +
  '</style>'

const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`
const label = (g: { displayName?: string; handle: string }) => g.displayName || g.handle
const agentLabel = (a: AgentRef) => a.displayName || a.name

/** "Reads events, docs · Writes events", from what the policy lets the agent's role do. */
export function spacesLine(spaces: GroupSpace[]): string {
  const reads = spaces.filter((s) => s.read).map((s) => s.name)
  const writes = spaces.filter((s) => s.write).map((s) => s.name)
  const parts = [reads.length ? `Reads ${reads.join(', ')}` : '', writes.length ? `Writes ${writes.join(', ')}` : ''].filter(Boolean)
  return parts.join(' · ') || 'Nothing shared yet'
}

/** The eye and pen chips for an invite or a group: an eye per space the agent reads, a pen per space it writes. */
export function spaceChips(spaces: GroupSpace[]): string {
  if (!spaces.length) return ''
  const chips = [...spaces.filter((s) => s.read).map((s) => `<span class="g-badge" title="Can read">${ICON_EYE}${esc(s.name)}</span>`), ...spaces.filter((s) => s.write).map((s) => `<span class="g-badge" title="Can write">${ICON_PEN}${esc(s.name)}</span>`)]
  return `<div class="g-chips">${chips.join('')}</div>`
}

const managePath = (agent: string, group: string) => `/settings/groups/${encodeURIComponent(agent)}/${encodeURIComponent(group)}`

/** Settings → Groups. */
export function groupsPage(v: { agents: AgentRef[]; rows: GroupRow[]; enabled?: string; notice?: Notice }): Page {
  const several = v.agents.length > 1
  const member = v.rows.filter((r) => r.group.status === 'member')
  const pending = v.rows.filter((r) => r.group.status === 'pending')
  const who = several ? 'your agents belong to' : v.agents[0] ? `${agentLabel(v.agents[0])} belongs to` : 'your agent belongs to'
  const join = v.enabled
    ? `<p class="k-tip">${esc(v.enabled)}</p>`
    : !v.agents.length
      ? `<p class="k-tip">Make an agent first, then add them to a group here.</p>`
      : `<form class="g-join" method="post" action="/settings/groups">${hidden('action', 'join')}` +
        (several ? `<select name="agent" aria-label="Agent">${v.agents.map((a) => `<option value="${esc(a.name)}">${esc(agentLabel(a))}</option>`).join('')}</select>` : hidden('agent', v.agents[0].name)) +
        `<input name="group" placeholder="Group handle, like rustmeetup.nyc" aria-label="Group handle" autocomplete="off" spellcheck="false" required>` +
        `<button class="k-primary">Ask to join</button></form>`
  const row = (r: GroupRow) =>
    `<li><a class="k-row g-row" href="${esc(managePath(r.agent.name, r.group.group))}"><span class="k-av">${ICON_GROUP}</span>` +
    `<span class="k-main"><span class="k-title">${esc(label(r.group))}${r.group.roles.filter((x) => x !== 'member').map((x) => `<span class="k-badge">${esc(x)}</span>`).join('') || (r.group.roles.length ? '<span class="k-badge">member</span>' : '')}</span>` +
    `<span class="k-sub">${several ? `${esc(agentLabel(r.agent))} · ` : ''}${esc(spacesLine(r.group.spaces))}</span></span>${CHEVRON}</a></li>`
  const pendingRow = (r: GroupRow) =>
    `<li><div class="k-row g-row"><span class="k-av">${ICON_NEEDS_YOU}</span>` +
    `<span class="k-main"><span class="k-title">${esc(label(r.group))}</span><span class="k-sub">${several ? `${esc(agentLabel(r.agent))} · ` : ''}Waiting for an admin to approve</span></span>` +
    `<form class="k-do" method="post" action="/settings/groups">${hidden('action', 'withdraw')}${hidden('agent', r.agent.name)}${hidden('group', r.group.group)}<button class="k-quiet">Withdraw</button></form></div></li>`
  return page(
    200,
    'Groups · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Groups</h1><p>Groups ${esc(who)}. Each group decides what ${several || !v.agents[0] ? 'your agents' : esc(agentLabel(v.agents[0]))} can read and write.</p></div></div>` +
      notice(v.notice) +
      join +
      section('Member of', member.length ? `<ul class="k-list">${member.map(row).join('')}</ul>` : `<p class="k-empty">No groups yet.</p>`) +
      (pending.length ? section('Waiting', `<ul class="k-list">${pending.map(pendingRow).join('')}</ul>`) : ''),
    { path: '/settings/groups', app: true, settings: true },
  )
}

const STATE_GLYPH: Record<CardState, 'waiting' | 'running' | 'done' | 'failed'> = { needsYou: 'waiting', working: 'running', done: 'done', failed: 'failed' }
const STATE_WORDS: Record<CardState, string> = { needsYou: 'Needs someone', working: 'Working', done: 'Done', failed: 'Failed' }

/** A group's threads, sorted by whom they wait on: Needs someone, Working, Done (and Failed). */
export function threadsList(cards: CardPointer[], agent: string, o: { requesterName?: (did: string) => string } = {}): string {
  if (!cards.length) return `<p class="k-empty">No threads yet. Mention the agent in the group to start one.</p>`
  const sorted = sortCards(cards)
  const groups = (['needsYou', 'working', 'done', 'failed'] as CardState[]).map((s) => [s, sorted.filter((c) => c.state === s)] as const).filter(([, cs]) => cs.length)
  return groups
    .map(
      ([state, cs]) =>
        section(
          STATE_WORDS[state],
          `<ul class="k-list g-threads">${cs
            .map(
              (c) =>
                `<li><a class="k-row" href="/agents/${encodeURIComponent(agent)}?thread=${encodeURIComponent(c.thread)}">${shellGlyph(STATE_GLYPH[c.state])}` +
                `<span class="k-main"><span class="k-title">${esc(titleOf(c))}</span><span class="k-sub">For ${esc(o.requesterName?.(c.requester) ?? c.requester)}</span></span>${CHEVRON}</a></li>`,
            )
            .join('')}</ul>`,
        ),
    )
    .join('')
}

/** Cards keep pointers only; the title lives on the thread, read by the caller when known. */
const titleOf = (c: CardPointer & { title?: string }) => c.title || 'Thread'

/** One group's page: what the agent can reach, its threads, the owner's settings, and Leave. */
export function groupPage(v: { agent: AgentRef; group: GroupPointer | undefined; settings?: GroupSettings; threads?: (CardPointer & { title?: string })[]; notice?: Notice }): Page {
  if (!v.group) {
    return page(404, 'Group · Languid', KIT_CSS + `<div class="k-head"><div><h1>Group</h1><p>${esc(agentLabel(v.agent))} isn’t in that group.</p></div></div><p><a href="/settings/groups">Back to Groups</a></p>`, { path: '/settings/groups', app: true, settings: true })
  }
  const g = v.group
  const s = v.settings
  const name = agentLabel(v.agent)
  const roles = g.roles.filter((x) => x !== 'member')
  const roleBadge = (roles.length ? roles : g.roles).map((r) => `<span class="g-badge">${esc(r)}</span>`).join('')
  const joined = g.joinedAt ? ` joined ${new Date(g.joinedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : ' is a member'
  const spaces = g.spaces.length
    ? `<ul class="k-list">${g.spaces
        .map((sp) => `<li><div class="k-row g-row"><span class="k-av">${sp.write ? ICON_PEN.replace(/14/g, '20') : ICON_EYE.replace(/14/g, '20')}</span><span class="k-main"><span class="k-title">${esc(sp.name)}${g.mainSpace === sp.uri ? '<span class="k-badge">main</span>' : ''}</span><span class="k-sub">${sp.write ? 'Read and write' : 'Read'}</span></span></div></li>`)
        .join('')}</ul>`
    : `<p class="k-empty">The group shares no space with ${esc(name)} yet.</p>`
  const readable = g.spaces.filter((sp) => sp.read)
  const on = s?.readEverything === true
  const everything =
    `<div class="g-sw"><form method="post" action="/settings/groups">${hidden('action', 'readEverything')}${hidden('agent', v.agent.name)}${hidden('group', g.group)}${hidden('value', on ? 'off' : 'on')}` +
    `<button type="submit" class="k-sw" role="switch" aria-checked="${on}"><span class="track"></span><span class="lbl">Read everything</span></button></form>` +
    `<p>${on ? `${esc(name)} reads every message in the main space.` : `${esc(name)} reads only messages that mention ${esc(name)}. Reading every message uses more credit.`}</p></div>`
  const form =
    `<form class="g-form" method="post" action="/settings/groups">${hidden('action', 'settings')}${hidden('agent', v.agent.name)}${hidden('group', g.group)}` +
    (readable.length > 1
      ? `<div class="g-line"><label for="g-main">Main space</label><select id="g-main" name="main">${readable.map((sp) => `<option value="${esc(sp.uri)}"${sp.uri === g.mainSpace ? ' selected' : ''}>${esc(sp.name)}</option>`).join('')}</select></div>`
      : '') +
    `<div class="g-line"><label for="g-cap">Daily credit cap</label><input id="g-cap" type="text" name="cap" inputmode="decimal" placeholder="No cap" value="${s?.dailyCapCents !== undefined ? esc((s.dailyCapCents / 100).toFixed(2)) : ''}"><span class="g-unit">dollars a day</span></div>` +
    `<button class="k-primary">Save</button></form>`
  return page(
    200,
    `${label(g)} · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="/settings/groups">Groups</a></p>` +
      `<div class="k-head"><div><h1>${esc(label(g))}</h1><p>${esc(name)}${esc(joined)} as${roleBadge}. An admin can change this role at any time.</p></div></div>` +
      notice(v.notice) +
      section('Spaces', spaces) +
      section('Threads', `<ul class="k-list"><li><a class="k-row g-row" href="${esc(threadsPath(v.agent.handle, g.group))}"><span class="k-av">${ICON_GROUP}</span><span class="k-main"><span class="k-title">Threads for this group</span><span class="k-sub">${esc(threadCount(v.threads ?? []))}</span></span>${CHEVRON}</a></li></ul>`) +
      section('Settings', `${everything}${form}<p class="k-tip">Runs this group starts use your credit. Every member can mention ${esc(name)}, and posts into the group ask you first unless ${esc(name)} is set to Allow all.</p>`) +
      `<div class="k-danger"><form method="post" action="/settings/groups">${hidden('action', 'leave')}${hidden('agent', v.agent.name)}${hidden('group', g.group)}<button class="k-quiet">Leave group</button></form></div>`,
    { path: '/settings/groups', app: true, settings: true },
  )
}

/** Where the owner sees one group's threads, in the app. */
export const threadsPath = (agentHandle: string, group: string) => `/agents/${encodeURIComponent(agentHandle)}/groups/${encodeURIComponent(group)}`

function threadCount(cards: CardPointer[]): string {
  const waiting = cards.filter((c) => c.state === 'needsYou').length
  const working = cards.filter((c) => c.state === 'working').length
  if (!cards.length) return 'None yet'
  return [waiting ? `${waiting} need someone` : '', working ? `${working} working` : '', `${cards.length} in all`].filter(Boolean).join(' · ')
}

/** One group's threads, in the app: sorted by whom they wait on. */
export function groupThreadsPage(v: { agent: AgentRef; group: GroupPointer; threads: (CardPointer & { title?: string })[]; names?: Record<string, string> }): Page {
  return page(
    200,
    `${label(v.group)} · Languid`,
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>${esc(label(v.group))}</h1><p>Threads ${esc(agentLabel(v.agent))} opened for this group.</p></div><div class="k-acts"><a class="k-btn" href="${esc(managePath(v.agent.name, v.group.group))}">Manage</a></div></div>` +
      threadsList(v.threads, v.agent.handle || v.agent.name, { requesterName: (d) => v.names?.[d] ?? d }),
    { path: threadsPath(v.agent.handle, v.group.group), app: true },
  )
}

/** Invite cards for the Inbox, as rows like its approvals: Join (the filled button) and Decline. */
export function inviteCards(invites: InviteCard[], o: { now: number }): string {
  if (!invites.length) return ''
  const ago = (iso: string) => {
    const s = Math.max(0, Math.round((o.now - Date.parse(iso)) / 1000))
    if (!Number.isFinite(s)) return ''
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)} min ago`
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`
    return `${Math.floor(s / 86400)} d ago`
  }
  return (
    CSS +
    `<ul class="inbox">` +
    invites
      .map((i) => {
        const name = agentLabel(i.agent)
        const role = (i.roles ?? []).filter((r) => r !== 'member')[0]
        const form = (action: 'join' | 'decline', text: string, cls: string) =>
          `<form method="post" action="/inbox/groups">${hidden('action', action)}${hidden('agent', i.agent.name)}${hidden('group', i.group)}<button class="${cls}">${text}</button></form>`
        return (
          `<li><div class="approval g-invite"><p class="need">${ICON_NEEDS_YOU}Invite</p>` +
          `<p class="where">${esc(name)} · <time datetime="${esc(i.createdAt)}">${esc(ago(i.createdAt))}</time></p>` +
          `<p class="q">${esc(label(i))} invited ${esc(name)} to join${role ? ` as<span class="g-badge">${esc(role)}</span>` : ''}</p>` +
          (i.message ? `<p class="said">${esc(i.message)}</p>` : '') +
          spaceChips(i.spaces ?? []) +
          `<p class="help">${esc(name)} will read these spaces when someone mentions ${esc(name)}. Runs use your credit.</p>` +
          `<div class="buttons">${form('join', 'Join', 'yes')}${form('decline', 'Decline', 'no')}</div></div></li>`
        )
      })
      .join('') +
    `</ul>`
  )
}
