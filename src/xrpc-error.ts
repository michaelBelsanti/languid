// The error an XRPC method throws to answer with a status and an error name.

export class XrpcHttpError extends Error {
  status: number
  error: string
  constructor(status: number, error: string, message: string) {
    super(message)
    this.status = status
    this.error = error
  }
}

/** A 400 InvalidRequest. */
export const invalid = (message: string) => new XrpcHttpError(400, 'InvalidRequest', message)
/** A 409 NotWaiting: an answer for a call that no longer waits for one. */
export const notWaiting = (why: string) => new XrpcHttpError(409, 'NotWaiting', `that call is not waiting for an answer: ${why}`)
