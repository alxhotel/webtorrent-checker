const path = require('path')
const pug = require('pug')
const express = require('express')

const { checkHealth, InvalidRequest } = require('./health')

// Checks running at once. Each holds up to 20 sockets for up to 2 s, so this
// bounds what the checker can open however many requests arrive.
const MAX_ACTIVE_CHECKS = 25
// Node refuses longer request lines anyway (16 kB of headers)
const MAX_MAGNET_LENGTH = 8 * 1024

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
  app.use(express.static(path.join(__dirname, '../static')))

  // Serve all the pug pages
  app.get('/', function (req, res) {
    res.render('index', { rawTitle: 'WebTorrent Checker - Check any magnet link or torrent file' })
  })

  // GET /check
  app.get('/check', async function (req, res) {
    // Magnet links aren't logged: see https://openwebtorrent.com/privacy
    const fail = (code, message) => res.status(code).send({ error: { code, message } })

    const magnet = req.query.magnet
    if (typeof magnet !== 'string' || magnet === '') return fail(400, 'Missing magnet link')
    if (magnet.length > MAX_MAGNET_LENGTH) return fail(400, 'Magnet link too long')

    if (activeChecks >= maxActiveChecks) {
      res.set('Retry-After', '2')
      return fail(503, 'Too many checks in progress, try again in a moment')
    }

    activeChecks++
    try {
      res.send(await checkHealth(magnet, opts))
    } catch (err) {
      if (err instanceof InvalidRequest) return fail(400, err.message)
      // Where it failed, without the message: that could quote the magnet link
      console.error('check failed: ' + [err.name, err.code].filter(Boolean).join(' ') + '\n' +
        String(err.stack).split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 5).join('\n'))
      fail(500, 'Could not check this magnet link')
    } finally {
      activeChecks--
    }
  })

  return app
}
