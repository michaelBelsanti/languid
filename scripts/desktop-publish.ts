// The official Desktop release. Only the Mac signs, and only from its own build outputs.
// The separate publish process verifies the signatures and the files served by the host.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as cbor from '@ipld/dag-cbor'
import { CID } from 'multiformats/cid'
import { create as digest } from 'multiformats/hashes/digest'
import { tid } from '../src/atproto/tid.ts'
import { newerVersion } from '../src/client-release.ts'
import { changelogUrl, releaseNotes, releaseTag, versionPattern } from './desktop-notes.ts'

const did = 'did:plc:ip5vhk6xvdfjdm2ls7rzaxat'
const pds = 'https://pds.languid.ai/xrpc/com.atproto.'
const name = 'languid-desktop'
const channel = `${name}:latest`
const uri = (kind: string, key: string) => `at://${did}/software.release.${kind}/${key}`
const project = uri('project', name)
const dist = 'desktop/target/release-dist'
const targets = [
  ['macos', 'arm64', 'macos-arm64.zip'],
  ['linux', 'amd64', 'linux-x86_64.tar.gz'],
  ['windows', 'amd64', 'windows-x86_64.zip'],
] as const
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest()
const cid = (hash: Uint8Array, codec: number) => CID.createV1(codec, digest(0x12, hash)).toString()
const recordCid = (value: object) => cid(sha(cbor.encode(value)), cbor.code)
const swift = (op: string, input?: Buffer) => execFileSync('/usr/bin/swift', ['desktop/scripts/release-key.swift', op], { input, encoding: 'utf8' }).trim()
const pinned = () => readFileSync('desktop/release/public-key.txt', 'utf8').trim()
function publicKey() {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(pinned(), 'base64').toString('base64url') }, format: 'jwk' })
}

// Reconstruct every field from the expected release and actual bytes, even on retries.
export function manifestFor(version: string, read: (file: string) => Buffer, key: KeyObject,
  signatureFor: (input: Buffer, index: number) => string) {
  assert(versionPattern.test(version), 'invalid version')
  const artifacts = targets.map(([os, arch, suffix], index) => {
    const fileName = `${name}-${version}-${suffix}`
    const url = `https://languid.ai/desktop/files/${fileName}`
    const bytes = read(fileName)
    const size = bytes.length
    assert(size > 0 && size <= 64 * 1024 * 1024, 'archive size outside the update limit')
    const hash = sha(bytes), sha256 = hash.toString('hex'), raw = cid(hash, 0x55)
    const message = Buffer.from(['languid-desktop-release-v1', project, 'latest', version, os, arch,
      fileName, url, String(size), raw, sha256, ''].join('\n'))
    const signature = signatureFor(message, index)
    const sig = Buffer.from(signature, 'base64')
    assert(sig.length === 64 && sig.toString('base64') === signature && verify(null, message, key, sig), `bad signature for ${fileName}`)
    return { $type: 'software.release.defs#httpArtifact', fileName, url, size, cid: raw,
      target: { os, architectures: [arch] }, metadata: [{ $type: 'ai.languid.desktop.signature', sha256, signature }] }
  })
  return { $type: 'software.release.manifest', project, artifacts }
}
type Manifest = ReturnType<typeof manifestFor>
type Ref = { uri: string; cid: string }
type Entry = Ref & { value: Record<string, unknown> }
type Read = (kind: string, key: string) => Promise<Entry | null>
const ref = (kind: string, key: string, value: object) => ({ uri: uri(kind, key), cid: recordCid(value) })
const write = (kind: string, rkey: string, value: object, update = false) => ({
  $type: `com.atproto.repo.applyWrites#${update ? 'update' : 'create'}`, collection: `software.release.${kind}`, rkey, value,
})

// Never rewrite a manifest or a version. A lost acknowledgement is safe to retry.
export async function plan(version: string, manifest: Manifest, read: Read, commit: string) {
  const changelog = changelogUrl(version, commit)
  const key = `${name}:${version}`
  const [existing, current, previous] = await Promise.all([read('project', name), read('channel', channel), read('version', key)])
  const projectValue = { $type: 'software.release.project', name }
  if (existing) assert.deepEqual(existing.value, projectValue, 'unexpected project or rename')
  else assert(!current && !previous, 'missing project')
  if (current) {
    const head = current.value.version as Ref
    const prefix = uri('version', `${name}:`)
    assert(current.value.project === project && current.value.name === 'latest' && head.uri.startsWith(prefix))
    const last = head.uri.slice(prefix.length)
    assert(versionPattern.test(last) && (newerVersion(version, last) || (version === last && previous)), 'refusing rollback or missing current version')
  }
  if (previous) {
    const link = previous.value.manifest as Ref
    const id = link.uri.slice(uri('manifest', '').length)
    assert(/^[234567abcdefghij][a-z2-7]{12}$/.test(id))
    assert.deepEqual(link, ref('manifest', id, manifest), 'this version already names different bytes')
    assert.deepEqual((await read('manifest', id))?.value, manifest)
    assert.deepEqual(previous.value, { $type: 'software.release.version', project, version, manifest: link, changelog })
    assert.deepEqual(current?.value.version, ref('version', key, previous.value), 'existing version is not latest')
    return []
  }
  const id = tid()
  const stamp = { $type: 'software.release.version', project, version, manifest: ref('manifest', id, manifest), changelog }
  const latest = { $type: 'software.release.channel', name: 'latest', project, version: ref('version', key, stamp) }
  return [...(existing ? [] : [write('project', name, projectValue)]), write('manifest', id, manifest),
    write('version', key, stamp), write('channel', channel, latest, !!current)]
}

async function request(method: string, params: Record<string, string>, post?: object, token?: string) {
  const url = new URL(pds + method)
  url.search = new URLSearchParams(params).toString()
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000),
    ...(post ? { method: 'POST', body: JSON.stringify(post), headers: {
      'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}),
    } } : {}),
  })
  const json = await response.json() as Record<string, unknown>
  if (method === 'repo.getRecord' && response.status === 400 && json.error === 'RecordNotFound') return null
  if (!response.ok) throw new Error(`${method} failed (${response.status}, ${String(json.error).slice(0, 60)})`)
  return json
}
const getRecord: Read = async (kind, rkey) => {
  const entry = await request('repo.getRecord', { repo: did, collection: `software.release.${kind}`, rkey }) as Entry | null
  if (entry) assert(entry.uri === uri(kind, rkey) && entry.cid === recordCid(entry.value) && entry.value.$type === `software.release.${kind}`, 'bad record or CID')
  return entry
}
async function login() {
  const password = process.env.ATCR_APP_PASSWORD
  assert(process.env.LANGUID_BRAND_HANDLE === 'languid.ai' && password, 'missing brand release credentials')
  const session = await request('server.createSession', {}, { identifier: 'languid.ai', password })
  assert(session?.did === did && session.handle === 'languid.ai' && typeof session.accessJwt === 'string', 'wrong publisher')
  return session.accessJwt
}
async function checkDownloads(manifest: Manifest) {
  for (const a of manifest.artifacts) {
    const response = await fetch(a.url, { redirect: 'error', signal: AbortSignal.timeout(60000), headers: { 'accept-encoding': 'identity' } })
    assert(response.status === 200 && response.body && Number(response.headers.get('content-length')) === a.size, `wrong download: ${a.fileName}`)
    const h = createHash('sha256')
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      assert(size <= a.size)
      h.update(chunk)
    }
    assert(size === a.size && h.digest('hex') === a.metadata[0].sha256, `wrong bytes: ${a.fileName}`)
    console.log('verified', a.fileName, a.cid)
  }
}
async function main() {
  const [, , op, version] = process.argv
  assert(versionPattern.test(version) && readFileSync('desktop/Cargo.toml', 'utf8').includes(`\nversion = "${version}"\n`))
  const file = join(dist, `signed-${version}.json`)
  const read = (f: string) => readFileSync(join(dist, f))
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const notes = releaseNotes(version, commit)
  if (op === 'notes') {
    releaseTag(notes, commit, 'check')
    console.log('checked', notes.tag, notes.url)
    return
  }
  if (op === 'preflight') {
    assert.equal(swift('public'), pinned(), 'key does not match the shipped public key')
    await login()
    console.log('release key and publisher verified')
    return
  }
  if (op === 'sign') {
    const manifest = manifestFor(version, read, publicKey(), (input) => swift('sign', input))
    writeFileSync(file, JSON.stringify(manifest) + '\n', { flag: 'wx' })
    return
  }
  assert(op === 'publish' || op === 'verify' || op === 'check' || op === 'tag')
  const signed: Manifest = JSON.parse(readFileSync(file, 'utf8'))
  const manifest = manifestFor(version, read, publicKey(), (_, i) => signed.artifacts[i].metadata[0].signature)
  assert.deepEqual(signed, manifest)
  if (op === 'check') return
  // Tag separately from the credentialed PDS write. Only a verified, published build gets a tag.
  if (op === 'tag') {
    assert.equal((await plan(version, manifest, getRecord, commit)).length, 0, 'release not published')
    releaseTag(notes, commit, 'publish')
    console.log('verified', notes.tag, notes.url)
    return
  }
  await checkDownloads(manifest)
  // Pin the whole repo revision before reading any mutable pointers, including on first publish.
  const swapCommit = (await request('sync.getLatestCommit', { did }))?.cid
  assert(typeof swapCommit === 'string' && swapCommit.length > 0)
  const writes = await plan(version, manifest, getRecord, commit)
  if (writes.length) {
    assert(op === 'publish', 'release not published')
    await request('repo.applyWrites', {}, { repo: did, swapCommit, writes }, await login())
    assert.equal((await plan(version, manifest, getRecord, commit)).length, 0)
  }
  if (op === 'verify') releaseTag(notes, commit, 'verify')
  console.log('verified', uri('version', `${name}:${version}`), uri('channel', channel), notes.url)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
