// Saved system prompts: an untouched earlier default becomes the current one; anything the owner changed stays.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_PROMPT_BEFORE_STYLE, DEFAULT_SYSTEM_PROMPT, migratePrompt, PROMPT_MIGRATIONS } from '../src/tools.ts'

test('the default before the style rule gains it; customized and current prompts stay', () => {
  assert.notEqual(DEFAULT_PROMPT_BEFORE_STYLE, DEFAULT_SYSTEM_PROMPT)
  assert.equal(migratePrompt(DEFAULT_PROMPT_BEFORE_STYLE), DEFAULT_SYSTEM_PROMPT)
  assert.match(migratePrompt(DEFAULT_PROMPT_BEFORE_STYLE), /don't use em dashes\.$/)
  // Already current: unchanged, so a restart writes nothing.
  assert.equal(migratePrompt(DEFAULT_SYSTEM_PROMPT), DEFAULT_SYSTEM_PROMPT)
  // Any change by the owner, even a trailing one, keeps their words.
  for (const custom of [`${DEFAULT_PROMPT_BEFORE_STYLE}\nAlways answer in French.`, `${DEFAULT_PROMPT_BEFORE_STYLE} `, 'You are my helper.']) assert.equal(migratePrompt(custom), custom)
})

test('an untouched default with an older block sentence is brought fully up to date', () => {
  const [from, to] = PROMPT_MIGRATIONS[0]
  assert.equal(migratePrompt(DEFAULT_PROMPT_BEFORE_STYLE.replace(to, from)), DEFAULT_SYSTEM_PROMPT)
})
