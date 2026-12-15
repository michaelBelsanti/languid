// Local runner settings. Never sign in, contact a service or guess between accounts.
import crypto from 'node:crypto'
import path from 'node:path'
import { JobManager } from './jobs.ts'
import { rexStatus, setRexEnabled } from './rex.ts'
import { home, registrations, type Registration, type State } from './state.ts'

/** Shared by `computer run` and `computer rex`. A join code uses the original jobs directory. */
export function runnerJobs(r: Pick<Registration, 'did' | 'serviceUrl'>) {
  if (!r.did) return new JobManager()
  const key = crypto.createHash('sha256').update(r.did + r.serviceUrl).digest('hex').slice(0, 8)
  return new JobManager(path.join(home(), `jobs-${key}`))
}

type Selector = { as?: string; url?: string; joined?: boolean }

function selectRunner(state: State, { as, url, joined }: Selector) {
  let matches = registrations(state)
  if (!matches.length) throw new Error('Connect this computer first: languid computer setup')
  if (url !== undefined) {
    const exact = matches.filter((r) => r.serviceUrl === url)
    matches = exact.length ? exact : matches.filter((r) => r.serviceUrl.replace(/\/$/, '') === url.replace(/\/$/, ''))
  }
  if (joined) matches = matches.filter((r) => !r.did)
  if (as !== undefined) {
    const exact = matches.filter((r) => r.handle === as || r.did === as)
    matches = exact.length ? exact : matches.filter((r) => r.handle?.split('.')[0] === as)
  }
  if (!matches.length) throw new Error('No local runner matches. Check your account and service with: languid account list')
  if (matches.length > 1) throw new Error('Choose a local runner with --as <handle> or --joined. Add --url <service-url> if you use more than one service.')
  const { did, serviceUrl, name, handle } = matches[0]
  return { did, serviceUrl, name, handle }
}

export function rexInstallHint(platform: NodeJS.Platform) {
  if (platform === 'linux') return 'Install the Rex personal server as the user running Languid (--user): https://www.superlogical.com/rex/docs/linux/installation'
  if (platform === 'darwin') return 'Install and open Rex, then install the rex command-line tool for this user: https://www.superlogical.com/rex/docs/installation'
  return 'Rex jobs need macOS or Linux.'
}

export async function computerRex(state: State, action: 'on' | 'off' | 'status', selector: Selector) {
  const r = selectRunner(state, selector)
  const jobs = runnerJobs(r)
  const where = `${r.name} (${r.handle ? `${r.handle}, ` : ''}${new URL(r.serviceUrl).host})`
  let status = await rexStatus(jobs)
  if (!status) throw new Error(rexInstallHint(process.platform))
  if (action === 'on' && status === 'missing') throw new Error(rexInstallHint(process.platform))
  if (action !== 'status') {
    // Off must still clear the setting if Rex was uninstalled.
    await setRexEnabled(jobs, action === 'on')
    status = await rexStatus(jobs)
    if (action === 'off' && status === 'missing') status = 'off'
  }
  if (status === 'missing') return `Rex CLI missing on ${where}. ${rexInstallHint(process.platform)}`
  if (status === 'ready') return `Rex is ready on ${where}. In pi, use /rex to open a job.`
  return `Rex is off on ${where}.`
}
