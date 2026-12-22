# Webtorrent Checker

[![Build Status][webtorrent-checker-bi]][webtorrent-checker-bu]
[![Standard - Javascript Style Guide][standard-image]][standard-url]

Check the health of a torrent in Webtorrent and BitTorrent

LIVE: [https://checker.openwebtorrent.com](https://checker.openwebtorrent.com)

## Build

```sh
npm install
npm run build
```

`npm run build` bundles the client (`client/`) into `static/bundle.js`, which
is what browsers load. The bundle isn't in git, so run it again after every
change to `client/` or to the dependencies, or the site keeps serving the old
code. (`npm build` without `run` is not the same thing: since npm 7 it's an
unknown command and builds nothing.)

## Usage

```sh
npm start
```

## How a check works

`POST /check` with a JSON body `{ "magnet": "magnet:?..." }` scrapes the
trackers listed in the magnet link (HTTP, UDP and WebSocket). `GET
/check?magnet=...` does the same; the page uses `POST` so the link stays out
of the URL.

The answer lists what each tracker reports (`extra`) and, for BitTorrent and
for WebTorrent (`ws:` and `wss:` trackers), the highest seeder and peer count
any tracker gave:

```json
{
  "seeds": 90,
  "peers": 40,
  "bittorrent": { "seeds": 90, "peers": 40, "trackers": 2 },
  "webtorrent": { "seeds": 4, "peers": 6, "trackers": 1 },
  "extra": [{ "tracker": "udp://...", "seeds": 90, "peers": 7, "downloads": 120, "response_time": 31 }]
}
```

Trackers of one torrent mostly see the same peers, so their counts are not
added up; and they are not averaged, because a tracker that knows few peers
would hide the ones another knows.

Because the link chooses which trackers are contacted, the server limits what
a check can do:

- Trackers on loopback, private or otherwise non-public addresses are refused
  (`server/addresses.js`), so a link can't make the server call itself or its
  own network. Redirects are not followed.
- Only the first 20 trackers of a link are scraped. Each gets 2 seconds, and
  its connection is closed when it answers or when the time is up.
- At most 25 checks run at once; beyond that the answer is `503`.

Errors come with an HTTP status (`400` for a bad link, `503` when busy) and a
body like `{ "error": { "code": 400, "message": "..." } }`.

## Test

```sh
npm test
```

Runs the linter and the tests in `test/`, which start fake trackers on
`127.0.0.1`.

## License

MIT. Copyright (c) [Alex](http://github.com/alxhotel)

[webtorrent-checker-bi]: https://img.shields.io/github/actions/workflow/status/alxhotel/webtorrent-checker/ci.yml?branch=master
[webtorrent-checker-bu]: https://github.com/alxhotel/webtorrent-checker/actions
[standard-image]: https://img.shields.io/badge/code_style-standard-brightgreen.svg
[standard-url]: https://standardjs.com
