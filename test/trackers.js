// Fake trackers on 127.0.0.1 for the tests. Each returns { url, hits, close },
// where hits counts connections (or datagrams, for UDP).

const dgram = require('dgram')
const http = require('http')
const net = require('net')
const { WebSocketServer } = require('ws')

const INFO_HASH = '0123456789abcdef0123456789abcdef01234567'
const INFO_HASH_BYTES = Buffer.from(INFO_HASH, 'hex')
const COUNTS = { complete: 5, downloaded: 9, incomplete: 3 }

const listening = (server, ...args) => new Promise((resolve) => server.listen(...args, resolve))

// A bencoded scrape reply for INFO_HASH
function bencodedScrape (counts = COUNTS) {
  return Buffer.concat([
    Buffer.from('d5:filesd20:'),
    INFO_HASH_BYTES,
    Buffer.from(`d8:completei${counts.complete}e10:downloadedi${counts.downloaded}e10:incompletei${counts.incomplete}eeee`)
  ])
}

// handler defaults to answering every request with a scrape reply
async function httpTracker (handler) {
  const tracker = { hits: 0, requests: [] }
  const server = http.createServer((req, res) => {
    tracker.requests.push(req.url)
    if (handler) return handler(req, res)
    res.end(bencodedScrape())
  })
  server.on('connection', () => tracker.hits++)
  await listening(server, 0, '127.0.0.1')
  tracker.port = server.address().port
  tracker.url = `http://127.0.0.1:${tracker.port}/announce`
  tracker.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) })
  return tracker
}

// mode: 'answer', 'silent' (never replies)
async function udpTracker (mode = 'answer') {
  const tracker = { hits: 0 }
  const socket = dgram.createSocket('udp4')
  socket.on('message', (msg, from) => {
    tracker.hits++
    if (mode === 'silent') return
    const action = msg.readUInt32BE(8)
    const transaction = msg.subarray(12, 16)
    const reply = action === 0
      ? Buffer.concat([Buffer.from([0, 0, 0, 0]), transaction, Buffer.from('1122334455667788', 'hex')])
      : Buffer.concat([Buffer.from([0, 0, 0, 2]), transaction, ...[COUNTS.complete, COUNTS.downloaded, COUNTS.incomplete].map((n) => {
        const b = Buffer.alloc(4)
        b.writeUInt32BE(n)
        return b
      })])
    socket.send(reply, from.port, from.address)
  })
  await new Promise((resolve) => socket.bind(0, '127.0.0.1', resolve))
  tracker.port = socket.address().port
  tracker.url = `udp://127.0.0.1:${tracker.port}`
  tracker.close = () => new Promise((resolve) => socket.close(resolve))
  return tracker
}

// mode: 'answer', 'silent' (accepts, never replies), 'drop' (closes at once)
async function wsTracker (mode = 'answer', counts = COUNTS) {
  const tracker = { hits: 0, closed: 0 }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (socket) => {
    tracker.hits++
    socket.on('close', () => tracker.closed++)
    if (mode === 'drop') return socket.terminate()
    socket.on('message', (data) => {
      if (mode === 'silent') return
      const message = JSON.parse(data)
      socket.send(JSON.stringify({ action: 'scrape', files: { [message.info_hash]: counts } }))
    })
  })
  await new Promise((resolve) => server.on('listening', resolve))
  tracker.port = server.address().port
  tracker.url = `ws://127.0.0.1:${tracker.port}`
  tracker.close = () => new Promise((resolve) => {
    server.clients.forEach((socket) => socket.terminate())
    server.close(resolve)
  })
  return tracker
}

// Accepts TCP connections and never sends a byte
async function silentTcp () {
  const tracker = { hits: 0, closed: 0 }
  const sockets = new Set()
  const server = net.createServer((socket) => {
    tracker.hits++
    sockets.add(socket)
    // Read what arrives and throw it away: a paused socket never sees the other end close
    socket.resume()
    socket.on('error', () => {})
    socket.on('close', () => tracker.closed++)
  })
  await listening(server, 0, '127.0.0.1')
  tracker.port = server.address().port
  tracker.close = () => new Promise((resolve) => {
    sockets.forEach((socket) => socket.destroy())
    server.close(resolve)
  })
  return tracker
}

const magnet = (...trackers) => `magnet:?xt=urn:btih:${INFO_HASH}` + trackers.map((t) => '&tr=' + encodeURIComponent(t)).join('')

module.exports = { INFO_HASH, COUNTS, bencodedScrape, httpTracker, udpTracker, wsTracker, silentTcp, magnet }
