// The Memory page: one closed row per block, pinned first, each opening in place to its text, Pin or
// Unpin, and Edit (not on blocks Languid writes).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MEMORY_JS, memoryPage } from '../src/memory-page.ts'
import type { Block } from '../src/records.ts'

const block = (b: Partial<Block> & { label: string }): Block => ({
  description: '',
  value: '',
  limit: 5000,
  readOnly: false,
  pinned: false,
  updatedAt: '2026-12-02T10:00:00Z',
  ...b,
})

const blocks = [
  block({ label: 'persona', description: 'Who I am and how I work', value: 'I am scout.', pinned: true }),
  block({ label: 'languid-system', description: 'Notes from Languid for the agent', value: 'x'.repeat(3026), pinned: true, readOnly: true }),
  block({ label: 'onboarding', description: 'Use block_replace to tick steps', value: '1. Connect a computer.' }),
  block({ label: 'projects', description: 'Active projects', value: 'Launch.\nWebsite.' }),
]

test('memory page: a summary line, two kit sections and one closed row per block', () => {
  const html = memoryPage({ agent: 'scout', handle: 'scout.test', blocks }).body
  assert.match(html, /<p class="mem-sum"><span class="k-dots"><span><span>4 files<\/span><span>3,037 characters every turn<\/span>/)
  assert.doesNotMatch(html, /characters in front of|<h2>Pinned<\/h2><ul class="blocks"|Read it/)
  // Pinned first, sorted by label; the section's aside is the pinned total.
  assert.match(html, /<section class="k-sec" id="pinned"><header><h2>Pinned<\/h2><span>3,037<\/span><\/header><ul class="k-list"><li data-label="languid-system">[^]*<li data-label="persona">/)
  const pinned = html.slice(html.indexOf('id="pinned"'), html.indexOf('id="unpinned"'))
  assert.doesNotMatch(pinned, /data-label="projects"/)
  // Rows: closed details, a k-row summary with glyph, name, own description, count and meter, chevron.
  assert.doesNotMatch(html, /<details id="block-[^"]+"[^>]* open/)
  assert.match(
    html,
    /<li data-label="persona"><details id="block-persona" data-label="persona"><summary class="k-row"><span class="glyph"><svg[^]*?<\/svg><\/span><span class="k-main"><span class="k-title"><span class="name">persona\.md<\/span><\/span><span class="k-sub">Who I am and how I work<\/span><\/span><span class="k-meta">11<span class="meter" role="img" aria-label="0% full"><i style="width:0%"><\/i><\/span><\/span><svg class="k-chev"/,
  )
  // Languid's block: a lock tag, its own description (no owner prose), no Correct.
  const system = html.slice(html.indexOf('<li data-label="languid-system">'), html.indexOf('<li data-label="persona">'))
  assert.match(system, /<span class="k-tag" title="Languid writes this file"><svg[^]*?<\/svg>Languid<\/span>/)
  assert.match(system, /<span class="k-sub">Notes from Languid<\/span>/)
  assert.doesNotMatch(html, /Notes from Languid for the agent/)
  assert.doesNotMatch(html, /the same for every agent|Setup steps scout walks you through/)
  assert.doesNotMatch(system, /class="correct"/)
  assert.match(system, /<div class="text long">/)
  // The opened body: text, then Unpin, the numbers, and Edit; no Correct.
  const persona = html.slice(html.indexOf('<li data-label="persona">'), html.indexOf('id="unpinned"'))
  assert.match(persona, /<div class="body"><div class="text">I am scout\.<\/div><div class="acts"><form method="post" action="\/agents\/scout\/memory"><input type="hidden" name="action" value="pin">[^]*?name="pinned" value="off">[^]*?Unpin<\/button><\/form>/)
  assert.match(persona, /<span class="facts"><span class="k-dots"><span><span>11 of 5,000<\/span><span>Updated Dec 2, 2026<\/span>/)
  assert.match(persona, /<details class="edit">[^]*?<p class="go"><button>Save<\/button><\/p><\/form><\/details><\/div>/)
  assert.doesNotMatch(html, /class="correct"|Send correction/)
  assert.match(html, /<li data-label="onboarding">[^]*?<span class="k-sub">Setup steps<\/span>/)
  assert.doesNotMatch(html, /block_replace/)
  // Not pinned: a book glyph and Pin.
  const rest = html.slice(html.indexOf('id="unpinned"'))
  assert.match(rest, /<li data-label="projects">[^]*?name="pinned" value="on">[^]*?Pin<\/button>/)
})

test('memory page: an Edit form with the text, on every file but read-only ones', () => {
  const html = memoryPage({ agent: 'scout', handle: 'scout.test', blocks }).body
  assert.match(html, /<details class="edit"><summary><svg[^]*?<\/svg>Edit<\/summary><form method="post" action="\/agents\/scout\/memory"><input type="hidden" name="action" value="edit"><input type="hidden" name="label" value="projects"><label for="edit-projects">projects\.md<\/label><textarea id="edit-projects" name="text"[^>]*>Launch\.\nWebsite\.<\/textarea>/)
  const system = html.slice(html.indexOf('<li data-label="languid-system">'), html.indexOf('<li data-label="persona">'))
  assert.doesNotMatch(system, /class="edit"/)
  // Clearing the file is allowed: the textarea isn't required.
  assert.doesNotMatch(html.match(/<textarea id="edit-projects"[^>]*>/)![0], /required/)
})

test('memory page: empty states and the notice', () => {
  const none = memoryPage({ agent: 'scout', handle: 'scout.test', blocks: [] }).body
  assert.match(none, /<p class="k-empty">Nothing pinned\.<\/p>/)
  assert.match(none, /<p class="k-empty">No files yet\.<\/p>/)
  assert.doesNotMatch(none, /class="mem-sum"/)
  const all = memoryPage({ agent: 'scout', handle: 'scout.test', blocks: blocks.slice(0, 2), notice: { text: 'Pinned.' } }).body
  assert.match(all, /<p class="k-empty">Every file is pinned\.<\/p>/)
  assert.match(all, /<p class="notice toast" role="status" data-toast>Pinned\.<\/p>/)
  assert.match(all, /2 files/)
})

test('memory.js opens the row a link points at, and finds the selected block by its li', () => {
  assert.match(MEMORY_JS, /details\[data-label\]/)
  assert.match(MEMORY_JS, /hashchange/)
  assert.match(MEMORY_JS, /closest\('li\[data-label\]'\)/)
  assert.match(MEMORY_JS, /querySelector\('\.acts'\)\?\.after\(notice\)/)
})
