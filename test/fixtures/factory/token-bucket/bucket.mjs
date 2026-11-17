const positive = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0
export class TokenBucket {
  constructor({ capacity, refillPerSecond, now = Date.now }) {
    if (!positive(capacity) || !positive(refillPerSecond)) throw new RangeError('capacity and refillPerSecond must be positive')
    Object.assign(this, { capacity, rate: refillPerSecond, now, tokens: capacity, at: now() })
  }
  #refill() {
    const t = this.now()
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.at) / 1000) * this.rate)
    this.at = t
  }
  #check(n) {
    if (!(n > 0) || n > this.capacity) throw new RangeError(`n must be in (0, ${this.capacity}]`)
  }
  available() {
    this.#refill()
    return this.tokens
  }
  tryTake(n = 1) {
    this.#check(n)
    this.#refill()
    if (this.tokens < n) return false
    this.tokens -= n
    return true
  }
  waitTime(n = 1) {
    this.#check(n)
    this.#refill()
    return Math.max(0, ((n - this.tokens) / this.rate) * 1000)
  }
}
