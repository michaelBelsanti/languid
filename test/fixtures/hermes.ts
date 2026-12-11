// A made-up Hermes Agent home: state.db as Hermes's schema has it (the columns the importer reads, and some it
// leaves out), and the same sessions as `hermes sessions export` writes them (JSONL, one session per line).

import fs from 'node:fs'
import path from 'node:path'

const S = (s: number) => Date.UTC(2026, 0, 2, 3, 4, s) / 1000
const JSON_CONTENT = '\u0000json:'
export const IMAGE = `data:image/png;base64,${'A'.repeat(4000)}`

type Msg = Record<string, unknown>

/** The sessions: a Telegram chat with a delegate call, its subagent's session, and a CLI session with one row undone. */
export function hermesSessions() {
  const parent = {
    id: '20260102_030400_aa11',
    source: 'telegram',
    model: 'anthropic/claude-sonnet-4',
    model_config: '{}',
    title: 'Plan the trip',
    started_at: S(0),
    ended_at: S(20),
    cwd: '/home/me',
    parent_session_id: null,
    system_prompt_hash: 'h1',
  }
  const child = { ...parent, id: '20260102_030406_bb22', source: 'subagent', title: null, started_at: S(6), ended_at: S(8), parent_session_id: parent.id, model_config: JSON.stringify({ _delegate_from: parent.id }), system_prompt_hash: null, system_prompt: 'You are a research subagent.' }
  const cli = { ...parent, id: '20260102_030430_cc33', source: 'cli', model: 'nous/hermes-5', title: null, started_at: S(30), ended_at: S(40), system_prompt_hash: null, system_prompt: null }
  const messages: Record<string, Msg[]> = {
    [parent.id]: [
      { role: 'user', content: [{ type: 'text', text: 'Plan a trip to Lisbon' }, { type: 'image_url', image_url: { url: IMAGE } }], timestamp: S(1) },
      { role: 'assistant', content: 'Let me look into it.', reasoning: 'Delegate the research.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'delegate_task', arguments: '{"goal":"find flights"}' } }], finish_reason: 'tool_calls', timestamp: S(2), api_content: 'x'.repeat(3000), reasoning_details: [{ type: 'reasoning.encrypted', data: 'y'.repeat(3000) }] },
      { role: 'tool', tool_call_id: 'call_1', tool_name: 'delegate_task', content: JSON.stringify({ results: [{ status: 'completed', session_id: child.id, summary: 'Flights from $400' }] }), timestamp: S(9) },
      { role: 'assistant', content: 'Flights start at $400.', finish_reason: 'stop', timestamp: S(10) },
      { role: 'user', content: 'Thanks', timestamp: S(11), active: 0, compacted: 1 },
    ],
    [child.id]: [
      { role: 'user', content: 'find flights', timestamp: S(6) },
      { role: 'assistant', content: 'Flights from $400', finish_reason: 'stop', timestamp: S(7) },
    ],
    [cli.id]: [
      { role: 'system', content: 'Context was compressed.', timestamp: S(30) },
      { role: 'user', content: 'Summary of earlier work: set up the repo.', _compressed_summary: 1, timestamp: S(30) },
      { role: 'user', content: '/model nous/hermes-5', timestamp: S(31), active: 0, compacted: 0 },
      { role: 'user', content: 'Run the tests', timestamp: S(32) },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'terminal', arguments: '{"command":"npm test"}' } }], timestamp: S(33) },
      { role: 'tool', tool_call_id: 'call_2', content: '3 passing', timestamp: S(34) },
      { role: 'assistant', content: 'All 3 pass.', timestamp: S(35) },
    ],
  }
  return { sessions: [parent, child, cli], messages, prompts: { h1: 'You are Hermes, a helpful agent.' } }
}

/** A Hermes home with state.db in it. */
export async function hermesHome(dir: string): Promise<string> {
  const { DatabaseSync } = await import('node:sqlite')
  const { sessions, messages, prompts } = hermesSessions()
  const db = new DatabaseSync(path.join(dir, 'state.db'))
  db.exec(`create table system_prompts (hash text primary key, prompt text not null);
    create table sessions (id text primary key, source text not null, user_id text, model text, model_config text, system_prompt text, system_prompt_hash text, parent_session_id text, started_at real not null, ended_at real, end_reason text, cwd text, title text, last_activity_at real, archived integer not null default 0);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_call_id text, tool_calls text, tool_name text, timestamp real not null, finish_reason text, reasoning text, reasoning_content text, reasoning_details text, api_content text, active integer not null default 1, compacted integer not null default 0, _compressed_summary integer not null default 0, message_uid text);`)
  for (const [hash, prompt] of Object.entries(prompts)) db.prepare('insert into system_prompts values (?, ?)').run(hash, prompt)
  const ins = db.prepare('insert into sessions (id, source, model, model_config, system_prompt, system_prompt_hash, parent_session_id, started_at, ended_at, cwd, title) values (?,?,?,?,?,?,?,?,?,?,?)')
  for (const s of sessions) ins.run(s.id, s.source, s.model, s.model_config, (s as { system_prompt?: string | null }).system_prompt ?? null, s.system_prompt_hash, s.parent_session_id, s.started_at, s.ended_at, s.cwd, s.title)
  const msg = db.prepare('insert into messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp, finish_reason, reasoning, reasoning_details, api_content, active, compacted, _compressed_summary, message_uid) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  for (const [sid, list] of Object.entries(messages)) {
    for (const m of list) {
      const content = typeof m.content === 'string' ? m.content : JSON_CONTENT + JSON.stringify(m.content)
      msg.run(sid, m.role as string, content, (m.tool_call_id as string) ?? null, m.tool_calls ? JSON.stringify(m.tool_calls) : null, (m.tool_name as string) ?? null, m.timestamp as number, (m.finish_reason as string) ?? null, (m.reasoning as string) ?? null, m.reasoning_details ? JSON.stringify(m.reasoning_details) : null, (m.api_content as string) ?? null, (m.active as number) ?? 1, (m.compacted as number) ?? 0, (m._compressed_summary as number) ?? 0, 'uid')
    }
  }
  db.close()
  return dir
}

/** The same sessions as `hermes sessions export` writes them: each row with its messages (ids, every column), one per line. */
export function hermesExport(): string {
  const { sessions, messages, prompts } = hermesSessions()
  let id = 0
  return sessions
    .map((s) => {
      const { system_prompt_hash, ...row } = s
      const prompt = (s as { system_prompt?: string | null }).system_prompt ?? (system_prompt_hash ? prompts[system_prompt_hash as keyof typeof prompts] : null)
      const rows = messages[s.id].map((m) => ({ id: ++id, session_id: s.id, tool_call_id: null, tool_calls: null, tool_name: null, finish_reason: null, reasoning: null, reasoning_details: null, codex_reasoning_items: null, api_content: null, display_kind: null, active: 1, compacted: 0, message_uid: 'uid', ...m }))
      return JSON.stringify({ ...row, model_config: JSON.parse(s.model_config), system_prompt: prompt, system_prompt_hash, message_count: rows.length, messages: rows, timings: {} })
    })
    .join('\n') + '\n'
}

export const writeHermesExport = (dir: string) => {
  const p = path.join(dir, 'hermes-export.jsonl')
  fs.writeFileSync(p, hermesExport())
  return p
}
