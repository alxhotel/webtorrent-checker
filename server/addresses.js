// Which addresses the checker may contact.
//
// A magnet link names its own trackers, so without this anyone could make the
// server send requests to itself or to its private network.

const dns = require('dns')
const net = require('net')

const blocked = new net.BlockList()
for (const [prefix, bits] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4] // reserved, broadcast
]) blocked.addSubnet(prefix, bits, 'ipv4')
for (const [prefix, bits] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64: reaches IPv4 addresses
  ['64:ff9b:1::', 48], // local NAT64
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: reaches IPv4 addresses
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8] // multicast
]) blocked.addSubnet(prefix, bits, 'ipv6')

// True for an IP address on the public internet. IPv4-mapped IPv6 addresses
// (::ffff:127.0.0.1) are checked as the IPv4 address they carry.
function isPublicAddress (address) {
  const family = net.isIP(address)
  if (family === 0) return false
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

function notAllowed () {
  const err = new Error('Address not allowed')
  err.code = 'ERR_ADDRESS_NOT_ALLOWED'
  return err
}

// Resolve a host name to one public address. Rejects if any of its addresses
// isn't public, so a name can't mix a public address with a private one.
function resolvePublic (hostname, isAllowed = isPublicAddress) {
  return new Promise((resolve, reject) => {
    if (net.isIP(hostname)) return isAllowed(hostname) ? resolve({ address: hostname, family: net.isIP(hostname) }) : reject(notAllowed())
    dns.lookup(hostname, { all: true }, (err, addresses) => {
      if (err) return reject(err)
      if (addresses.length === 0 || !addresses.every(a => isAllowed(a.address))) return reject(notAllowed())
      resolve(addresses[0])
    })
  })
}

// A dns.lookup replacement for http.request and ws: the check happens on the
// address the socket is about to connect to, so a name that resolves to a
// different address the second time it's asked can't get around it.
function guardedLookup (isAllowed = isPublicAddress) {
  return function lookup (hostname, options, callback) {
    if (typeof options === 'function') {
      callback = options
      options = {}
    }
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err)
      if (addresses.length === 0 || !addresses.every(a => isAllowed(a.address))) return callback(notAllowed())
      if (options.all) return callback(null, addresses)
      callback(null, addresses[0].address, addresses[0].family)
    })
  }
}

module.exports = { isPublicAddress, resolvePublic, guardedLookup, notAllowed }
