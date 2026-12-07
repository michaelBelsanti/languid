import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ago, agentHead, agentNest, APP_RAIL, appNav, appRail, chatPage, feedbackHtml, NAV_JS, NAV_NEST, settingsNav, settingsSidebar, STYLE_CSS, STYLE_HREF, type ChatView } from '../src/web.ts'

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
  assert.match(html, /<span class="crumb-agent" title="scout\.test">Scout &#60;3<\/span>/)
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
  assert.match(html, /<header class="rt-head"><label[^>]+aria-label="Menu"[^>]*>[^]*?<\/label><div class="crumb"><button type="button" class="crumb-btn" id="thread-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="thread-menu"><span class="crumb-agent" title="scout\.test">scout<\/span><span class="crumb-sep" aria-hidden="true">\/<\/span><span class="title-edit" data-thread="t" data-name="Thread">Thread<\/span>/)
  // The thread's menu: Rename, Archive, and Send feedback (the megaphone's old place).
  const menu = html.match(/<div class="menu thread-menu" id="thread-menu" role="menu" aria-label="Thread" hidden>([^]*?)<\/div><\/div>/)?.[1] ?? ''
  assert.deepEqual([...menu.matchAll(/<svg[^]*?<\/svg>([A-Z][a-z ]+)<\/(?:button|a)>/g)].map((m) => m[1]), ['Rename', 'Archive', 'Send feedback'])
  assert.match(menu, /href="\/feedback\?from=%2Fagents%2Fscout" data-feedback/)
  assert.doesNotMatch(html, /class="tb-feedback"|class="thread-bar"/)
  // At the right: ⌘K Threads, the details toggle, and the one filled pill.
  assert.match(html, /<div class="head-acts"><a class="k-chip" href="\/agents\/scout\?find" data-find data-base="\/agents\/scout" aria-haspopup="dialog"[^>]*><kbd>⌘K<\/kbd>Threads<\/a><button type="button" class="details-toggle" id="details-toggle" aria-pressed="false" aria-controls="details"[^>]*>[^]*?<\/button><a class="new-pill" href="\/agents\/scout\?new"/)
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

test('the chat page has the rail; other pages keep the sidebar, whose nest lists threads newest first, with how long ago', () => {
  const now = Date.now()
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString()
  const html = styled(chatPage({
    ...view, thread: 'b',
    threads: [
      { rkey: 'b', title: 'B', name: 'Second <one>', preview: 'Second <one>', updatedAt: iso(5 * 60_000) },
      { rkey: 'a', title: 'A', name: 'Named by hand', preview: 'the first message', updatedAt: iso(3 * 3_600_000) },
    ],
  }).body)
  // The chat page has the rail, which the server fills in; its threads are in the palette, so it sends no nest.
  assert.match(html, new RegExp(`<aside class="app-nav rail" aria-label="Languid">${APP_RAIL}</aside>`))
  assert.ok(!html.includes(NAV_NEST[0]), 'no list of threads down the side')
  const panel = agentNest('scout', [
    { rkey: 'b', name: 'Second <one>', updatedAt: iso(5 * 60_000) },
    { rkey: 'a', name: 'Named by hand', updatedAt: iso(3 * 3_600_000) },
  ], 'b', now)
  assert.match(panel, /<a class="item new" href="\/agents\/scout\?new" data-nav="new-thread">/)
  const agents = [{ name: 'scout', handle: 'scout.test' }, { name: 'other', handle: 'other.test', state: 'waiting' as const }]
  const nav = appNav({ handle: 'me.test', agents, path: '/agents/scout', nest: 'NEST' })
  // One agent at a time: its name opens its page (Memory first), and the small button beside it switches agents: only agents, then New agent.
  assert.match(nav, /<div class="agent-row agent-card"><svg class="shell idle"[^]*?<\/svg><a class="agent-name idle" href="\/agents\/scout\/memory" data-nav="agent" title="scout.test"><span class="name">scout<\/span><\/a><details class="switch" id="agent-switch"><summary title="Switch agent" aria-label="Switch agent" data-nav="switch-agent"><svg/)
  assert.match(nav, /<a class="acct agent idle" href="\/agents\/scout" title="scout.test" aria-current="true">[^]*?<path d="m5.5 12.5/)
  assert.match(nav, /<a class="acct agent waiting" href="\/agents\/other" title="other.test"><span class="name">other<\/span><span class="state">Needs you<\/span><\/a>/)
  assert.doesNotMatch(nav, /class="pages"|class="act sub"/)
  assert.match(nav, /<hr><a class="act" href="\/agents\/new">[^]*?New agent<\/a><\/div><\/details><\/div><a class="item" href="\/"[^]*?<div class="nest" id="nav-nest">NEST<\/div>/)
  assert.equal((nav.match(/id="nav-nest"/g) ?? []).length, 1)
  // Elsewhere, the remembered agent shows, with no thread marked; a page of another agent shows that one.
  const home = appNav({ handle: 'me.test', agents, path: '/', agent: 'other' })
  assert.match(home, /<a class="agent-name waiting" href="\/agents\/other\/memory"[^>]*><span class="name">other<\/span><span class="state">Needs you<\/span>/)
  assert.match(home, /<a class="item new" href="\/agents\/other\?new" data-nav="new-thread">/)
  assert.match(appNav({ handle: 'me.test', agents, path: '/agents/scout/memory', agent: 'other' }), /<a class="agent-name idle" href="\/agents\/scout\/memory"[^>]*aria-current="page"/)
  // With no agent, the card is New agent.
  assert.match(appNav({ handle: 'me.test', agents: [], path: '/' }), /<a class="agent-card new" href="\/agents\/new"><svg[^]*?<span class="name">New agent<\/span><\/a><a class="item" href="\/" data-nav="home"/)
  assert.match(panel, /<li class="on"><a href="\/agents\/scout\?thread=b" data-nav="thread" aria-current="page"[^>]*><span class="t">Second &#60;one&#62;<\/span><time[^>]*>5m<\/time>/)
  assert.match(panel, /<li><a href="\/agents\/scout\?thread=a"[^>]*><span class="t">Named by hand<\/span><time[^>]*>3h<\/time><\/a><button type="button" class="rename" data-thread="a"/)
  assert.ok(panel.indexOf('thread=b') < panel.indexOf('thread=a'))
  // A new thread marks the nest's New link as the page you're on.
  assert.match(agentNest('scout', [], undefined), /<a class="item new on" href="\/agents\/scout\?new" data-nav="new-thread" aria-current="page">/)
})

test('the rail: the snail, the agent as a circle that switches agents, Home, Inbox with its count, Threads, Memory, Routines, then Settings and the account', () => {
  const agents = [{ name: 'scout', handle: 'scout.test' }, { name: 'other', handle: 'other.test' }]
  const rail = appRail({ handle: 'me.test', agents, path: '/agents/scout', agent: 'scout', inbox: 2, creditUsd: 3.5 })
  // The snail once, at the top; no shell anywhere else on the rail.
  assert.equal(rail.match(/class="logo"/g)?.length, 1)
  assert.doesNotMatch(rail, /class="shell/)
  assert.match(rail, /<details class="switch rail-agent" id="agent-switch"><summary class="rail-av" title="scout" data-nav="switch-agent"><span class="av-i" aria-hidden="true">s<\/span>/)
  assert.deepEqual([...rail.matchAll(/<a class="rb" href="([^"]+)"[^>]*>/g)].map((m) => m[1]), ['/', '/inbox', '/agents/scout?find', '/agents/scout/memory', '/agents/scout/routines', '/settings'])
  // On the chat page, Threads is the one marked; it opens the palette.
  assert.match(rail, /<a class="rb" href="\/agents\/scout\?find" title="Threads" data-nav="threads" aria-current="page" data-find data-base="\/agents\/scout" aria-haspopup="dialog">/)
  assert.match(rail, /href="\/inbox"[^>]*>[^]*?<span class="rl">Inbox<\/span><span class="state count" title="2 waiting on you">2<\/span><\/a>/)
  assert.doesNotMatch(appRail({ handle: 'me.test', agents, path: '/agents/scout' }), /class="state count"/)
  // The account is a circle; the credit is the first row of its menu.
  assert.match(rail, /<details class="who rail-who"><summary title="me\.test" aria-label="Account: me\.test" data-nav="account"><span class="avatar" aria-hidden="true">M<\/span>/)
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

test('the composer is one box: the text on top, then +, the model and computer pills, the mic and Send', () => {
  const html = styled(chatPage({ ...view, voice: true, computers: [{ name: 'box', online: true }] }).body)
  assert.match(html, /<div class="card" id="card"><div class="tray" id="tray" hidden><\/div><textarea name="text"[^>]*><\/textarea><div class="bar"><button type="button" class="plus" id="plus"[^>]*>[^]*?<\/button><input type="file" id="attach-file"[^>]*><div class="ctx"><button type="button" class="ctx-btn" id="model"[^]*?<button type="button" class="ctx-btn" id="computer"[^]*?<\/div><button type="button" id="mic" class="mic"[^]*?<button type="submit" class="send"[^]*?<button type="button" id="stop" class="send stop"[^>]*>(<svg[^]*?<\/svg>)<\/button><\/div><\/div>/)
  // Stop is an outlined circle with a square: no shell.
  assert.doesNotMatch(html.match(/id="stop"[^]*?<\/button>/)![0], /class="shell/)
  assert.match(html, /body\.rt form\.composer \.card\{[^}]*border:1px solid var\(--line\);border-radius:26px/)
  assert.match(html, /body\.rt form\.composer \.send\.stop,body\.rt form\.composer \.send\.stop:hover\{border:1px solid var\(--fg\);background:transparent/)
  assert.match(html, /form\.composer \.plus\.allow::after\{/)
  // On a phone only the model pill stays.
  assert.match(html, /@media\(max-width:47\.99rem\)\{body\.rt\{padding:0\}[^]*?body\.rt form\.composer #computer\{display:none\}/)
})

test('the + menu holds Add image and permissions; the model and computer pills sit in the box\'s bottom row', () => {
  const html = styled(chatPage({ ...view, computers: [{ name: 'box', online: true }] }).body)
  const plus = html.match(/<div class="menu plus-menu" id="plus-menu" role="menu"[^>]*hidden>([^]*?)<\/div><div class="menu" id="model-menu"/)
  assert.ok(plus, 'the + menu, then the other menus')
  const rows = [...plus![1].matchAll(/<button type="button" role="menuitem" class="row" id="([a-z]+)"[^>]*>[^]*?<b>([^<]+)<\/b>/g)].map((m) => [m[1], m[2]])
  assert.deepEqual(rows, [['attach', 'Add image'], ['approval', 'Permissions']])
  const ctx = html.match(/<div class="ctx">([^]*?)<\/div>/)![1]
  assert.deepEqual([...ctx.matchAll(/<button type="button" class="ctx-btn" id="([a-z]+)"/g)].map((m) => m[1]), ['model', 'computer'])
  assert.doesNotMatch(html, /class="pill"/)
  // Without computers, the + menu is Add image alone and the row holds only the model.
  const bare = styled(chatPage({ ...view, computers: [] }).body)
  assert.doesNotMatch(bare, /id="computer"|id="approval"/)
  assert.match(bare, /<div class="ctx"><button type="button" class="ctx-btn" id="model"/)
  assert.match(bare, /<b>Add image<\/b><\/button><\/div><div class="menu" id="model-menu"/)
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

test('the sidebar is flat and keeps still: one row shape, no Agent heading, the threads alone scroll', () => {
  const now = Date.now()
  const threads = Array.from({ length: 120 }, (_, i) => ({ rkey: `t${i}`, title: '', name: `Thread ${i}`, preview: '', updatedAt: new Date(now - i * 60_000).toISOString() }))
  const html = styled(chatPage({ ...view, thread: 't3', threads }).body)
  const panel = agentNest('scout', threads, 't3', now)
  // Up to 100 threads in one list, no "N more" toggle, and a count of the rest.
  assert.doesNotMatch(panel, /more-threads|<details/)
  assert.equal((panel.match(/<li( class="on")?><a href=/g) ?? []).length, 100)
  assert.match(panel, /<li class="more"><a href="\/agents\/scout\/threads" data-nav="threads">20 older threads<\/a><\/li><\/ul>$/)
  // The thread list takes the height that's left and scrolls on its own; nothing nests.
  assert.match(html, /\.app-nav>\.nest\{display:contents\}/)
  assert.match(html, /\.app-nav \.nest>\.threads\{flex:1 1 0;min-height:0;overflow-y:auto/)
  assert.doesNotMatch(html, /\.app-nav \.nest\{[^}]*padding-left/)
  assert.match(html, /\.app-nav \.nest \.threads time\{flex:none;margin-left:auto;font-size:var\(--t-xs\);color:var\(--faint\);font-variant-numeric:tabular-nums\}/)
  // On one of the agent's six pages, the agent's name is the row marked, with no extra label.
  const agents = [{ name: 'scout', handle: 'scout.test' }]
  for (const tab of ['memory', 'routines', 'activity', 'standards', 'records', 'settings']) {
    const nav = appNav({ handle: 'me.test', agents, path: `/agents/scout/${tab}` })
    assert.match(nav, /<a class="agent-name idle" href="\/agents\/scout\/memory" data-nav="agent" title="scout.test" aria-current="page"><span class="name">scout<\/span><\/a>/)
  }
  assert.doesNotMatch(appNav({ handle: 'me.test', agents, path: '/agents/scout' }), /agent-name[^>]*aria-current/)
})

test('the sidebar is the agent card, Home, Inbox, New thread and Threads, with only who is signed in at the foot', () => {
  const agents = [{ name: 'scout', handle: 'scout.test' }]
  const nest = agentNest('scout', [{ rkey: 't1', name: 'One', updatedAt: new Date().toISOString() }], null)
  const nav = appNav({ handle: 'me.test', agents, path: '/agents/scout', creditUsd: 4.5, admin: true, news: true, nest, inbox: 2, notices: 3 })
  // The agent card first, then Home, Inbox (decisions counted), New thread, and Threads (a link to the list, search at its right).
  assert.ok(nav.indexOf('class="agent-row agent-card"') < nav.indexOf('href="/"'))
  assert.match(nav, /<\/details><\/div><a class="item" href="\/" data-nav="home"><svg[^]*?Home<\/a><a class="item" href="\/inbox" data-nav="inbox"><svg[^]*?Inbox<span class="state count" title="2 waiting on you">[^]*?2<\/span><\/a><div class="nest" id="nav-nest"><a class="item new" href="\/agents\/scout\?new" data-nav="new-thread"><svg[^]*?New thread<\/a><\/div><div class="nest"><div class="nav-h"><a href="\/agents\/scout\/threads" data-nav="threads">Threads<\/a><a class="find" href="\/agents\/scout\?find" data-find data-base="\/agents\/scout" data-nav="search" aria-haspopup="dialog" aria-label="Search threads" title="Search threads \(⌘K\)"><svg[^]*?<\/a><\/div><ul class="threads">/)
  // Routines is a tab of the agent's page, not a row.
  assert.doesNotMatch(nav, /class="item" href="\/agents\/scout\/routines"/)
  // The full list marks its Threads label.
  assert.match(agentNest('scout', [], 'all'), /<a href="\/agents\/scout\/threads" data-nav="threads" aria-current="page">Threads<\/a>/)
  // The Inbox has its own row, right under Home, marked on /inbox (Home isn't).
  const onInbox = appNav({ handle: 'me.test', agents, path: '/inbox' })
  assert.match(onInbox, /<a class="item" href="\/inbox" data-nav="inbox" aria-current="page">/)
  assert.doesNotMatch(onInbox, /<a class="item" href="\/" data-nav="home" aria-current/)
  const foot = nav.slice(nav.indexOf('<div class="nav-foot">'))
  assert.ok(nav.indexOf('class="nav-foot"') > nav.indexOf('<ul class="threads">'))
  // Notifications only while something is unread, then the avatar row with What's new's dot and the credit. Its menu: Settings
  // (with the dot), Notifications, Send feedback from this page, Docs and Source, then accounts and Sign out.
  assert.match(foot, /^<div class="nav-foot"><a class="item" href="\/notifications" data-nav="notifications"><svg[^]*?Notifications<span class="n" title="3 unread">3<\/span><\/a><details class="who"><summary title="me\.test" data-nav="account"><span class="avatar"[^>]*>M<\/span><span class="dot"[^>]*><\/span><span class="handle">me\.test<\/span><span class="bal" title="Credit">\$4\.50<\/span>/)
  assert.match(foot, /<div class="menu"><a class="act" href="\/settings" data-nav="settings"><svg[^]*?Settings<span class="dot"[^>]*><\/span><\/a><a class="act" href="\/notifications" data-nav="notifications"><svg[^]*?Notifications<\/a><a class="act" href="\/feedback\?from=%2Fagents%2Fscout" data-nav="feedback" data-feedback aria-haspopup="dialog" aria-expanded="false"><svg[^]*?Send feedback<\/a><a class="act" href="\/docs" data-nav="docs" target="_blank" rel="noopener"><svg[^]*?Docs<\/a><a class="act" href="https:\/\/tangled\.org\/cameron\.stream\/languid" data-nav="source" target="_blank" rel="noopener"><svg[^]*?Source<\/a><hr>/)
  assert.doesNotMatch(appNav({ handle: 'me.test', agents, path: '/' }), /class="item" href="\/notifications"/)
  assert.doesNotMatch(foot, /href="\/usage"|href="\/billing"|href="\/profile"|href="\/admin"|class="manage"/)
  assert.match(foot, /Add another account[^]*?Sign out/)
  for (const path of ['/settings/models', '/profile', '/usage', '/billing', '/computers', '/discord/123', '/whats-new', '/settings/apps']) {
    assert.match(appNav({ handle: 'me.test', agents, path }), /<a class="act" href="\/settings" data-nav="settings" aria-current="page">/, path)
  }
  // Out of credit: a quiet Add credit to Billing, no alarm.
  const broke = appNav({ handle: 'me.test', agents, path: '/', creditUsd: 0 })
  assert.match(broke, /<a class="bal add" href="\/billing">Add credit<\/a>/)
  assert.doesNotMatch(broke, /Out of credit/)
})

test('Settings has one sub-nav in groups, Finish setup while setup is not done, and Admin only for admins', () => {
  const nav = settingsNav('/computers', { news: true, setup: true })
  assert.match(nav, /^<nav class="set-nav" aria-label="Settings"><a class="finish" href="\/\?setup=show">Finish setup<\/a><h2>Account<\/h2><a href="\/profile">About you<\/a><a href="\/settings\/notifications">Notifications<\/a><h2>Connections<\/h2><a href="\/settings\/models">Models<\/a><a href="\/computers" aria-current="page">Computers<\/a><a href="\/discord">Discord<\/a><a href="\/telegram">Telegram<\/a><a href="\/settings\/apps">Apps<\/a><a href="\/settings\/api-keys">API keys<\/a><a href="\/analytics">Product analytics<\/a><h2>Money<\/h2><a href="\/usage">Usage<\/a><a href="\/billing">Billing<\/a><h2>Languid<\/h2><a href="\/whats-new">What’s new<span class="dot"/)
  assert.doesNotMatch(nav, /\/admin/)
  assert.match(settingsNav('/admin', { admin: true }), /<a href="\/admin" aria-current="page">Admin<\/a>/)
  assert.doesNotMatch(settingsNav('/usage'), /Finish setup/)
})

test('a Settings page\'s sidebar is Back to app and the Settings groups, with no agent or threads', () => {
  const side = settingsSidebar({ handle: 'me.test', path: '/usage', news: true })
  assert.match(side, /<a class="item back" href="\/">[^]*?Back to app<\/a><nav class="set-side" aria-label="Settings"><h2>Account<\/h2>/)
  assert.match(side, /<a class="item" href="\/usage" aria-current="page">Usage<\/a>/)
  assert.deepEqual([...side.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]), ['Account', 'Connections', 'Money', 'Languid'])
  assert.doesNotMatch(side, /agent-card|Threads|New thread|\/admin/)
  assert.match(side, /class="nav-foot"[^]*?me\.test/)
  assert.match(settingsSidebar({ handle: 'me.test', path: '/profile', setup: true, admin: true }), /<a class="item finish" href="\/\?setup=show">[^]*?<a class="item" href="\/admin">Admin<\/a>/)
})

test('an agent page has its name, handle and computers, and one tab rail over its six pages', () => {
  const head = agentHead('scout', 'routines', { displayName: 'Scout', handle: 'scout.test', computers: [{ name: 'clipper', online: true }] })
  assert.match(head, /^<div class="agent-head"><h1>Scout<\/h1><p class="meta">scout\.test · Works on clipper<\/p><\/div><nav class="tab-rail" aria-label="Agent pages">/)
  assert.deepEqual([...head.matchAll(/<a href="\/agents\/scout\/([a-z]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => m[2]), ['Memory', 'Routines', 'Activity', 'Standards', 'Records', 'Settings'])
  assert.match(head, /<a href="\/agents\/scout\/routines" aria-current="page">Routines<\/a>/)
  // A name that is the handle isn't said twice: the line under it has only the computers.
  const own = agentHead('void-comind-network', 'standards', { displayName: 'void.comind.network', handle: 'void.comind.network', computers: [{ name: 'clipper', online: true }] })
  assert.match(own, /<h1>void\.comind\.network<\/h1><p class="meta">Works on clipper<\/p>/)
  assert.match(styled(chatPage(view).body), /\.tab-rail\{display:flex;[^}]*overflow-x:auto/)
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
  // Nothing pulses or fades in the chat; the running shell is the only loop.
  assert.doesNotMatch(html, /breathe|@keyframes fresh/)
  assert.match(html, /\.app-nav \.who \.menu\{[^}]*border-radius:var\(--r-panel\)/)
  assert.match(html, /details\.tool \.io\{[^}]*border-radius:var\(--r-block\)/)
})

test('the Threads page lists every thread with search, Active or Archived, and marks the sidebar label', async () => {
  const { threadsPage } = await import('../src/threads-page.ts')
  const now = Date.parse('2026-12-03T12:00:00Z')
  const threads = [
    { rkey: 'a', name: 'Backup spot-check', updatedAt: '2026-12-03T11:45:00Z' },
    { rkey: 'b', name: 'Greeting the void', updatedAt: '2026-12-03T11:40:00Z', archived: true, excerpt: 'say hello to the void' },
  ]
  const body = threadsPage({ agent: 'scout', threads, side: threads.slice(0, 1), q: 'void', archived: false, now }).body
  assert.match(body, /<h1 class="dup">Threads<\/h1>/)
  assert.match(body, /<input type="search" name="q" value="void" placeholder="Search threads"/)
  assert.match(body, /<a class="k-row" href="\/agents\/scout\?thread=a"><span class="k-main"><span class="k-title">Backup spot-check<\/span><\/span><time class="k-meta"[^>]*>15m<\/time><\/a>/)
  assert.match(body, /<span class="k-title">Greeting the <b>void<\/b><\/span><span class="k-sub">say hello to the <b>void<\/b><\/span><\/span><span class="k-tag">Archived<\/span>/)
  assert.match(body, /<a href="\/agents\/scout\/threads\?q=void" aria-current="true">Active<\/a><a href="\/agents\/scout\/threads\?q=void&#38;show=archived">Archived<\/a>/)
  assert.match(body, /data-nav="threads" aria-current="page">Threads<\/a>/)
  assert.match(threadsPage({ agent: 'scout', threads: [], side: [], q: '', archived: true, now }).body, /<p class="k-empty th-list">No archived threads\.<\/p>/)
})
