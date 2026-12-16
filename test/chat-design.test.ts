import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ago, agentGear, APP_RAIL, agentSwitch, appRail, chatPage, feedbackHtml, NAV_JS, page as appPage, SETTINGS_NAV, settingsNav, STYLE_CSS, STYLE_HREF, type ChatView } from '../src/web.ts'

/** A page as the browser styles it: the shared stylesheet it links (src/static-css.ts), in its place. */
const styled = (body: unknown) => String(body).replace(`<link rel="stylesheet" href="${STYLE_HREF}">`, () => `<style>${STYLE_CSS}</style>`)

const view: ChatView = {
  agent: 'scout', handle: 'scout.test', model: 'test/model', models: [],
  computers: [], threads: [], items: [], hidden: 0,
}

test('feedback icons inherit theme-aware button colors without extra dimming', () => {
  const html = styled(chatPage(view).body)
  assert.match(html, /\.feedback>button\{[^}]*color:var\(--muted\)/)
  assert.match(html, /\.feedback svg\{[^}]*color:inherit;fill:none;stroke:currentColor/)
  assert.doesNotMatch(html, /#log>\.feedback\{[^}]*opacity:/)
  assert.match(html, /\.feedback>button\[aria-pressed=true\]\{color:var\(--fg\)/)
})

test('a new thread opens on one greeting: who the agent is, and nothing else', () => {
  const html = styled(chatPage({
    ...view, computers: [{ name: 'clipper', online: true }, { name: 'attic', online: false }], budget: { budgetUsd: 5, spentUsd: 1.5 },
  }).body)
  assert.match(html, /<section class="empty" aria-label="New thread"><h2>scout<\/h2><p class="handle">scout\.test<\/p><\/section>/)
  assert.doesNotMatch(html, /Memory carries over|Asks before|class="facts"/)
  // The sidebar doesn't count computers; the composer's computer pill and Settings show them.
  assert.doesNotMatch(html, /1 of 2|class="meta on"/)
  // The top bar keeps to the thread: the agent's pages and Docs are in the sidebar.
  assert.doesNotMatch(html, /class="tb-nav"/)
  assert.doesNotMatch(html, /class="m on"/)
  // The greeting takes the heading's place, so the name and memory line aren't said twice.
  assert.doesNotMatch(html, /class="agent-heading"/)
  assert.doesNotMatch(html, /About this space/)
  // No phone-only copy of the threads: the drawer has them, and the gear menu is gone (the agent's page has its tabs).
  assert.doesNotMatch(html, /class="thread-nav"|class="chat-meta"/)
  assert.match(html, /href="\/agents\/scout\?new"/)
  assert.match(html, /placeholder="Message scout"/)
  assert.doesNotMatch(html, /class="aura"/)
})

test('an agent with a display name is called by it, with its handle under it', () => {
  const html = styled(chatPage({ ...view, displayName: 'Scout <3' }).body)
  assert.match(html, /<h2>Scout &#60;3<\/h2><p class="handle">scout\.test<\/p>/)
  assert.match(html, /<div class="crumb"><!--languid:app-agent--><button type="button" class="crumb-btn"/, 'the server puts the agent switcher before the thread')
  assert.match(html, /placeholder="Message Scout &#60;3"/)
  assert.match(html, /<title>Scout &#60;3 · Languid<\/title>/)
})

test('with no computer there is nothing to allow: no permissions pill, and no mention of one', () => {
  const html = styled(chatPage(view).body)
  assert.doesNotMatch(html, /id="approval"/)
  assert.doesNotMatch(html, /Allow all/)
})

test('with a computer, the composer has a permissions pill that starts at Ask first', () => {
  const html = styled(chatPage({ ...view, computers: [{ name: 'box', online: true }] }).body)
  assert.match(html, /<button type="button" role="menuitem" class="row" id="approval" [^>]*data-value="ask"[^>]*>.*?<b>Permissions<\/b><span>Ask first<\/span>/)
  assert.match(html, /<div class="menu" id="approval-menu" role="listbox" aria-label="Permissions" hidden>/)
  assert.match(html, /data-value="ask" data-label="Ask first" aria-selected="true"/)
  assert.match(html, /data-value="allow" data-label="Allow all" aria-selected="false"/)
})

test('a thread with messages is named in the header: agent / thread opens its menu, then ⌘K Threads, details and New thread', () => {
  const html = styled(chatPage({ ...view, thread: 't', items: [{ role: 'user', text: 'hi', at: '2026-11-14T00:00:00Z' }] }).body)
  assert.match(html, /<header class="rt-head"><label[^>]+aria-label="Menu"[^>]*>[^]*?<\/label><div class="crumb"><!--languid:app-agent--><button type="button" class="crumb-btn" id="thread-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="thread-menu"><span class="title-edit" data-thread="t" data-name="Thread">Thread<\/span>/)
  // Send feedback: the megaphone beside search on a computer, and the thread menu's last item on a phone.
  assert.match(html, /<div class="head-acts"><a class="k-chip" href="[^"]*" data-feedback[^>]*aria-label="Send feedback"[^>]*>[^]*?<\/a><a class="k-chip" href="[^"]*\?find"/)
  // The thread's menu: Rename, Archive, Agent settings, and Send feedback (shown on a phone only).
  const menu = html.match(/<div class="menu thread-menu" id="thread-menu" role="menu" aria-label="Thread" hidden>([^]*?)<\/div><\/div>/)?.[1] ?? ''
  assert.deepEqual([...menu.matchAll(/<svg[^]*?<\/svg>([A-Z][a-z ]+)<\/(?:button|a)>/g)].map((m) => m[1]), ['Rename', 'Archive', 'Agent settings', 'Send feedback'])
  assert.match(menu, /href="\/feedback\?from=%2Fagents%2Fscout" data-feedback/)
  assert.doesNotMatch(html, /class="tb-feedback"|class="thread-bar"/)
  // At the right: the megaphone, search (⌘K) as a magnifying glass, the details toggle, and the one filled pill.
  assert.match(html, /<div class="head-acts"><a class="k-chip"[^>]*aria-label="Send feedback"[^>]*><svg[^]*?<\/svg><\/a><a class="k-chip" href="\/agents\/scout\?find" data-find data-base="\/agents\/scout" aria-haspopup="dialog" aria-label="Search threads" title="Search threads \(⌘K\)"><svg[^]*?<\/svg><\/a><button type="button" class="details-toggle" id="details-toggle" aria-pressed="false" aria-controls="details"[^>]*>[^]*?<\/button><a class="new-pill" href="\/agents\/scout\?new"/)
  assert.doesNotMatch(html, /class="empty"/)
  // A new thread has no thread to rename or archive yet.
  assert.match(styled(chatPage(view).body), /data-rename hidden>[^]*?data-archive hidden>/)
})

test('thread details: this thread, tools with a sign-in for one signed out, and the memory it used', () => {
  const at = '2026-11-14T00:00:00Z'
  const html = styled(chatPage({
    ...view, thread: 't', computers: [{ name: 'box', online: true }], spentUsd: 0.034,
    tools: [{ slug: 'ax', name: 'alphaxiv.org', signedOut: true }, { slug: 'tg', name: 'Tangled' }],
    items: [{ role: 'user', text: 'hi', at }, { role: 'assistant', text: '', at, calls: [{ id: 'a', tool: 'block_read', arguments: '{"label":"mcp servers"}', output: 'ok' }] }],
  }).body)
  const panel = html.match(/<aside class="rt-details" id="details" aria-label="Thread details" hidden>([^]*?)<\/aside>/)?.[1] ?? ''
  assert.deepEqual([...panel.matchAll(/<h2 class="rt-lab">([^<]+)<\/h2>/g)].map((m) => m[1]), ['This thread', 'Tools', 'Memory used'])
  assert.deepEqual([...panel.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1]), ['Model', 'Computer', 'Approvals', 'Spent'])
  assert.match(panel, /<dt>Spent<\/dt><dd>\$0\.03<\/dd>/)
  assert.match(panel, /<li><span>alphaxiv\.org<\/span><span class="badge">Signed out<\/span><\/li><li><span>Tangled<\/span><\/li>/)
  assert.match(panel, /<form method="post" action="\/agents\/scout\/settings"><input type="hidden" name="action" value="mcp-signin"><input type="hidden" name="slug" value="ax"><button class="sign-in">Sign in to alphaxiv\.org<\/button><\/form>/)
  assert.match(panel, /<li><span>mcp servers<\/span><\/li>/)
  // No sentences: rows and labels only.
  assert.doesNotMatch(panel.replace(/<[^>]+>/g, ' '), /\.\s|\.$/)
  // Its Sign in goes on to the server's own page, so the page lets forms leave.
  assert.match(String(chatPage(view).headers['content-security-policy']), /form-action 'self' https:/)
})

test('existing threads retain transcript, history links, and approval controls', () => {
  const html = styled(chatPage({
    ...view, agent: 'scout<&', thread: 'thread-1',
    threads: [{ rkey: 'thread-1', title: 'Hello', name: 'A <thought>', preview: 'A <thought>', updatedAt: '2026-11-14T00:00:00Z' }],
    items: [{ role: 'user', text: 'Keep this conversation', at: '2026-11-14T00:00:00Z' }],
    run: { id: 'run-1', since: 0, approvals: [{ id: 'call-1', tool: 'bash', arguments: '{"command":"pwd"}' }] },
  }).body)
  assert.match(html, /scout&#60;&#38;/)
  assert.match(html, /A &#60;thought&#62;/)
  assert.match(html, /<span class="title-edit" data-thread="thread-1" data-name="A &#60;thought&#62;">/)
  assert.match(html, /Keep this conversation/)
  assert.doesNotMatch(html, /class="empty"/)
  assert.match(html, /data-approve="yes">Allow/)
  assert.match(html, /data-approve="no">Deny/)
  // One card everywhere: Allow, Always allow, Deny. Allow all is the composer's Permissions menu, never a card button.
  assert.doesNotMatch(html, /data-approve="all"/)
  // No computer named, so no rule to save: no "Always allow".
  assert.doesNotMatch(html, /data-approve="always"/)
  assert.match(html, /id="status" role="status"/)
  // The thread's menu renames it; the page's script wires it up.
  assert.match(html, /<button type="button" role="menuitem" class="act" data-rename>/)
})

test('a thread the owner named shows its name instead of its first message', () => {
  const html = styled(chatPage({
    ...view, thread: 'thread-1',
    threads: [{ rkey: 'thread-1', title: 'deploy script', name: 'deploy script', preview: 'fix the deploy script', updatedAt: '2026-11-14T00:00:00Z' }],
    items: [],
  }).body)
  assert.match(html, /data-name="deploy script"/)
  assert.doesNotMatch(html, /fix the deploy script/)
})

test('every app page has the rail, and the rail marks the page it is on', () => {
  // The chat and every other app page leave the same place for the rail, which the server fills in; no sidebar, no thread list.
  for (const html of [String(chatPage({ ...view, thread: 'b' }).body), String(appPage(200, 'Memory · Languid', '<h1>Memory</h1>', { app: true }).body)]) {
    assert.match(html, new RegExp(`<aside class="app-nav rail" aria-label="Languid">${APP_RAIL}</aside>`))
    assert.doesNotMatch(html, /languid:nest|languid:app-nav|class="nest"|thread-panel/)
  }
  const agents = [{ name: 'scout', handle: 'scout.test' }, { name: 'other', handle: 'other.test', state: 'waiting' as const }]
  const marked = (path: string, agent?: string) => [...appRail({ handle: 'me.test', agents, path, agent }).matchAll(/<a class="rb"[^>]*title="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1])
  assert.deepEqual(marked('/'), ['Home'])
  assert.deepEqual(marked('/inbox'), ['Inbox'])
  assert.deepEqual(marked('/agents/scout'), ['Threads'])
  assert.deepEqual(marked('/agents/scout/threads'), ['Threads'])
  assert.deepEqual(marked('/agents/scout/memory'), ['Memory'])
  assert.deepEqual(marked('/agents/scout/routines'), ['Routines'])
  // Apps is a row of the agent's Settings: no rail item.
  assert.deepEqual(marked('/agents/scout/apps/bluesky'), [])
  assert.deepEqual(marked('/agents/scout/evals'), ['Evals'])
  assert.deepEqual(marked('/notifications'), ['Inbox'])
  for (const path of ['/settings/models', '/profile', '/usage', '/billing', '/plans', '/computers', '/discord/123', '/whats-new', '/settings/apps']) assert.deepEqual(marked(path), ['Settings'], path)
  // Elsewhere the rail's links go to the remembered agent; an agent's page names that agent in the header's switcher, which
  // lists every agent, Waiting for approval on one that waits. No agent circle in the rail (Cameron, 2026-12-08).
  assert.match(appRail({ handle: 'me.test', agents, path: '/', agent: 'other' }), /href="\/agents\/other\/memory"/)
  assert.doesNotMatch(appRail({ handle: 'me.test', agents, path: '/', agent: 'other' }), /agent-switch|rail-av/)
  assert.match(agentSwitch({ handle: 'me.test', agents, path: '/agents/scout/memory', agent: 'other' }), /<summary title="Switch agent" data-nav="switch-agent"><span class="name">scout<\/span><svg class="caret"/)
  assert.match(agentSwitch({ handle: 'me.test', agents, path: '/' }), /<a class="acct agent waiting" href="\/agents\/other" title="other\.test"><span class="name">other<\/span><span class="state">Waiting for approval<\/span><\/a>/)
  assert.equal(agentSwitch({ handle: 'me.test', agents: [], path: '/' }), '')
  // The switcher is agents only: the agent's Settings is the header's gear (agentGear).
  // A search over every agent first (the Agents table), then the most recent eight, then All agents (2026-12-16).
  assert.match(agentSwitch({ handle: 'me.test', agents, path: '/agents/other/memory' }), /<div class="menu"><form class="switch-find" method="get" action="\/agents" role="search"><input type="search" name="q"[^>]*><\/form><a class="acct agent idle" href="\/agents\/scout"/)
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `a${i}`, handle: `a${i}.test` }))
  const sw = agentSwitch({ handle: 'me.test', agents: many, path: '/agents/a0/memory' })
  assert.equal(sw.match(/class="acct agent/g)?.length, 8)
  assert.match(sw, /<a class="act" href="\/agents" data-nav="all-agents">All agents<\/a>/)
  assert.doesNotMatch(agentSwitch({ handle: 'me.test', agents, path: '/agents/other/memory' }), /Agent settings/)
  // With no agent, the circle is New agent, and there are no agent pages to go to.
  const none = appRail({ handle: 'me.test', agents: [], path: '/' })
  assert.match(none, /<a class="rail-av new" href="\/agents\/new" title="New agent">/)
  assert.doesNotMatch(none, /\/threads|\/memory|\/routines/)
})

test('the rail: the snail, Home, Inbox with its count, the agent’s pages, Bluesky, then Settings and the account', () => {
  const agents = [{ name: 'scout', handle: 'scout.test' }, { name: 'other', handle: 'other.test' }]
  const rail = appRail({ handle: 'me.test', agents, path: '/agents/scout', agent: 'scout', inbox: 2, creditUsd: 3.5 })
  // The snail once, at the top; no shell anywhere else on the rail.
  assert.equal(rail.match(/class="logo"/g)?.length, 1)
  assert.doesNotMatch(rail, /class="shell/)
  assert.doesNotMatch(rail, /id="agent-switch"/)
  assert.deepEqual([...rail.matchAll(/<a class="rb" href="([^"]+)"[^>]*>/g)].map((m) => m[1]), ['/', '/inbox', '/agents/scout/threads', '/agents/scout/memory', '/agents/scout/routines', '/agents/scout/evals', '/bluesky', '/settings'])
  // On the chat page, Threads is the one marked; it goes to the threads page, not the palette.
  assert.match(rail, /<a class="rb" href="\/agents\/scout\/threads" title="Threads" data-nav="threads" aria-current="page" data-base="\/agents\/scout">/)
  assert.doesNotMatch(rail, /data-find/)
  assert.match(rail, /href="\/inbox"[^>]*>[^]*?<span class="rl">Inbox<\/span><span class="state count" title="2 waiting on you">2<\/span><\/a>/)
  assert.doesNotMatch(appRail({ handle: 'me.test', agents, path: '/agents/scout' }), /class="state count"/)
  // Profile opens the account menu. The initial stays in the account list.
  assert.match(rail, /<details class="who rail-who"><summary title="me\.test" aria-label="Account: me\.test" data-nav="account" class="rb"><svg [^>]+><path [^>]+><\/svg><span class="rl">me\.test<\/span><\/summary>/)
  assert.match(rail, /class="acct current" aria-current="true"><span class="avatar" aria-hidden="true">M<\/span>/)
  assert.match(rail, /<div class="menu"><a class="act bal-row" href="\/billing"><span>Credit<\/span><span class="bal">\$3\.50<\/span><\/a><hr>/)
})

test('ago reads like a list, not a clock', () => {
  const now = Date.parse('2026-11-14T12:00:00Z')
  assert.equal(ago('2026-11-14T11:59:30Z', now), 'now')
  assert.equal(ago('2026-11-14T11:15:00Z', now), '45m')
  assert.equal(ago('2026-11-14T02:00:00Z', now), '10h')
  assert.equal(ago('2026-11-11T12:00:00Z', now), '3d')
  assert.equal(ago('2026-10-02T12:00:00Z', now), 'Oct 2')
  assert.equal(ago('2025-10-02T12:00:00Z', now), 'Oct 2, 2025')
  assert.equal(ago('not a date', now), '')
})

test('a turn folds its calls; what the agent says between them stays out; what comes after its last call is the reply, the only one with feedback', () => {
  const call = (id: string, intention: string, output?: string, isError?: boolean) =>
    ({ id, tool: 'grep', arguments: JSON.stringify({ pattern: 'x', call_intention: intention }), computer: 'box', output, isError })
  const at = '2026-11-14T00:00:00Z'
  const html = styled(chatPage({
    ...view, thread: 't',
    items: [
      { role: 'user', text: 'look around', at },
      { role: 'assistant', text: 'Looking.', at, rkey: 'n1', calls: [call('a', 'First look', 'ok')] },
      { role: 'assistant', text: '', at, calls: [call('b', 'Second look', 'Error: connection reset\nmore', true), call('c', 'Latest look', 'ok')] },
      { role: 'assistant', text: 'Found it.', at, rkey: 'r1', calls: [] },
      { role: 'user', text: 'again', at },
      { role: 'assistant', text: '', at, calls: [call('e', 'Ask for access', 'ok')] },
      { role: 'assistant', text: 'Sign in here: https://example.test/sign-in', at, rkey: 'n2', calls: [call('f', 'Wait for you', 'ok')] },
      { role: 'assistant', text: 'Waiting on the sign-in.', at, rkey: 'r2', calls: [] },
      { role: 'user', text: 'and again', at },
      { role: 'assistant', text: '', at, calls: [call('d', 'Broke', 'Error: nope', true)] },
    ],
  }).body)
  const fold = html.match(/<details class="work ok"><summary>.*?<\/details><\/div><\/details>/s)?.[0]
  assert.ok(fold, 'the first turn folds')
  // Words before the first call stay out, ahead of the fold.
  assert.match(html, /<div class="msg assistant">Looking\.<\/div><details class="work ok">/)
  // Done, the row names the work by its latest step; the wrench, the count, then the chevron.
  assert.match(fold, /<summary><span class="dot" role="img" aria-label="done"><svg class="wrench"[^]*?<\/svg><svg class="spin"[^]*?<\/svg><\/span><span class="what">Latest look<\/span><span class="count">3 steps · <span class="fails">1 failed<\/span><\/span><svg class="chev"[^]*?<\/svg><\/summary><div class="trail"><details class="tool ok" data-id="a">/)
  assert.doesNotMatch(fold, /class="shell/)
  assert.match(fold, /data-id="b">.*<span class="why">connection reset<\/span>.*data-id="c">/s)
  // Words on the way get no feedback; the reply does.
  assert.doesNotMatch(html, /data-message="n1"/)
  assert.match(html, /<\/details><div class="msg assistant">Found it\.<\/div><div class="feedback" data-message="r1">/)
  // A turn that ended on a failure stays folded: failures happen all the time.
  assert.match(html, /<details class="work ok"><summary><span class="dot" role="img" aria-label="done">.*?<span class="what">Broke<\/span><span class="count">1 step · <span class="fails">1 failed/s)
  // Words between calls stay out, between two folds (Cameron, 2026-12-03: "useful information that was hidden in the work block").
  assert.match(html, /data-id="e">[^]*?<\/details><\/div><\/details><div class="msg assistant">Sign in here: https:\/\/example\.test\/sign-in<\/div><details class="work ok">[^]*?data-id="f"/)
  assert.doesNotMatch(html, /data-message="n2"/)
  assert.match(html, /<div class="msg assistant">Waiting on the sign-in\.<\/div><div class="feedback" data-message="r2">/)
  assert.equal(html.match(/<details class="work/g)?.length, 4)
})

test('a live fold names the step running now, else the latest step; Working only before the first', () => {
  const at = '2026-11-14T00:00:00Z'
  const call = (id: string, intention: string, output?: string) => ({ id, tool: 'grep', arguments: JSON.stringify({ pattern: 'x', call_intention: intention }), computer: 'box', output })
  const line = (calls: ReturnType<typeof call>[], running: ReturnType<typeof call>[] = []) =>
    styled(chatPage({ ...view, thread: 't', items: [{ role: 'user', text: 'go', at }, { role: 'assistant', text: '', at, calls }], run: { id: 'r', since: 0, approvals: [], calls: running.map((c) => ({ ...c, activity: 'running' as const })) } }).body)
      .match(/<details class="work live"><summary>.*?<span class="what">([^<]*)<\/span>/s)?.[1]
  const a = call('a', 'Read the protocols', 'ok')
  const b = call('b', 'Sample the archive', 'ok')
  assert.equal(line([a, b]), 'Sample the archive', 'between steps, the latest step')
  const c = call('c', 'List the blocks')
  assert.equal(line([a, c, b], [c]), 'List the blocks', 'the running step wins over a later finished one')
  assert.equal(styled(chatPage({ ...view, thread: 't', items: [{ role: 'user', text: 'go', at }], run: { id: 'r', since: 0, approvals: [] } }).body).match(/class="what">Working</), null, 'no fold before the first step')
})

test('a question about a call on a computer offers Always allow, and saved rules are listed under Permissions', () => {
  const html = styled(chatPage({
    ...view, computers: [{ name: 'box', online: true }], thread: 'thread-1',
    threads: [{ rkey: 'thread-1', title: 'Hi', name: 'Hi', preview: 'Hi', updatedAt: '2026-11-14T00:00:00Z' }],
    items: [{ role: 'user', text: 'hi', at: '2026-11-14T00:00:00Z' }],
    run: { id: 'run-1', since: 0, approvals: [{ id: 'call-1', tool: 'bash', arguments: '{"command":"pwd"}', computer: 'box', always: { command: 'pwd' } }, { id: 'call-2', tool: 'bash', arguments: '{"command":"ls $(x)"}', computer: 'box' }] },
    alwaysAllowed: [{ computer: 'b<x', tool: 'edit' }],
  }).body)
  assert.match(html, /data-approve="yes">Allow<\/button><button type="button" data-approve="always" title="Allow, and from now on let scout run “pwd” on box without asking">Always allow <code>pwd<\/code><\/button><button type="button" data-approve="no">Deny/)
  // A command no narrow rule fits gets no Always allow.
  assert.match(html, /data-id="call-2"[^]*?data-approve="yes">Allow<\/button><button type="button" data-approve="no">Deny/)
  assert.match(html, /<div class="rules" data-rules><div class="menu-label">Runs without asking<\/div><div class="rule" data-computer="b&#60;x" data-tool="edit"><span>File edits on b&#60;x<\/span>/)
})

test('the composer is the desktop app\'s: images above, then one row of +, the text, the mic, and Send or Stop', () => {
  const html = styled(chatPage({ ...view, voice: true, computers: [{ name: 'box', online: true }] }).body)
  assert.match(html, /<div class="wrap"><div class="tray" id="tray" hidden><\/div><div class="card" id="card"><button type="button" class="plus" id="plus"[^>]*>[^]*?<\/button><input type="file" id="attach-file"[^>]*><textarea name="text"[^>]*><\/textarea><button type="button" id="mic" class="mic"[^]*?<\/button><button type="submit" class="send"[^>]*hidden>Send<\/button><button type="button" id="stop" class="send stop"[^>]*hidden>Stop<\/button><\/div>/)
  // Send and Stop are words in pills, not icons; no line of pills under the box.
  assert.doesNotMatch(html, /class="ctx"|class="ctx-btn"|class="bar"/)
  assert.match(html, /body\.rt form\.composer \.card\{display:flex;flex-direction:row;flex-wrap:nowrap;align-items:flex-end;gap:8px;padding:8px;border:0;border-radius:24px;background:var\(--tint2\)/)
  assert.match(html, /body\.rt form\.composer textarea\{[^}]*height:32px;min-height:32px;max-height:120px;[^}]*padding:5px 0;[^}]*line-height:22px\}/)
  assert.match(html, /body\.rt form\.composer \.send\{[^}]*height:32px;[^}]*padding:0 16px;[^}]*background:var\(--fg\);color:var\(--bg\);[^}]*font-size:14px;font-weight:var\(--w-medium\)/)
  assert.match(html, /body\.rt form\.composer \.send\.stop\{border:1px solid var\(--muted\);background:transparent;color:var\(--fg\)\}body\.rt form\.composer \.send\.stop:hover\{border-color:var\(--fg\)/)
  assert.match(html, /body\.rt form\.composer :is\(\.plus,\.mic,\.send\)\[hidden\]\{display:none\}/)
  assert.match(html, /form\.composer \.plus\.allow::after\{/)
  // On a phone: 44px + and mic, 40px Send and Stop, and the computer still in the + menu.
  assert.match(html, /@media\(max-width:47\.99rem\)\{body\.rt,body\.app\{padding:0\}[^]*?body\.rt form\.composer :is\(\.plus,\.mic\)\{width:44px;height:44px\}[^]*?body\.rt form\.composer \.send\{height:40px/)
  assert.doesNotMatch(html, /#computer\{display:none\}/)
})

test('the + menu holds Add image, then the model, the computer and permissions', () => {
  const html = styled(chatPage({ ...view, computers: [{ name: 'box', online: true }] }).body)
  const plus = html.match(/<div class="menu plus-menu" id="plus-menu" role="menu"[^>]*hidden>([^]*?)<\/div><div class="menu" id="model-menu"/)
  assert.ok(plus, 'the + menu, then the other menus')
  const rows = [...plus![1].matchAll(/<button type="button" role="menuitem" class="row" id="([a-z]+)"[^>]*>[^]*?<b>([^<]+)<\/b>/g)].map((m) => [m[1], m[2]])
  assert.deepEqual(rows, [['attach', 'Add image'], ['model', 'Model'], ['computer', 'Computer'], ['approval', 'Permissions']])
  // Each row's first span is its current choice (setChoice writes it).
  assert.match(plus![1], /id="model"[^>]*>[^]*?<b>Model<\/b><span>test\/model<\/span>/)
  assert.match(plus![1], /id="computer"[^>]*>[^]*?<b>Computer<\/b><span>Any computer<\/span>/)
  assert.doesNotMatch(html, /class="pill"/)
  // Without computers: Add image and the model.
  const bare = styled(chatPage({ ...view, computers: [] }).body)
  assert.doesNotMatch(bare, /id="computer"|id="approval"/)
  assert.match(bare, /<b>Add image<\/b><\/button><hr><button type="button" role="menuitem" class="row" id="model"[^]*?<\/button><\/div><div class="menu" id="model-menu"/)
})

test('a reply row carries a copy button beside 👍/👎, outside the pill button rule', () => {
  const row = feedbackHtml('3abc')
  assert.match(row, /data-verdict="bad"[^]*<button type="button" data-copy aria-label="Copy reply" title="Copy"><svg /)
  const html = styled(chatPage(view).body)
  assert.match(html, /button:not\(\[class\]\):not\(\[data-verdict\]\):not\(\[data-copy\]\)/)
})

test('wide, the chat sits in the middle of the window and the sidebar stays at the left edge, as on every app page', () => {
  const html = styled(chatPage(view).body)
  assert.match(html, /body\.wide\{margin-left:calc\(16rem \+ max\(0rem,\(100% - 16rem - 43rem\)\/2\)\);padding-top:0\}/)
  assert.doesNotMatch(html, /body\.wide \.app-nav\.thread-panel\{left:/)
})

test('the account icon opens the credit, Send feedback, Docs and Source, then accounts and Sign out; unread updates count on the Inbox', () => {
  const agents = [{ name: 'scout', handle: 'scout.test' }]
  const rail = appRail({ handle: 'me.test', agents, path: '/agents/scout', creditUsd: 4.5, inbox: 2, notices: 3 })
  const foot = rail.slice(rail.indexOf('<div class="rail-foot">'))
  // Updates (Notifications until 2026-12-16) count on the Inbox; the foot has Settings and the account, no bell.
  assert.match(foot, /^<div class="rail-foot"><button type="button" class="rb rail-labels" hidden aria-expanded="false" title="Show labels">[^]*?<span class="rl">Show labels<\/span><\/button><a class="rb" href="\/settings"[^>]*>[^]*?<span class="rl">Settings<\/span><\/a>/)
  assert.match(rail, /href="\/inbox"[^>]*>[^]*?<span class="state count" title="2 waiting on you, 3 unread">5<\/span>/)
  assert.doesNotMatch(rail, /href="\/notifications"/)
  assert.match(foot, /<div class="menu"><a class="act bal-row" href="\/billing"><span>Credit<\/span><span class="bal">\$4\.50<\/span><\/a><hr><a class="act" href="\/feedback\?from=%2Fagents%2Fscout" data-nav="feedback" data-feedback aria-haspopup="dialog" aria-expanded="false"><svg[^]*?Send feedback<\/a><a class="act" href="\/docs" data-nav="docs" target="_blank" rel="noopener"><svg[^]*?Docs<\/a>/)
  assert.match(foot, /Add another account[^]*?Sign out/)
  assert.doesNotMatch(foot, /href="\/usage"|href="\/profile"|href="\/admin"/)
  // No balance: point at the owner's own accounts and servers.
  const broke = appRail({ handle: 'me.test', agents, path: '/', creditUsd: 0 })
  assert.match(broke, /<a class="act bal-row" href="\/settings\/models">Model connections<\/a>/)
  assert.doesNotMatch(broke, /Out of credit|Add credit/)
})

test('Settings has one sub-nav in groups, the next setup step by name while setup is not done, and Admin only for admins', () => {
  const nav = settingsNav('/computers', { news: true, setup: 'computer' })
  assert.match(settingsNav('/usage', { setup: 'tools' }), /<h2>Setup<\/h2><a class="finish" href="\/\?setup=show">Connect your tools<\/a>/)
  assert.match(nav, /^<nav class="set-nav" aria-label="Settings"><h2>Setup<\/h2><a class="finish" href="\/\?setup=show">Connect this computer<\/a><h2>Account<\/h2><a href="\/profile">About you<\/a><a href="\/settings\/notifications">Notifications<\/a><a href="\/settings\/layout">Layout<\/a><h2>Agents<\/h2><a href="\/agents">Agents<\/a><h2>Connections<\/h2><a href="\/settings\/models">Models<\/a><a href="\/settings\/compute">Compute<\/a><a href="\/computers" aria-current="page">Computers<\/a><a href="\/settings\/apps">Chat apps<\/a><a href="\/settings\/api-keys">API keys<\/a><h2>Money<\/h2><a href="\/billing">Billing<\/a><a href="\/usage">Usage<\/a><h2>Languid<\/h2><a href="\/whats-new">What’s new<span class="dot"/)
  assert.doesNotMatch(nav, /\/admin/)
  assert.match(settingsNav('/admin', { admin: true }), /<a href="\/admin" aria-current="page">Admin<\/a>/)
  assert.doesNotMatch(settingsNav('/usage'), /class="finish"/)
  // Agents is one item, the Agents table: never a list of agents in the nav (2026-12-16).
  assert.match(settingsNav('/usage', { agents: [{ name: 'scout', label: 'Scout' }, { name: 'x', label: '<b>' }] }), /<h2>Agents<\/h2><a href="\/agents">Agents<\/a><h2>Connections/)
  assert.doesNotMatch(settingsNav('/usage', { agents: [{ name: 'scout', label: 'Scout' }] }), /agents\/scout\/settings/)
  // Plans is a page of Billing; Docs is in the account menu, not here.
  assert.match(settingsNav('/plans'), /<a href="\/billing" aria-current="page">Billing<\/a>/)
  assert.doesNotMatch(settingsNav('/usage'), /href="\/docs"/)
})

test('on a computer, a header with nothing to say is not drawn: the page starts at the top', () => {
  const html = styled(appPage(200, 'Usage · Languid', '<h1>Usage</h1>', { app: true }).body)
  assert.match(html, /<header class="app-top titled">/)
  assert.match(html, /@media\(min-width:48rem\)\{body\.app \.app-top:is\(\.titled,:has\(\.app-crumb\.is-home\)\):not\(:has\(nav\)\):not\(:has\(\.agent-switch\)\)\{display:none\}\}/)
})

test('archive with Undo: the palette and the Threads page swap the row for a line with Undo, and nothing times it out', () => {
  assert.match(NAV_JS, /const undoLine = \(text, onUndo\) =>/)
  assert.match(NAV_JS, /'Archived “' \+ name \+ '”'/)
  const undo = NAV_JS.slice(NAV_JS.indexOf('const undoLine'), NAV_JS.indexOf('// Go to:'))
  assert.ok(undo.includes('const archiveRow'), 'the slice covers the Undo code')
  assert.doesNotMatch(undo, /setTimeout/)
})

test('a Settings page keeps its sub-nav in a column at the left on a computer, and a row over it on a phone', () => {
  const html = styled(appPage(200, 'Usage · Languid', '<h1>Usage</h1>', { app: true, settings: true }).body)
  assert.match(html, new RegExp(`<div class="settings-shell">${SETTINGS_NAV}<div class="set-pane"><h1 class="dup">Usage</h1>`))
  assert.match(html, /\.settings-shell\{display:grid;grid-template-columns:11rem minmax\(0,1fr\)/)
  assert.doesNotMatch(html, /\.settings-shell>\.set-nav\{display:none\}/)
})

test('an agent page has no head or tab row: its pages are in the rail, and a gear in the header opens its Settings', () => {
  const agents = [{ name: 'scout', handle: 'scout.test' }]
  const rail = appRail({ handle: 'me.test', agents, path: '/agents/scout/apps/bluesky' })
  assert.deepEqual([...rail.matchAll(/<a class="rb" href="([^"]+)"/g)].map((m) => m[1]), ['/', '/inbox', '/agents/scout/threads', '/agents/scout/memory', '/agents/scout/routines', '/agents/scout/evals', '/bluesky', '/settings'])
  // Runs is a view of Threads.
  assert.match(appRail({ handle: 'me.test', agents, path: '/agents/scout/threads' }), /href="\/agents\/scout\/threads" title="Threads" data-nav="threads" aria-current="page"/)
  // Analytics only once the owner has a project.
  assert.doesNotMatch(rail, /href="\/analytics"/)
  assert.match(appRail({ handle: 'me.test', agents, path: '/', analytics: true }), /href="\/analytics" title="Analytics"/)
  assert.equal(agentGear('scout'), '<a class="top-gear" href="/agents/scout/settings" title="Settings" aria-label="Settings" data-nav="agent-settings">' + agentGear('scout').slice(agentGear('scout').indexOf('<svg')))
  assert.match(agentGear('scout', true), /aria-current="page"/)
})

test('the top bar and composer keep still: the chat page has no rubber-band overscroll to pull them off the edges', () => {
  const html = styled(chatPage(view).body)
  assert.match(html, /html,body\{overscroll-behavior:none\}/)
  assert.match(html, /\.thread-bar\{position:sticky;top:0/)
  assert.match(html, /form\.composer\{position:sticky;bottom:0/)
})

test('wide, the top bar has no line under it', () => {
  const html = styled(chatPage(view).body)
  assert.doesNotMatch(html, /\.thread-bar::after/)
  assert.match(html, /@media\(min-width:48rem\)\{body\.wide\{[^}]*\}html:has\(body\.wide\)\{overflow-x:clip\}\.thread-bar\{border-bottom:0\}\}/)
})

test('the megaphone opens a feedback box that sends JSON and stays on the page', () => {
  assert.match(NAV_JS, /closest\?\.\('a\[data-feedback\]'\)/)
  assert.match(NAV_JS, /placeholder = 'What should we know\?'/)
  assert.match(NAV_JS, /'content-type': 'application\/json', accept: 'application\/json'/)
  assert.match(NAV_JS, /e\.key === 'Enter' && !e\.shiftKey/)
  assert.doesNotMatch(NAV_JS, /innerHTML/, 'all text goes in as text')
  const html = styled(chatPage(view).body)
  assert.match(html, /\.fb-pop\{position:fixed/)
  assert.match(html, /@media\(max-width:47\.99rem\)\{\.fb-pop\.sheet\{/)
})

test('the composer is an outlined field with nothing behind it, and a folded call is one muted line', () => {
  const html = styled(chatPage(view).body)
  assert.match(html, /form\.composer\{position:sticky;bottom:0;[^}]*background:var\(--bg\)\}/)
  assert.doesNotMatch(html, /linear-gradient\(to bottom,transparent,var\(--bg\)/)
  assert.match(html, /border:1px solid var\(--muted\);box-shadow:var\(--shadow\);transition:border-color \.12s ease-out\}/)
  assert.match(html, /form\.composer \.card:focus-within\{border-color:var\(--fg\)\}/)
  assert.match(html, /#log>:is\(details\.tool,details\.calls\)\{padding:0;border-radius:0;background:none;/)
  // Only the working dot changes opacity. No rotating indicators or message fades.
  assert.doesNotMatch(html, /rtspin|@keyframes fresh/)
  assert.match(html, /\.msg\.working \.spin\{[^}]*animation:rtbreathe 4s ease-in-out infinite/)
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)\{[^@]*\.msg\.working \.spin\{animation:none\}/)
  assert.match(html, /body:is\(\.rt,\.app\) :is\(\.rail-who,\.agent-switch\)>\.menu\{[^}]*border-radius:var\(--r-panel\)/)
  assert.match(html, /details\.tool \.io\{[^}]*border-radius:var\(--r-block\)/)
})

test('the Threads page lists every thread with search, Active or Archived', async () => {
  const { threadsPage } = await import('../src/threads-page.ts')
  const now = Date.parse('2026-12-03T12:00:00Z')
  const threads = [
    { rkey: 'a', name: 'Backup spot-check', updatedAt: '2026-12-03T11:45:00Z' },
    { rkey: 'b', name: 'Greeting the void', updatedAt: '2026-12-03T11:40:00Z', archived: true, excerpt: 'say hello to the void' },
  ]
  const body = threadsPage({ agent: 'scout', threads, q: 'void', archived: false, now }).body
  assert.match(body, /<h1 class="dup">Threads<\/h1>/)
  assert.match(body, /<input type="search" name="q" value="void" placeholder="Search threads"/)
  assert.match(body, /<a class="k-row" href="\/agents\/scout\?thread=a"><span class="k-main"><span class="k-title">Backup spot-check<\/span><\/span><time class="k-meta"[^>]*>15m<\/time><\/a>/)
  assert.match(body, /<span class="k-title">Greeting the <b>void<\/b><\/span><span class="k-sub">say hello to the <b>void<\/b><\/span><\/span><span class="k-tag">Archived<\/span>/)
  assert.match(body, /<a href="\/agents\/scout\/threads\?q=void" aria-current="true">Active<\/a><a href="\/agents\/scout\/threads\?q=void&#38;show=archived">Archived<\/a>/)
  assert.doesNotMatch(body, /languid:nest/)
  // Each active row archives (nav.js swaps it for Undo); an archived one has no button.
  assert.match(body, /<\/time><\/a><button type="button" class="th-archive" data-thread="a" data-name="Backup spot-check" aria-label="Archive thread: Backup spot-check" title="Archive"><svg/)
  assert.doesNotMatch(body, /class="th-archive" data-thread="b"/)
  // An archived one has Restore instead, a plain form back to this page.
  assert.match(body, /<form class="th-restore" method="post" action="\/agents\/scout\/threads"><input type="hidden" name="action" value="restore"><input type="hidden" name="thread" value="b"><button class="small" aria-label="Restore thread: Greeting the void">Restore<\/button><\/form>/)
  assert.doesNotMatch(body, /class="th-restore"[^]*data-thread="a"|name="thread" value="a"/)
  assert.match(threadsPage({ agent: 'scout', threads: [], q: '', archived: true, now }).body, /<p class="k-empty th-list">No archived threads\.<\/p>/)
})

test('a step in a turn\'s work is two lines: its full title, then the tool and computer under it', () => {
  // Cameron, 2026-12-12: the right-side tool chip cut step titles short on phones.
  const step = '#log details.work .trail :is(details.tool,details.calls)>summary'
  const rule = (sel: string) => new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(STYLE_CSS)?.[1] ?? ''
  assert.match(rule(step), /display:grid;grid-template-columns:8px auto 1fr/)
  assert.match(rule(`${step} .what`), /grid-row:1;grid-column:2\/-1;[^}]*white-space:normal;overflow:visible/)
  assert.match(rule(`${step} .tool-name`), /grid-row:2;grid-column:2;color:var\(--faint\);font-size:var\(--t-xs\)/)
  assert.doesNotMatch(rule(`${step} .tool-name`), /background|opacity|max-width/)
})
