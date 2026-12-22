const { test } = require('node:test')
const assert = require('node:assert')

const { checkHealth, InvalidRequest } = require('../server/health')
const { INFO_HASH, COUNTS, bencodedScrape, httpTracker, udpTracker, wsTracker, silentTcp, magnet } = require('./trackers')

// The fake trackers are on 127.0.0.1, which the checker refuses by default
const local = { isAllowed: () => true, timeout: 500 }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const answered = (tracker) => ({ tracker: tracker.url, seeds: COUNTS.complete, peers: COUNTS.incomplete, downloads: COUNTS.downloaded })

test('scrapes HTTP, UDP and WebSocket trackers', async (t) => {
  const trackers = [await httpTracker(), await udpTracker(), await wsTracker()]
  t.after(() => Promise.all(trackers.map((tracker) => tracker.close())))

  const health = await checkHealth(magnet(...trackers.map((tracker) => tracker.url)), local)
  assert.strictEqual(health.seeds, COUNTS.complete)
  assert.strictEqual(health.peers, COUNTS.incomplete)
  assert.strictEqual(health.extra.length, 3)
  health.extra.forEach((info, i) => {
    assert.strictEqual(typeof info.response_time, 'number')
    delete info.response_time
    assert.deepStrictEqual(info, answered(trackers[i]))
  })

  // The HTTP scrape goes to /scrape with the info hash as escaped bytes
  const escaped = INFO_HASH.match(/../g).map((byte) => '%' + byte).join('')
  assert.deepStrictEqual(trackers[0].requests, ['/scrape?info_hash=' + escaped])
})

test('reports the highest count any tracker gives, per network', async (t) => {
  const counting = (complete, incomplete) => httpTracker((req, res) => res.end(bencodedScrape({ complete, incomplete, downloaded: 0 })))
  const trackers = [
    await counting(2, 40),
    await counting(90, 7),
    await wsTracker('answer', { complete: 4, incomplete: 1, downloaded: 0 }),
    await wsTracker('answer', { complete: 3, incomplete: 6, downloaded: 0 }),
    await wsTracker('drop')
  ]
  t.after(() => Promise.all(trackers.map((tracker) => tracker.close())))

  const health = await checkHealth(magnet(...trackers.map((tracker) => tracker.url)), local)
  assert.deepStrictEqual(health.bittorrent, { seeds: 90, peers: 40, trackers: 2 })
  assert.deepStrictEqual(health.webtorrent, { seeds: 4, peers: 6, trackers: 2 })
  assert.deepStrictEqual([health.seeds, health.peers], [90, 40])
})

test('a network no tracker answered for has no counts', async (t) => {
  const tracker = await httpTracker()
  const dropping = await wsTracker('drop')
  t.after(() => Promise.all([tracker.close(), dropping.close()]))

  const health = await checkHealth(magnet(tracker.url, dropping.url), local)
  assert.deepStrictEqual(health.bittorrent, { seeds: COUNTS.complete, peers: COUNTS.incomplete, trackers: 1 })
  assert.deepStrictEqual(health.webtorrent, { seeds: 0, peers: 0, trackers: 0 })
})

test('trackers on the server itself are refused, without contacting them', async (t) => {
  const trackers = [await httpTracker(), await udpTracker(), await wsTracker()]
  t.after(() => Promise.all(trackers.map((tracker) => tracker.close())))

  const urls = [
    ...trackers.map((tracker) => tracker.url),
    // Other spellings of the same address
    `http://localhost:${trackers[0].port}/announce`,
    `http://2130706433:${trackers[0].port}/announce`,
    `http://[::ffff:127.0.0.1]:${trackers[0].port}/announce`,
    `udp://localhost:${trackers[1].port}`,
    `ws://localhost:${trackers[2].port}`,
    'http://10.0.0.1/announce',
    'http://169.254.169.254/announce',
    'ws://[::1]:9/'
  ]
  const health = await checkHealth(magnet(...urls), { timeout: 500 })
  assert.deepStrictEqual(health.extra.map((info) => info.error), urls.map(() => 'Address not allowed'))
  assert.deepStrictEqual(trackers.map((tracker) => tracker.hits), [0, 0, 0])
})

test('redirects are not followed', async (t) => {
  const target = await httpTracker()
  const redirecting = await httpTracker((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${target.port}/scrape` })
    res.end()
  })
  t.after(() => Promise.all([target.close(), redirecting.close()]))

  const health = await checkHealth(magnet(redirecting.url), local)
  assert.deepStrictEqual(health.extra, [{ tracker: redirecting.url, error: 'Tracker answered with HTTP 302' }])
  assert.strictEqual(target.hits, 0)
})

test('trackers that never answer time out, and their sockets are closed', async (t) => {
  const tcp = await silentTcp()
  const udp = await udpTracker('silent')
  const ws = await wsTracker('silent')
  t.after(() => Promise.all([tcp.close(), udp.close(), ws.close()]))

  const urls = [`http://127.0.0.1:${tcp.port}/announce`, `ws://127.0.0.1:${tcp.port}`, udp.url, ws.url]
  const started = Date.now()
  const health = await checkHealth(magnet(...urls), { ...local, timeout: 300 })
  assert.ok(Date.now() - started < 1500, 'answers at the timeout')
  assert.deepStrictEqual(health.extra, urls.map((tracker) => ({ tracker, error: 'Timed out' })))
  assert.strictEqual(health.seeds, 0)

  await wait(200)
  assert.deepStrictEqual([tcp.hits, tcp.closed], [2, 2], 'both TCP connections were closed')
  assert.deepStrictEqual([ws.hits, ws.closed], [1, 1], 'the websocket was closed')
})

test('a websocket tracker that drops the connection is reported once, not retried', async (t) => {
  // The old tracker client reconnected later and crashed the process
  const ws = await wsTracker('drop')
  t.after(() => ws.close())

  const health = await checkHealth(magnet(ws.url), local)
  assert.deepStrictEqual(health.extra, [{ tracker: ws.url, error: 'Tracker closed the connection' }])
  await wait(300)
  assert.strictEqual(ws.hits, 1)
})

test('bad tracker replies are errors', async (t) => {
  const garbage = await httpTracker((req, res) => res.end('<html>not bencode</html>'))
  const huge = await httpTracker((req, res) => res.end(Buffer.alloc(200 * 1024, 'x')))
  const failing = await httpTracker((req, res) => res.end('d14:failure reason5:nope!e'))
  const missing = await httpTracker((req, res) => { res.statusCode = 404; res.end() })
  t.after(() => Promise.all([garbage, huge, failing, missing].map((tracker) => tracker.close())))

  const health = await checkHealth(magnet(garbage.url, huge.url, failing.url, missing.url), local)
  assert.deepStrictEqual(health.extra.map((info) => info.error), [
    'Invalid tracker response',
    'Tracker response too large',
    'Tracker refused the scrape',
    'Tracker answered with HTTP 404'
  ])
})

test('trackers that cannot be scraped are reported', async () => {
  const urls = ['http://127.0.0.1:1/announce', 'http://example.invalid/announce', 'http://1.1.1.1/not-announce', 'ftp://1.1.1.1/', 'udp://1.1.1.1', 'not a url']
  const health = await checkHealth(magnet(...urls), local)
  assert.deepStrictEqual(health.extra.map((info) => info.error), [
    'Could not connect to the tracker',
    'Tracker not found',
    'Tracker does not support scrape',
    'Unsupported tracker protocol',
    'Tracker URL has no port',
    'Invalid tracker URL'
  ])
})

test('only the first trackers of a magnet link are scraped', async (t) => {
  const tracker = await httpTracker()
  t.after(() => tracker.close())

  // Duplicates and empty trackers ("&tr=") don't count
  const urls = [tracker.url, tracker.url, '', ' ']
  for (let i = 0; i < 30; i++) urls.push(`http://127.0.0.1:${tracker.port}/${i}/announce`)
  const health = await checkHealth(magnet(...urls), { ...local, maxTrackers: 20 })
  assert.strictEqual(health.extra.length, 20)
  assert.strictEqual(health.skipped_trackers, 11)
  assert.strictEqual(tracker.requests.length, 20)
  assert.strictEqual(health.seeds, COUNTS.complete)
})

test('invalid magnet links are rejected', async () => {
  await assert.rejects(checkHealth('hello', local), InvalidRequest)
  await assert.rejects(checkHealth(`magnet:?xt=urn:btih:${INFO_HASH}`, local), { message: 'No trackers found' })
  await assert.rejects(checkHealth(`magnet:?xt=urn:btih:${INFO_HASH}&tr=`, local), { message: 'No trackers found' })
})
