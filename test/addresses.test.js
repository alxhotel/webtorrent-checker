const { test } = require('node:test')
const assert = require('node:assert')

const { isPublicAddress, resolvePublic } = require('../server/addresses')

test('private, loopback and reserved addresses are not public', () => {
  for (const address of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.255.255.254', '169.254.169.254',
    '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::',
    'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1',
    'not an address', ''
  ]) assert.strictEqual(isPublicAddress(address), false, address)
})

test('addresses on the internet are public', () => {
  for (const address of [
    '1.1.1.1', '8.8.8.8', '148.251.70.86', '172.15.0.1', '172.32.0.1', '100.63.0.1',
    '::ffff:8.8.8.8', '2606:4700:4700::1111', '2a01:4f8::1'
  ]) assert.strictEqual(isPublicAddress(address), true, address)
})

test('a name that resolves to a private address is refused', async () => {
  await assert.rejects(resolvePublic('localhost'), { code: 'ERR_ADDRESS_NOT_ALLOWED' })
  await assert.rejects(resolvePublic('127.0.0.1'), { code: 'ERR_ADDRESS_NOT_ALLOWED' })
  // Not dotted-quad, so it goes to the resolver, which reads it as 127.0.0.1
  await assert.rejects(resolvePublic('2130706433'))
})
