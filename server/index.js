const path = require('path')
const webtorrentHealth = require('webtorrent-health')
const pug = require('pug')
const express = require('express')
const app = express()

const config = require('../config')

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
app.get('/check', function (req, res) {
  // Magnet links aren't logged: see https://openwebtorrent.com/privacy
  if (!req.query.magnet) return res.send({ error: { code: 404, message: 'Missing magnet link' } })

  let answered = false
  const answer = function (body) {
    if (answered) return
    answered = true
    res.send(body)
  }

  webtorrentHealth(req.query.magnet, {
    timeout: 2000,
    // Skip empty trackers ("&tr="): bittorrent-tracker throws on them
    blacklist: [/^\s*$/]
  }, function (err, data) {
    if (err) return answer({ error: { code: 500, message: err.message } })

    // Send results
    answer(data)
  }).catch(function (err) {
    // Anything else webtorrent-health throws comes back as a rejected promise,
    // which would otherwise stop the whole server
    answer({ error: { code: 500, message: err.message } })
  })
})

app.listen(config.port, config.host, function (err) {
  // Express 5 passes server errors (e.g. EADDRINUSE) to this callback
  if (err) throw err
  console.log('Webtorrent-Checker app is listening on ' + (config.host || 'all interfaces') + ', port ' + config.port)
})
