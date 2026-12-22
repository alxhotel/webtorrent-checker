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
  const check = (magnetLink) => fetch(base + '/check' + (magnetLink === undefined ? '' : '?magnet=' + encodeURIComponent(magnetLink)))
  check.base = base
  check.post = (body, type = 'application/json') => fetch(base + '/check', {
    method: 'POST',
    headers: { 'content-type': type },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
  return check
}

test('POST /check takes the magnet link in the body', async (t) => {
  const tracker = await httpTracker()
  t.after(() => tracker.close())
  const check = await start(t)

  const res = await check.post({ magnet: magnet(tracker.url) })
  assert.strictEqual(res.status, 200)
  const health = await res.json()
  assert.strictEqual(health.seeds, COUNTS.complete)
  assert.deepStrictEqual(health.bittorrent, { seeds: COUNTS.complete, peers: COUNTS.incomplete, trackers: 1 })

  for (const [res, message] of [
    [await check.post({}), 'Missing magnet link'],
    [await check.post({ magnet: 5 }), 'Missing magnet link'],
    [await check.post('magnet:?x', 'text/plain'), 'Missing magnet link'],
    [await check.post('{"magnet":'), 'Invalid request'],
    [await check.post({ magnet: 'hello' }), 'Invalid torrent file or magnet link'],
    [await check.post({ magnet: 'magnet:?' + 'x'.repeat(9000) }), 'Magnet link too long'],
    [await check.post({ magnet: 'magnet:?' + 'x'.repeat(90000) }), 'Magnet link too long']
  ]) {
    assert.strictEqual(res.status, 400, message)
    assert.deepStrictEqual(await res.json(), { error: { code: 400, message } })
  }
})

test('the page links its script and styles by a fingerprint of their content', async (t) => {
  const check = await start(t)
  const page = await (await fetch(check.base + '/')).text()

  const css = page.match(/href="(\/main\.css\?v=[0-9a-f]{12})"/)
  assert.ok(css, 'main.css is versioned')
  assert.strictEqual((await fetch(check.base + css[1])).status, 200)
  // bundle.js is built, not in git: versioned when it exists
  assert.match(page, /src="\/bundle\.js(\?v=[0-9a-f]{12})?"/)
})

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
