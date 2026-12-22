// The health of a torrent: scrape every tracker in a magnet link and report
// the highest counts any of them gives.

const { isPublicAddress } = require('./addresses')
const { scrapers, TrackerError } = require('./scrape')

// parse-torrent and bencode are ES modules
const modules = Promise.all([import('parse-torrent'), import('bencode')])
  .then(([parseTorrent, bencode]) => ({ parseTorrent: parseTorrent.default, decode: bencode.default.decode }))

// A problem with the request itself, answered with HTTP 400
class InvalidRequest extends Error {}

// What a failed scrape tells the caller. Only messages written in this
// codebase are passed on: system errors can describe the server's network.
function messageOf (err) {
  if (err.expose) return err.message
  if (err.code === 'ERR_ADDRESS_NOT_ALLOWED') return 'Address not allowed'
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return 'Tracker not found'
  return 'Could not connect to the tracker'
}

/**
 * @param {string} magnet           magnet link
 * @param {number} opts.timeout     ms each tracker gets to answer
 * @param {number} opts.maxTrackers trackers scraped per magnet link; the rest are skipped
 * @param {function} opts.isAllowed which IP addresses may be contacted (tests only)
 */
async function checkHealth (magnet, opts = {}) {
  const timeout = opts.timeout || 2000
  const maxTrackers = opts.maxTrackers || 20
  const isAllowed = opts.isAllowed || isPublicAddress
  const { parseTorrent, decode } = await modules

  let parsed
  try {
    parsed = await parseTorrent(magnet)
  } catch (err) {}
  if (!parsed || !parsed.infoHash) throw new InvalidRequest('Invalid torrent file or magnet link')
  const infoHash = Buffer.from(parsed.infoHash, 'hex')

  // Empty trackers ("&tr=") and duplicates don't count
  const all = [...new Set((parsed.announce || []).map((t) => String(t).trim()).filter(Boolean))]
  if (all.length === 0) throw new InvalidRequest('No trackers found')
  const trackers = all.slice(0, maxTrackers)

  const extra = await Promise.all(trackers.map(async (tracker) => {
    let url
    try {
      url = new URL(tracker)
    } catch (err) {
      return { tracker, error: 'Invalid tracker URL' }
    }
    const scrape = scrapers[url.protocol]
    if (!scrape) return { tracker, error: 'Unsupported tracker protocol' }

    // Aborting closes the scraper's socket, whatever state it is in
    const controller = new AbortController()
    const timedOut = new Promise((resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(new TrackerError('Timed out')))
    })
    const timer = setTimeout(() => controller.abort(), timeout)
    const started = Date.now()
    try {
      const result = await Promise.race([
        scrape(url, infoHash, { signal: controller.signal, isAllowed, decode }),
        timedOut
      ])
      return {
        tracker,
        seeds: result.complete,
        peers: result.incomplete,
        downloads: result.downloaded,
        response_time: Date.now() - started
      }
    } catch (err) {
      return { tracker, error: controller.signal.aborted ? 'Timed out' : messageOf(err) }
    } finally {
      clearTimeout(timer)
      timedOut.catch(() => {})
      controller.abort()
    }
  }))

  // Trackers of one torrent mostly see the same peers, so the counts can't be
  // added up, and averaging lets a tracker that knows few peers hide the ones
  // another knows. The highest count is the most peers known to be there.
  const highest = (infos) => ({
    seeds: Math.max(0, ...infos.map((info) => info.seeds)),
    peers: Math.max(0, ...infos.map((info) => info.peers)),
    trackers: infos.length
  })
  const answered = extra.filter((info) => !info.error)
  // Browsers reach peers only through WebSocket trackers
  const isWebtorrent = (info) => /^wss?:/i.test(info.tracker)
  const overall = highest(answered)

  const health = {
    seeds: overall.seeds,
    peers: overall.peers,
    webtorrent: highest(answered.filter(isWebtorrent)),
    bittorrent: highest(answered.filter((info) => !isWebtorrent(info))),
    extra
  }
  if (all.length > trackers.length) health.skipped_trackers = all.length - trackers.length
  return health
}

module.exports = { checkHealth, InvalidRequest }
