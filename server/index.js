const createApp = require('./app')
const config = require('../config')

createApp().listen(config.port, config.host, function (err) {
  // Express 5 passes server errors (e.g. EADDRINUSE) to this callback
  if (err) throw err
  console.log('Webtorrent-Checker app is listening on ' + (config.host || 'all interfaces') + ', port ' + config.port)
})
