/**
 * Which IP addresses are not on the public internet. Plain code with no
 * Node imports, so every downloader and every runtime uses the same list.
 */

/** IPv4 ranges that are loopback, private, link-local, shared, documentation, multicast or reserved. */
const V4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

/**
 * IPv6 ranges likewise. `::/96` covers `::`, `::1` and the deprecated
 * IPv4-compatible form, and `64:ff9b::/96` is NAT64, which can reach IPv4
 * addresses behind it. IPv4-mapped addresses (`::ffff:0:0/96`) are checked
 * as the IPv4 address they hold. 6to4 (`2002::/16`), Teredo (`2001::/32`) and
 * IPv4-translated addresses (`::ffff:0:0:0/96`) wrap an IPv4 address too, on
 * the rare host that routes them, and no asset lives behind one, so they are
 * refused whole.
 */
const V6_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['::ffff:0:0:0', 96],
  ['100::', 64],
  ['2001::', 32],
  ['2002::', 16],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
]

/** An IPv4 address as a number, or undefined when it is not one in dotted form. */
function parseV4(text: string): number | undefined {
  const parts = text.split('.')
  if (parts.length !== 4) return undefined
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) return undefined
    const n = Number(part)
    if (n > 255) return undefined
    value = value * 256 + n
  }
  return value
}

/** An IPv6 address as eight 16-bit groups, or undefined when it is not one. */
function parseV6(text: string): number[] | undefined {
  let address = text.toLowerCase()
  const zone = address.indexOf('%')
  if (zone !== -1) address = address.slice(0, zone)
  let tail: number[] = []
  const lastColon = address.lastIndexOf(':')
  if (address.slice(lastColon + 1).includes('.')) {
    const v4 = parseV4(address.slice(lastColon + 1))
    if (v4 === undefined) return undefined
    tail = [Math.floor(v4 / 65536), v4 % 65536]
    // Two placeholder groups, replaced by the IPv4 address below.
    address = `${address.slice(0, lastColon + 1)}0:0`
  }
  const halves = address.split('::')
  if (halves.length > 2) return undefined
  const group = (part: string) => (part === '' ? [] : part.split(':'))
  const head = group(halves[0]!)
  const rest = halves.length === 2 ? group(halves[1]!) : []
  const count = head.length + rest.length
  if (halves.length === 1 ? count !== 8 : count > 7) return undefined
  const groups: number[] = []
  for (const part of [...head, ...Array(8 - count).fill('0'), ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return undefined
    groups.push(Number.parseInt(part, 16))
  }
  if (tail.length) groups.splice(6, 2, tail[0]!, tail[1]!)
  return groups
}

function inV4(value: number, [net, prefix]: readonly [string, number]): boolean {
  const base = parseV4(net)!
  const size = 2 ** (32 - prefix)
  return Math.floor(value / size) === Math.floor(base / size)
}

function inV6(groups: number[], [net, prefix]: readonly [string, number]): boolean {
  const base = parseV6(net)!
  for (let bit = 0; bit < prefix; bit += 16) {
    const take = Math.min(16, prefix - bit)
    const shift = 16 - take
    if (groups[bit / 16]! >> shift !== base[bit / 16]! >> shift) return false
  }
  return true
}

/** 4 or 6 for an IP address, 0 for anything else, such as a host name. */
export function ipVersion(text: string): 0 | 4 | 6 {
  const bare = text.replace(/^\[|\]$/g, '')
  if (parseV4(bare) !== undefined) return 4
  if (bare.includes(':') && parseV6(bare) !== undefined) return 6
  return 0
}

/**
 * Whether an address is loopback, private, link-local or otherwise not on
 * the public internet. Anything that is not an IP address counts as private,
 * so a check can never pass by accident.
 */
export function isPrivateAddress(text: string): boolean {
  const bare = text.replace(/^\[|\]$/g, '')
  const v4 = parseV4(bare)
  if (v4 !== undefined) return V4_BLOCKED.some((range) => inV4(v4, range))
  const v6 = bare.includes(':') ? parseV6(bare) : undefined
  if (!v6) return true
  // An IPv4 address written as IPv6 is checked as the IPv4 address it is.
  if (v6.slice(0, 5).every((g) => g === 0) && v6[5] === 0xffff)
    return isPrivateAddress(`${v6[6]! >> 8}.${v6[6]! & 255}.${v6[7]! >> 8}.${v6[7]! & 255}`)
  return V6_BLOCKED.some((range) => inV6(v6, range))
}
