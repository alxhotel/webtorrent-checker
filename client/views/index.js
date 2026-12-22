/* global XMLHttpRequest */
import parseTorrent, { remote as parseTorrentRemote, toMagnetURI } from 'parse-torrent'

module.exports = function () {
  // Initialize page
  init()

  function init () {
    // Initialize listeners
    const form = document.querySelector('#search form')
    if (form) {
      form.addEventListener('submit', async function (e) {
        e.preventDefault()
        const magnetInput = document.querySelector('form #magnet-input')
        const magnetLink = magnetInput.value.trim()

        let parsedTorrent
        try {
          // Parse magnet link
          parsedTorrent = await parseTorrent(magnetLink)
        } catch (err) {
          return showError('Invalid magnet link')
        }

        // Get health
        magnetInput.value = ''
        hideResponse()
        showLoading(parsedTorrent.infoHash)
        getHealth(magnetLink, function (response) {
          if (response.error) return showError(response.error.message)

          // Show response
          showResponse(response)
        })
      })
    }

    const fileInput = document.querySelector('#file-input')
    if (fileInput) {
      fileInput.addEventListener('change', function (e) {
        e.preventDefault()

        // Check amount
        if (fileInput.files.length === 0) return showError('No file selected')

        // Parse torrent
        parseTorrentRemote(fileInput.files[0], function (err, parsedTorrent) {
          if (err) return showError('Invalid torrent file')

          // Torrent to magnet link
          const magnetLink = toMagnetURI(parsedTorrent)

          // Get health
          fileInput.value = fileInput.defaultValue
          hideResponse()
          showLoading(parsedTorrent.infoHash)
          getHealth(magnetLink, function (response) {
            if (response.error) return showError(response.error.message)

            // Show response
            showResponse(response)
          })
        })
      })
    }
  }

  function getHealth (magnetLink, onResult) {
    const failed = function (message) {
      onResult({ error: { message } })
    }

    const xmlhttp = new XMLHttpRequest()
    // In the body, not the URL: URLs are what proxies and logs tend to keep
    xmlhttp.open('POST', '/check')
    xmlhttp.setRequestHeader('Content-Type', 'application/json')
    xmlhttp.timeout = 30000
    xmlhttp.onload = function () {
      let response
      try {
        response = JSON.parse(this.responseText)
      } catch (err) {}

      // Errors come with their own status (400, 503...) and a message
      if (response && response.error) return onResult(response)
      if (this.status !== 200 || !response) return failed('The checker is not available right now, try again in a moment')
      onResult(response)
    }
    xmlhttp.onerror = function () {
      failed('Could not reach the checker, check your connection')
    }
    xmlhttp.ontimeout = function () {
      failed('The checker took too long to answer, try again in a moment')
    }
    xmlhttp.send(JSON.stringify({ magnet: magnetLink }))
  }

  function showResponse (response) {
    hideLoading()

    // The server reports, per network, the highest count any tracker gave.
    // No tracker of a network answered: show a dash, not a zero.
    const show = function (selector, network, key) {
      const element = document.querySelector(selector)
      const known = network.trackers > 0
      element.textContent = known ? network[key] : '–'
      element.classList.toggle('translucent', !known)
    }
    show('#webtorrent-peers', response.webtorrent, 'peers')
    show('#webtorrent-seeders', response.webtorrent, 'seeds')
    show('#bittorrent-peers', response.bittorrent, 'peers')
    show('#bittorrent-seeders', response.bittorrent, 'seeds')

    // What each tracker said
    const rows = document.querySelector('#trackers tbody')
    rows.textContent = ''
    for (const info of response.extra) {
      const row = rows.insertRow()
      row.insertCell().textContent = info.tracker
      if (info.error) {
        const cell = row.insertCell()
        cell.colSpan = 2
        cell.className = 'tracker-error'
        cell.textContent = info.error
      } else {
        row.insertCell().textContent = info.seeds
        row.insertCell().textContent = info.peers
      }
    }

    const skipped = document.querySelector('#skipped')
    skipped.style.display = response.skipped_trackers ? 'block' : 'none'
    skipped.textContent = response.skipped_trackers
      ? response.skipped_trackers + ' more trackers in this link were not checked'
      : ''

    // Show results
    const resultsBox = document.querySelector('#results')
    resultsBox.style.display = 'block'
  }

  function showError (message) {
    hideLoading()
    const errorBox = document.querySelector('#error')
    errorBox.textContent = message
    errorBox.style.display = 'block'
  }

  function showLoading (infoHash) {
    const loadingBox = document.querySelector('#loading')
    loadingBox.style.display = 'block'
    document.querySelector('#loading .info-hash').textContent = infoHash
  }

  function hideLoading () {
    const loadingBox = document.querySelector('#loading')
    loadingBox.style.display = 'none'
  }

  function hideResponse () {
    // Hide response
    const resultsBox = document.querySelector('#results')
    resultsBox.style.display = 'none'
    const errorBox = document.querySelector('#error')
    errorBox.style.display = 'none'
  }
}
