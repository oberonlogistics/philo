import dns, { type LookupAddress } from 'node:dns'
import type { ClientRequestArgs } from 'node:http'
import { Agent } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'

/**
 * Where a push endpoint may point: the public internet, and nowhere else. A
 * subscription endpoint is a URL an authenticated user chose, and every lead
 * makes this server POST to it, so an endpoint on loopback, a private or
 * carrier-grade NAT range, link-local (where cloud metadata answers), or any
 * other non-routable block would be the user reaching inside the network
 * through the server. Every real push service is a public host.
 *
 * Unlike webhooks (ADR-0010), there is no legitimate local receiver to allow.
 */
const NON_PUBLIC_IPV4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

const NON_PUBLIC_IPV6: readonly (readonly [string, number])[] = [
  // Unspecified, loopback and the deprecated IPv4-compatible block.
  ['::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  // Teredo and 6to4 tunnel to an IPv4 address this list cannot see.
  ['2001::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
]

const NON_PUBLIC = new BlockList()
for (const [network, prefix] of NON_PUBLIC_IPV4) {
  // An IPv4 rule also matches its IPv4-mapped form (`::ffff:a.b.c.d`); the
  // NAT64 prefix carries an IPv4 address too, so it gets the same ranges.
  NON_PUBLIC.addSubnet(network, prefix, 'ipv4')
  NON_PUBLIC.addSubnet(`64:ff9b::${network}`, 96 + prefix, 'ipv6')
}
for (const [network, prefix] of NON_PUBLIC_IPV6) NON_PUBLIC.addSubnet(network, prefix, 'ipv6')

export const NON_PUBLIC_ENDPOINT = 'push endpoint address not allowed'

export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  // A zone id scopes the address to one interface: link-local by definition.
  if (family === 0 || address.includes('%')) return false
  return !NON_PUBLIC.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

/** The host of an endpoint URL as an address, or undefined when it is a name. */
function literalAddress(url: URL): string | undefined {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  return isIP(host) === 0 ? undefined : host
}

/**
 * Whether an endpoint is worth storing. A literal address is judged as is; a
 * name is refused when anything it resolves to now is not public. A name that
 * does not resolve is let through: this is only the early answer, and the
 * connection itself is checked by `publicOnlyLookup` whatever the name resolves
 * to by then.
 */
export async function endpointLooksPublic(endpoint: string): Promise<boolean> {
  const url = new URL(endpoint)
  const literal = literalAddress(url)
  if (literal !== undefined) return isPublicAddress(literal)
  let found: LookupAddress[]
  try {
    found = await dns.promises.lookup(url.hostname, { all: true, verbatim: true })
  } catch {
    return true
  }
  return found.every((entry) => isPublicAddress(entry.address))
}

/**
 * The socket's own resolver. It resolves once, refuses the host if any address
 * is not public, and hands the socket exactly the addresses it checked — so a
 * name cannot look public to a check and then resolve somewhere else to connect.
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0)
    const [first] = addresses
    if (first === undefined) return callback(new Error(`no address for ${hostname}`), '', 0)
    if (!addresses.every((entry) => isPublicAddress(entry.address))) {
      return callback(new Error(NON_PUBLIC_ENDPOINT), '', 0)
    }
    if (options.all === true) return callback(null, addresses)
    callback(null, first.address, first.family)
  })
}

/**
 * Checks the host each socket is actually opened to, as the HTTP client parsed
 * it. A name connects only through `publicOnlyLookup`; an address is never
 * looked up, so it is judged here — this also covers a row stored before
 * endpoints were checked.
 */
class PublicOnlyAgent extends Agent {
  override createConnection(
    options: ClientRequestArgs,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const host = (options.host ?? '').replace(/^\[|\]$/g, '')
    if (isIP(host) !== 0 && !isPublicAddress(host)) {
      const error = new Error(NON_PUBLIC_ENDPOINT)
      if (callback === undefined) throw error
      callback(error, undefined as never)
      return undefined
    }
    return super.createConnection({ ...options, lookup: publicOnlyLookup }, callback)
  }
}

/** What every push send connects through. */
export const pushAgent: Agent = new PublicOnlyAgent()
