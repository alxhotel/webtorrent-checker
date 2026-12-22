// Scrape one tracker: ask it how many seeders and leechers a torrent has.
//
// One function per tracker protocol. Each takes the tracker's URL, the 20-byte
// info hash and { signal, isAllowed, decode }, and resolves with
// { complete, incomplete, downloaded }. Each one:
//   - only connects to addresses isAllowed() accepts (see addresses.js),
//   - never follows redirects,
//   - closes its socket when it settles or when the signal aborts.

const crypto = require('crypto')
const dgram = require('dgram')
const http = require('http')
const https = require('https')
const net = require('net')
const WebSocket = require('ws')

const { resolvePublic, guardedLookup, notAllowed } = require('./addresses')

const USER_AGENT = 'webtorrent-checker (+https://checker.openwebtorrent.com)'
// A scrape reply for one torrent is well under 1 kB
const MAX_RESPONSE_BYTES = 64 * 1024
const UDP_CONNECT_MAGIC = Buffer.from('0000041727101980', 'hex')

// An error whose message is safe and useful to show to whoever asked
class TrackerError extends Error {
  constructor (message) {
    super(message)
    this.expose = true
  }
}

const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0)

// The counts of the first (and only) torrent in a scrape reply's "files"
function countsOf (reply) {
  if (!reply || typeof reply !== 'object') throw new TrackerError('Invalid tracker response')
  if (reply['failure reason']) throw new TrackerError('Tracker refused the scrape')
  const files = reply.files
  const entry = (files && typeof files === 'object' && Object.values(files)[0]) || {}
  return {
    complete: count(entry.complete),
    incomplete: count(entry.incomplete),
    downloaded: count(entry.downloaded)
  }
}

// A host as net and dns want it: IPv6 literals without their brackets
const hostOf = (url) => url.hostname.replace(/^\[|\]$/g, '')

// Literal addresses skip the DNS lookup, so they are checked here
function checkLiteral (host, isAllowed) {
  if (net.isIP(host) && !isAllowed(host)) throw notAllowed()
}

function scrapeHttp (url, infoHash, { signal, isAllowed, decode }) {
  return new Promise((resolve, reject) => {
    // BEP 48: the scrape URL exists only if the last path segment starts with "announce"
    const match = /\/announce([^/]*)$/.exec(url.pathname)
    if (!match) throw new TrackerError('Tracker does not support scrape')
    const host = hostOf(url)
    checkLiteral(host, isAllowed)

    // The info hash is raw bytes, percent-encoded one by one
    const escaped = Array.from(infoHash, (b) => '%' + b.toString(16).padStart(2, '0')).join('')
    const path = url.pathname.slice(0, match.index) + '/scrape' + match[1] +
      (url.search ? url.search + '&' : '?') + 'info_hash=' + escaped

    const req = (url.protocol === 'https:' ? https : http).request({
      hostname: host,
      port: url.port || undefined,
      path,
      method: 'GET',
      agent: false,
      lookup: guardedLookup(isAllowed),
      signal,
      headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'identity' }
    }, (res) => {
      if (res.statusCode !== 200) {
        req.destroy()
        return reject(new TrackerError('Tracker answered with HTTP ' + res.statusCode))
      }
      const chunks = []
      let size = 0
      res.on('error', reject)
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) {
          req.destroy()
          return reject(new TrackerError('Tracker response too large'))
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        try {
          resolve(countsOf(decode(Buffer.concat(chunks))))
        } catch (err) {
          reject(err.expose ? err : new TrackerError('Invalid tracker response'))
        }
      })
    })
    req.on('error', reject)
    req.end()
  })
}

// BEP 15: a "connect" exchange to get a connection id, then the scrape
function scrapeUdp (url, infoHash, { signal, isAllowed }) {
  return new Promise((resolve, reject) => {
    const port = Number(url.port)
    if (!(port > 0 && port < 65536)) throw new TrackerError('Tracker URL has no port')

    resolvePublic(hostOf(url), isAllowed).then(({ address, family }) => {
      if (signal.aborted) return reject(new TrackerError('Timed out'))

      const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4')
      const transaction = crypto.randomBytes(4)
      let connected = false

      const done = (err, result) => {
        signal.removeEventListener('abort', onAbort)
        socket.removeAllListeners()
        socket.on('error', () => {})
        try { socket.close() } catch (e) {}
        if (err) reject(err)
        else resolve(result)
      }
      const onAbort = () => done(new TrackerError('Timed out'))
      signal.addEventListener('abort', onAbort)

      const u32 = (n) => {
        const b = Buffer.alloc(4)
        b.writeUInt32BE(n)
        return b
      }
      const send = (message) => socket.send(message, (err) => { if (err) done(err) })

      socket.on('error', done)
      // A connected socket only receives datagrams from that address and port
      socket.on('message', (msg) => {
        if (msg.length < 8 || !msg.subarray(4, 8).equals(transaction)) return
        const action = msg.readUInt32BE(0)
        if (action === 3) return done(new TrackerError('Tracker refused the scrape'))
        if (!connected && action === 0 && msg.length >= 16) {
          connected = true
          send(Buffer.concat([msg.subarray(8, 16), u32(2), transaction, infoHash]))
        } else if (connected && action === 2 && msg.length >= 20) {
          done(null, {
            complete: msg.readUInt32BE(8),
            downloaded: msg.readUInt32BE(12),
            incomplete: msg.readUInt32BE(16)
          })
        }
      })
      socket.connect(port, address, () => send(Buffer.concat([UDP_CONNECT_MAGIC, u32(0), transaction])))
    }, reject)
  })
}

// WebTorrent trackers: one JSON message each way over a websocket
function scrapeWs (url, infoHash, { signal, isAllowed }) {
  return new Promise((resolve, reject) => {
    checkLiteral(hostOf(url), isAllowed)

    const socket = new WebSocket(url.href, {
      lookup: guardedLookup(isAllowed),
      followRedirects: false,
      perMessageDeflate: false,
      maxPayload: MAX_RESPONSE_BYTES,
      headers: { 'user-agent': USER_AGENT }
    })

    const done = (err, result) => {
      signal.removeEventListener('abort', onAbort)
      socket.removeAllListeners()
      socket.on('error', () => {})
      socket.terminate()
      if (err) reject(err)
      else resolve(result)
    }
    const onAbort = () => done(new TrackerError('Timed out'))
    signal.addEventListener('abort', onAbort)

    socket.on('open', () => {
      // WebTorrent trackers take the info hash as a string of raw bytes
      socket.send(JSON.stringify({ action: 'scrape', info_hash: infoHash.toString('binary') }))
    })
    socket.on('message', (data) => {
      let reply
      try {
        reply = JSON.parse(data.toString())
      } catch (err) {
        return done(new TrackerError('Invalid tracker response'))
      }
      // Anything else (an announce reply, say) isn't an answer to the scrape
      if (!reply || (reply.action !== 'scrape' && !reply['failure reason'])) return
      try {
        done(null, countsOf(reply))
      } catch (err) {
        done(err)
      }
    })
    socket.on('unexpected-response', (req, res) => done(new TrackerError('Tracker answered with HTTP ' + res.statusCode)))
    socket.on('error', done)
    socket.on('close', () => done(new TrackerError('Tracker closed the connection')))
  })
}

const scrapers = {
  'http:': scrapeHttp,
  'https:': scrapeHttp,
  'udp:': scrapeUdp,
  'ws:': scrapeWs,
  'wss:': scrapeWs
}

module.exports = { scrapers, TrackerError }
