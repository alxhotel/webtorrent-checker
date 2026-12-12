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

  webtorrentHealth(req.query.magnet, {
    timeout: 2000
  }, function (err, data) {
    if (err) return res.send({ error: { code: 500, message: err.message } })

    // Send results
    res.send(data)
  })
})

app.listen(config.port, config.host, function (err) {
  // Express 5 passes server errors (e.g. EADDRINUSE) to this callback
  if (err) throw err
  console.log('Webtorrent-Checker app is listening on ' + (config.host || 'all interfaces') + ', port ' + config.port)
})
