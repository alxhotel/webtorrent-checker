const { test } = require('node:test')
const assert = require('node:assert')

const createApp = require('../server/app')
const { COUNTS, httpTracker, wsTracker, magnet } = require('./trackers')

async function start (t, opts) {
  const server = await new Promise((resolve) => {
    const s = createApp({ isAllowed: () => true, timeout: 500, ...opts }).listen(0, '127.0.0.1', () => resolve(s))
  })
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  const base = `http://127.0.0.1:${server.address().port}`
  return (magnetLink) => fetch(base + '/check' + (magnetLink === undefined ? '' : '?magnet=' + encodeURIComponent(magnetLink)))
}

test('GET /check answers with the health of the torrent', async (t) => {
  const tracker = await httpTracker()
  t.after(() => tracker.close())
  const check = await start(t)

  const res = await check(magnet(tracker.url))
  assert.strictEqual(res.status, 200)
  assert.strictEqual(res.headers.get('x-powered-by'), null)
  const health = await res.json()
  assert.strictEqual(health.seeds, COUNTS.complete)
  assert.strictEqual(health.extra[0].tracker, tracker.url)
})

test('GET /check answers bad requests with 400 and a message', async (t) => {
  const check = await start(t)
  for (const [magnetLink, message] of [
    [undefined, 'Missing magnet link'],
    ['', 'Missing magnet link'],
    ['hello', 'Invalid torrent file or magnet link'],
    ['magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567', 'No trackers found'],
    ['magnet:?' + 'x'.repeat(9000), 'Magnet link too long']
  ]) {
    const res = await check(magnetLink)
    assert.strictEqual(res.status, 400, message)
    assert.deepStrictEqual(await res.json(), { error: { code: 400, message } })
  }
})

test('GET /check answers 503 while too many checks are running', async (t) => {
  const silent = await wsTracker('silent')
  t.after(() => silent.close())
  const check = await start(t, { maxActiveChecks: 2 })

  const results = await Promise.all([1, 2, 3, 4].map(() => check(magnet(silent.url))))
  assert.deepStrictEqual(results.map((res) => res.status).sort(), [200, 200, 503, 503])
  const refused = results.find((res) => res.status === 503)
  assert.strictEqual(refused.headers.get('retry-after'), '2')

  // Free again once those finish
  assert.strictEqual((await check(magnet(silent.url))).status, 200)
})
