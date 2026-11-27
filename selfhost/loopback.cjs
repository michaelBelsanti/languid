// Preloaded (`node --require`) into the PDS and PLC that `languid server` runs: both call
// server.listen(port) with no host, which listens on every interface. This puts a host of
// LANGUID_LISTEN_HOST (127.0.0.1 by default) on those calls, so nothing else on the network reaches them.
const net = require('node:net')
const host = process.env.LANGUID_LISTEN_HOST || '127.0.0.1'
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...args) {
  if (typeof args[0] === 'number' && (args.length === 1 || typeof args[1] === 'function')) args.splice(1, 0, host)
  else if (args[0] && typeof args[0] === 'object' && args[0].port !== undefined && !args[0].host && !args[0].path) args[0] = { ...args[0], host }
  return listen.apply(this, args)
}
