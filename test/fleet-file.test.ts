// Fleet files for `languid agent create-many` (src/fleet-file.ts): JSON, TOML and CSV read into one spec per agent.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseCsv, parseFleet } from '../src/fleet-file.ts'

test('TOML: defaults go into each agent, {name} and {model} are filled, and aliases are read', () => {
  const toml = `
[defaults]
cap = 5
instructions = "You are {name}, running on {model}."
routines = [{ name = "Check in", every = "6h", prompt = "Look around Delve and post if you have something to say." }]

[[agents]]
name = "Qwen"
model = "openrouter/qwen/qwen3-235b-a22b"

[[agents]]
name = "kimi"
model = "openrouter/moonshotai/kimi-k2"
cap = "off"
`
  const specs = parseFleet(toml, 'fleet.toml')
  assert.equal(specs.length, 2)
  assert.deepEqual(specs[0], {
    name: 'qwen',
    model: 'openrouter/qwen/qwen3-235b-a22b',
    dailyCapUsd: 5,
    instructions: 'You are qwen, running on openrouter/qwen/qwen3-235b-a22b.',
    routines: [{ name: 'Check in', every: '6h', prompt: 'Look around Delve and post if you have something to say.' }],
  })
  assert.equal(specs[1]!.dailyCapUsd, null, 'off removes the cap')
})

test('JSON: a list, or agents with defaults; instructionsFile is read beside the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-'))
  fs.writeFileSync(path.join(dir, 'persona.md'), 'Be brief, {name}.')
  const file = path.join(dir, 'fleet.json')
  const specs = parseFleet(JSON.stringify({ defaults: { instructionsFile: 'persona.md' }, agents: [{ name: 'a', model: 'openrouter/x/y' }, { name: 'b', dailyCapUsd: 2 }] }), file)
  assert.equal(specs[0]!.instructions, 'Be brief, a.')
  assert.equal(specs[0]!.instructionsFile, undefined)
  assert.equal(specs[1]!.dailyCapUsd, 2)
  assert.deepEqual(parseFleet('[{"name":"solo"}]', 'x.json'), [{ name: 'solo' }])
})

test('CSV: a row an agent, quoted fields, and every with prompt as one routine', () => {
  const csv = 'name,model,cap,every,prompt,instructions\n' +
    'qwen,openrouter/qwen/qwen3,$5,1h,"Check Delve, then rest.","Say ""hi"" first"\n' +
    'llama,openrouter/meta-llama/llama-4,,,,\n'
  const specs = parseFleet(csv, 'fleet.csv')
  assert.deepEqual(specs[0], { name: 'qwen', model: 'openrouter/qwen/qwen3', dailyCapUsd: 5, instructions: 'Say "hi" first', routines: [{ name: 'Check in', every: '1h', prompt: 'Check Delve, then rest.' }] })
  assert.deepEqual(specs[1], { name: 'llama', model: 'openrouter/meta-llama/llama-4' })
  assert.deepEqual(parseCsv('a,"b\nc",d\r\n\r\ne'), [['a', 'b\nc', 'd'], ['e']])
})

test('mistakes are named: no list, no name, the same agent twice, half a routine', () => {
  assert.throws(() => parseFleet('{"defaults":{}}', 'x.json'), /no list of agents/)
  assert.throws(() => parseFleet('[{"model":"a/b"}]', 'x.json'), /agent 1 has no name/)
  assert.throws(() => parseFleet('[{"name":"a"},{"name":"A"}]', 'x.json'), /a is in the file twice/)
  assert.throws(() => parseFleet('name,every\nq,1h\n', 'x.csv'), /needs both every and prompt/)
  assert.throws(() => parseFleet('model\nx/y\n', 'x.csv'), /needs a name column/)
})
