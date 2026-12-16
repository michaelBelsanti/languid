// A query (an XRPC GET) whose connection dropped or never opened is tried again, twice, after a short jittered wait.
// Prod's errors on 2026-12-15 were mostly undici's "other side closed" (UND_ERR_SOCKET) and connect timeouts on PDS
// reads (message.record, approval.list, memory.searchRecords): a pooled keep-alive socket the PDS or its proxy had
// already closed. Only reads: a procedure (POST) may have landed before its connection dropped, so it is never repeated
// here (writes that are safe to repeat opt in through withRateLimitPatience's `idempotent`).

/** Codes that mean the connection failed before any answer: a reset or closed socket, or one that never opened. */
const DROPPED = new Set(['UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN'])

export const READ_RETRIES = 2

/** Whether `e` (what fetch threw) is a dropped or refused connection: its code, or its cause's, says so. */
export function droppedConnection(e: unknown): boolean {
  for (let x: unknown = e, depth = 0; x && typeof x === 'object' && depth < 4; x = (x as { cause?: unknown }).cause, depth++) {
    const code = (x as { code?: unknown }).code
    if (typeof code === 'string' && DROPPED.has(code)) return true
    if ((x as { name?: unknown }).name === 'AbortError' || (x as { name?: unknown }).name === 'TimeoutError') return false
  }
  return false
}

/**
 * `send` (one fetch of a query), again up to READ_RETRIES times when it threw a dropped connection. A non-GET, an
 * aborted signal, or any other error goes straight to the caller. Waits about 150ms, then 450ms, with jitter.
 */
export async function retryRead<T>(method: string | undefined, send: () => Promise<T>, o: { signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  if ((method ?? 'GET').toUpperCase() !== 'GET') return send()
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)))
  for (let n = 0; ; n++) {
    try {
      return await send()
    } catch (e) {
      if (n >= READ_RETRIES || o.signal?.aborted || !droppedConnection(e)) throw e
      await sleep(150 * 3 ** n + Math.floor(Math.random() * 100))
    }
  }
}
