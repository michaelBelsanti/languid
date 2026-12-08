// Saved system prompts: an untouched earlier default becomes the current one; anything the owner changed stays.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_PROMPT_BEFORE_STYLE, DEFAULT_SYSTEM_PROMPT, IDENTITY_INTRO, migratePrompt, PROMPT_MIGRATIONS, STYLE_RULE } from '../src/tools.ts'

test('the default before the style rule gains it; customized and current prompts stay', () => {
  assert.notEqual(DEFAULT_PROMPT_BEFORE_STYLE, DEFAULT_SYSTEM_PROMPT)
  assert.equal(migratePrompt(DEFAULT_PROMPT_BEFORE_STYLE), DEFAULT_SYSTEM_PROMPT)
  assert.match(migratePrompt(DEFAULT_PROMPT_BEFORE_STYLE), /no em dashes\.$/)
  // Already current: unchanged, so a restart writes nothing.
  assert.equal(migratePrompt(DEFAULT_SYSTEM_PROMPT), DEFAULT_SYSTEM_PROMPT)
  // Any change by the owner, even a trailing one, keeps their words.
  for (const custom of [`${DEFAULT_PROMPT_BEFORE_STYLE}\nAlways answer in French.`, `${DEFAULT_PROMPT_BEFORE_STYLE} `, 'You are my helper.']) assert.equal(migratePrompt(custom), custom)
})

test('an untouched default with an older block sentence is brought fully up to date', () => {
  const [from, to] = PROMPT_MIGRATIONS[0]
  assert.equal(migratePrompt(DEFAULT_PROMPT_BEFORE_STYLE.replace(to, from)), DEFAULT_SYSTEM_PROMPT)
})

test('the 2026-12-03 default (own identity, old style line) becomes the current one, once', () => {
  const old = DEFAULT_SYSTEM_PROMPT.replace(IDENTITY_INTRO, 'You are an agent with your own atproto identity.').replace(STYLE_RULE, "Write plainly, and don't use em dashes.")
  assert.notEqual(old, DEFAULT_SYSTEM_PROMPT)
  assert.equal(migratePrompt(old), DEFAULT_SYSTEM_PROMPT)
  assert.equal(migratePrompt(migratePrompt(old)), DEFAULT_SYSTEM_PROMPT)
})
