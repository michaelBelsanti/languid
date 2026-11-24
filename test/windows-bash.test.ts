import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { windowsBash } from '../src/jobs.ts'

const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', USERPROFILE: 'C:\\Users\\jo' }

test('windowsBash prefers Git for Windows, then the PortableGit install.ps1 puts in ~\\.languid', () => {
  const installed = 'C:\\Program Files\\Git\\bin\\bash.exe'
  const ours = 'C:\\Users\\jo\\.languid\\git\\bin\\bash.exe'
  assert.equal(windowsBash(env, (p) => p === installed || p === ours), installed)
  assert.equal(windowsBash(env, (p) => p === ours), ours)
  assert.equal(windowsBash({ ...env, LANGUID_HOME: 'D:\\lh' }, (p) => p === 'D:\\lh\\git\\bin\\bash.exe'), 'D:\\lh\\git\\bin\\bash.exe')
})

test('install.ps1 checks Node and PortableGit downloads against their published SHA-256', () => {
  const ps1 = fs.readFileSync(new URL('../scripts/install.ps1', import.meta.url), 'utf8')
  assert.match(ps1, /SHASUMS256\.txt/)
  assert.match(ps1, /PortableGit-/)
  assert.ok(ps1.indexOf('function Get-Verified') < ps1.indexOf('function Install-OwnNode'))
  assert.match(ps1, /LANGUID_NO_TOOLS/)
})
