const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const pug = require('pug')
const express = require('express')

const { checkHealth, InvalidRequest } = require('./health')

// Checks running at once. Each holds up to 20 sockets for up to 2 s, so this
// bounds what the checker can open however many requests arrive.
const MAX_ACTIVE_CHECKS = 25
// Node refuses longer request lines anyway (16 kB of headers)
const MAX_MAGNET_LENGTH = 8 * 1024

const STATIC_DIR = path.join(__dirname, '../static')

// URL of a static file with a fingerprint of its content, so browsers and
// Cloudflare (which keep these files for hours) fetch it again when it changes.
// Read once: the server is restarted on every deploy.
function assetUrls (names) {
  const urls = {}
  for (const name of names) {
    let version = ''
    try {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(STATIC_DIR, name)))
      version = '?v=' + hash.digest('hex').slice(0, 12)
    } catch (err) {} // not built yet
    urls[name] = '/' + name + version
  }
  return urls
}

/**
 * @param {object} opts  passed on to checkHealth (tests use it), plus:
 * @param {number} opts.maxActiveChecks
 */
module.exports = function createApp (opts = {}) {
  const app = express()
  const maxActiveChecks = opts.maxActiveChecks || MAX_ACTIVE_CHECKS
  let activeChecks = 0

  app.disable('x-powered-by')

  // Use pug for templates
  app.set('views', path.join(__dirname, 'views'))
  app.set('view engine', 'pug')
  app.engine('pug', pug.renderFile)

  // Serve static resources
  app.use(express.static(STATIC_DIR))
  app.locals.assets = assetUrls(['bundle.js', 'main.css'])

  // Serve all the pug pages
  app.get('/', function (req, res) {
    res.render('index', { rawTitle: 'WebTorrent Checker - Check any magnet link or torrent file' })
  })

  const fail = (res, code, message) => res.status(code).send({ error: { code, message } })

  // Magnet links aren't logged: see https://openwebtorrent.com/privacy
  async function check (magnet, res) {
    if (typeof magnet !== 'string' || magnet === '') return fail(res, 400, 'Missing magnet link')
    if (magnet.length > MAX_MAGNET_LENGTH) return fail(res, 400, 'Magnet link too long')

    if (activeChecks >= maxActiveChecks) {
      res.set('Retry-After', '2')
      return fail(res, 503, 'Too many checks in progress, try again in a moment')
    }

    activeChecks++
    try {
      res.send(await checkHealth(magnet, opts))
    } catch (err) {
      if (err instanceof InvalidRequest) return fail(res, 400, err.message)
      // Where it failed, without the message: that could quote the magnet link
      console.error('check failed: ' + [err.name, err.code].filter(Boolean).join(' ') + '\n' +
        String(err.stack).split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 5).join('\n'))
      fail(res, 500, 'Could not check this magnet link')
    } finally {
      activeChecks--
    }
  }

  // POST /check with { "magnet": "..." }: what the page uses. The link travels
  // in the body, so it isn't part of a URL that proxies on the way could record.
  const readJson = express.json({ limit: 2 * MAX_MAGNET_LENGTH })
  app.post('/check', function (req, res, next) {
    readJson(req, res, function (err) {
      if (!err) return next()
      fail(res, 400, err.type === 'entity.too.large' ? 'Magnet link too long' : 'Invalid request')
    })
  }, function (req, res) {
    check(req.body && req.body.magnet, res)
  })

  // GET /check?magnet=...: the same check, for scripts and pages loaded before
  // the POST existed
  app.get('/check', function (req, res) {
    check(req.query.magnet, res)
  })

  return app
}
