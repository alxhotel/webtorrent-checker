const isProd = (process.env.NODE_ENV === 'production')

/**
* Is site running in production?
**/
exports.isProd = isProd

/**
* Server listening port
**/
exports.port = isProd
  ? 4000
  : 4000

/**
* Address to listen on (default: all interfaces). Set HOST=127.0.0.1 behind a
* reverse proxy so the app can't be reached directly.
**/
exports.host = process.env.HOST || undefined
