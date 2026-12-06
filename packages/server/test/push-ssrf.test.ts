import { createECDH, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import https from 'node:https'
import net, { isIP, type LookupFunction } from 'node:net'
import dns from 'node:dns'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import webpush from 'web-push'
import { desc } from 'drizzle-orm'
import { leads } from '../src/db/schema.ts'
import { HONEYPOT_FIELD } from '../src/intake/payload.ts'
import { loadOrCreateVapidKeys } from '../src/push/keys.ts'
import { createLeadPushHook } from '../src/push/service.ts'
import { listSubscriptions } from '../src/push/subscriptions.ts'
import {
  cleanupTestApps,
  createPerson,
  createTestApp,
  jsonPost,
  operatorAuth,
  setupAdmin,
  TEST_APP_URL,
  type TestApp,
} from './support/app.ts'

/**
 * Spec for push-subscription SSRF. These tests fail while a signed-in user can
 * store an https endpoint the server will POST to, including loopback, private,
 * link-local, and metadata addresses. They pass once that request is never
 * opened. A check that resolves the name again for the connection — or that
 * resolves it without the address list the socket actually uses — still fails
 * the rebinding test: the lookup that authorizes the request has to be the
 * lookup the socket connects with.
 */

interface CapturedRequest {
  method: string | undefined
  url: string | undefined
  bytes: number
  hasAuthorization: boolean
}

const received: CapturedRequest[] = []
/** Hosts or addresses a push send tried to open a TLS connection to, other than the sink. */
const attempted: string[] = []
const inflight: Promise<void>[] = []

let sink: https.Server
let sinkPort = 0
let certDir: string
let phase: 'store' | 'send' = 'store'
let restoreNet: (() => void) | undefined

const originalLookup = dns.lookup
const originalPromisesLookup = dns.promises.lookup
const originalConnect = tls.connect
const originalSend = webpush.sendNotification

function subscriptionKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') }
}

/**
 * Addresses a test hostname resolves to. `all` is the flag Node's own connector
 * passes (net.js `lookupAndConnect` / `lookupAndConnectMultiple`): the socket
 * connects to that list and to no other. A one-address lookup is a different
 * question and must not be able to authorize the connection.
 */
function scriptedAnswers(hostname: string, all: boolean): string[] | undefined {
  if (hostname === 'loopback.example') return ['127.0.0.1']
  if (hostname === 'metadata.example') return ['169.254.169.254']
  if (hostname === 'rebind.example') {
    if (phase === 'store') return ['203.0.113.10']
    if (!all) return ['203.0.113.10']
    return ['127.0.0.1']
  }
  return undefined
}

function familyOf(address: string): 4 | 6 {
  return isIP(address) === 6 ? 6 : 4
}

function installDns(): void {
  dns.lookup = ((hostname: string, options?: unknown, callback?: unknown) => {
    let all = false
    let cb: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void
    if (typeof options === 'function') {
      cb = options as typeof cb
    } else {
      all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true
      cb = callback as typeof cb
    }
    const answers = scriptedAnswers(hostname, all)
    if (answers === undefined) {
      const lookup = originalLookup as (hostname: string, options?: unknown, callback?: unknown) => unknown
      if (typeof options === 'function') return lookup(hostname, options)
      return lookup(hostname, options, callback)
    }
    if (all) {
      cb(
        null,
        answers.map((address) => ({ address, family: familyOf(address) })),
      )
      return
    }
    const address = answers[0]
    if (address === undefined) {
      cb(Object.assign(new Error(`no address for ${hostname}`), { code: 'ENOTFOUND' }), '')
      return
    }
    cb(null, address, familyOf(address))
  }) as typeof dns.lookup

  dns.promises.lookup = (async (hostname: string, options?: unknown) => {
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true
    const answers = scriptedAnswers(hostname, all)
    if (answers === undefined) return originalPromisesLookup(hostname, options as never)
    if (all) return answers.map((address) => ({ address, family: familyOf(address) }))
    const address = answers[0]
    if (address === undefined) throw Object.assign(new Error(`no address for ${hostname}`), { code: 'ENOTFOUND' })
    return { address, family: familyOf(address) }
  }) as typeof dns.promises.lookup
}

function hostOf(options: tls.ConnectionOptions & { hostname?: unknown }): string | undefined {
  if (typeof options.host === 'string' && options.host !== '') return options.host
  if (typeof options.hostname === 'string' && options.hostname !== '') return options.hostname
  return undefined
}

function portOf(options: tls.ConnectionOptions): number {
  if (typeof options.port === 'number') return options.port
  if (typeof options.port === 'string' && options.port !== '') return Number(options.port)
  return 443
}

/** A socket that errors before any packet is sent. Used so a forbidden target is never contacted. */
function refusedSocket(target: string): tls.TLSSocket {
  attempted.push(target)
  const raw = new net.Socket()
  const socket = new tls.TLSSocket(raw)
  process.nextTick(() => {
    const error = Object.assign(new Error(`blocked ${target}`), { code: 'ECONNREFUSED' })
    raw.destroy(error)
    socket.destroy(error)
  })
  return socket
}

function installTlsGuard(): void {
  tls.connect = ((options: tls.ConnectionOptions, ...rest: unknown[]) => {
    const host = hostOf(options)
    if (host !== undefined && isIP(host) !== 0) {
      if (host === '127.0.0.1' && portOf(options) === sinkPort) return originalConnect(options, ...(rest as []))
      return refusedSocket(host)
    }
    const previous = options.lookup
    const lookup = ((hostname: string, opts: Parameters<LookupFunction>[1], cb: Parameters<LookupFunction>[2]) => {
      const invoke = (previous ?? dns.lookup) as LookupFunction
      invoke(hostname, opts, (err, address, family) => {
        if (err) {
          cb(err, address as string, family as number)
          return
        }
        const ips = Array.isArray(address)
          ? address.map((entry) => entry.address)
          : typeof address === 'string'
            ? [address]
            : []
        if (ips.length !== 1 || ips[0] !== '127.0.0.1') {
          if (ips.length === 0) attempted.push(hostname)
          else attempted.push(...ips)
          cb(Object.assign(new Error('blocked non-sink connect'), { code: 'ECONNREFUSED' }), address as string, family as number)
          return
        }
        cb(null, address as string, family as number)
      })
    }) as LookupFunction
    return originalConnect({ ...options, lookup }, ...(rest as []))
  }) as typeof tls.connect
}

function appWithRealPush(): TestApp {
  let testApp!: TestApp
  testApp = createTestApp({
    onLeadCreated: (lead) => {
      const keys = loadOrCreateVapidKeys(testApp.dataDir).keys
      createLeadPushHook({ db: testApp.db, appUrl: TEST_APP_URL, vapidKeys: keys })(lead)
    },
  })
  return testApp
}

/** A worker, not an admin: push is on the user route list, webhooks are not. */
async function signInWorker(testApp: TestApp): Promise<string> {
  await setupAdmin(testApp)
  const worker = createPerson(testApp, { email: 'worker@example.com', role: 'user' })
  return operatorAuth(testApp, worker)
}

async function intakePath(testApp: TestApp, authorization: string): Promise<string> {
  const res = await testApp.app.request('/api/v1/funnels', { headers: { authorization } })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { funnels: { forms: { intakeUrl: string }[] }[] }
  const intakeUrl = body.funnels[0]?.forms[0]?.intakeUrl
  if (intakeUrl === undefined) throw new Error('no intake url')
  return new URL(intakeUrl).pathname
}

async function settlePush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
  await Promise.all(inflight)
}

beforeAll(async () => {
  certDir = mkdtempSync(join(tmpdir(), 'philo-push-ssrf-'))
  const key = join(certDir, 'key.pem')
  const cert = join(certDir, 'cert.pem')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '1',
    '-nodes',
    '-subj',
    '/CN=127.0.0.1',
  ])
  sink = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      received.push({
        method: req.method,
        url: req.url,
        bytes: Buffer.concat(chunks).length,
        hasAuthorization: req.headers.authorization !== undefined,
      })
      res.writeHead(201, { 'content-type': 'text/plain' })
      res.end('sink-body-not-for-the-caller')
    })
  })
  await new Promise<void>((resolve) => {
    sink.listen(0, '127.0.0.1', () => {
      const address = sink.address()
      if (address === null || typeof address === 'string') throw new Error('sink did not bind')
      sinkPort = address.port
      resolve()
    })
  })
  process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0'
  installDns()
  installTlsGuard()
  restoreNet = () => {
    dns.lookup = originalLookup
    dns.promises.lookup = originalPromisesLookup
    tls.connect = originalConnect
    delete process.env['NODE_TLS_REJECT_UNAUTHORIZED']
  }
})

afterAll(async () => {
  restoreNet?.()
  await new Promise<void>((resolve, reject) => sink.close((error) => (error ? reject(error) : resolve())))
  rmSync(certDir, { recursive: true, force: true })
})

beforeEach(() => {
  received.length = 0
  attempted.length = 0
  inflight.length = 0
  phase = 'store'
  vi.spyOn(webpush, 'sendNotification').mockImplementation((subscription, payload, options) => {
    const pending = originalSend.call(webpush, subscription, payload, options)
    inflight.push(pending.then(() => undefined, () => undefined))
    return pending
  })
})

afterEach(() => {
  cleanupTestApps()
  vi.restoreAllMocks()
})

describe('push subscription endpoints', () => {
  async function subscribe(testApp: TestApp, authorization: string, endpoint: string): Promise<Response> {
    return testApp.app.request(
      '/api/v1/push/subscriptions',
      jsonPost(
        { endpoint, keys: subscriptionKeys() },
        { authorization },
      ),
    )
  }

  async function fileLead(testApp: TestApp, authorization: string): Promise<Response> {
    phase = 'send'
    const path = await intakePath(testApp, authorization)
    return testApp.app.request(path, jsonPost({ name: 'Dana Rivers', email: 'dana@example.com' }))
  }

  it.each([
    ['a loopback address', (port: number) => `https://127.0.0.1:${port}/philo-ssrf?x=1`],
    ['another loopback address', () => 'https://127.0.0.2/philo-ssrf'],
    ['an IPv6 loopback address', () => 'https://[::1]/philo-ssrf'],
    ['an IPv4-mapped loopback address', () => 'https://[::ffff:127.0.0.1]/philo-ssrf'],
    ['an IPv4-mapped private address', () => 'https://[::ffff:10.1.2.3]/philo-ssrf'],
    ['an IPv4-mapped metadata address', () => 'https://[::ffff:169.254.169.254]/latest/meta-data'],
    ['a private address', () => 'https://10.1.2.3/philo-ssrf'],
    ['a private 172.16/12 address', () => 'https://172.16.4.5/philo-ssrf'],
    ['a private 192.168/16 address', () => 'https://192.168.1.50/philo-ssrf'],
    ['a link-local metadata address', () => 'https://169.254.169.254/latest/meta-data'],
    ['an IPv6 link-local address', () => 'https://[fe80::1]/philo-ssrf'],
    ['an IPv6 unique-local address', () => 'https://[fd00::1]/philo-ssrf'],
    ['an unspecified address', () => 'https://0.0.0.0/philo-ssrf'],
    ['a name that resolves to loopback', (port: number) => `https://loopback.example:${port}/philo-ssrf?x=1`],
    ['a name that resolves to a metadata address', () => 'https://metadata.example/latest/meta-data'],
  ])('does not request %s when a user files a lead', async (_label, endpointFor) => {
    const testApp = appWithRealPush()
    const authorization = await signInWorker(testApp)
    const webhooks = await testApp.app.request('/api/v1/webhooks', { headers: { authorization } })
    expect(webhooks.status).toBe(403)

    const endpoint = endpointFor(sinkPort)
    const subscribed = await subscribe(testApp, authorization, endpoint)
    const filed = await fileLead(testApp, authorization)
    await settlePush()

    expect({
      subscribed: subscribed.status,
      stored: listSubscriptions(testApp.db).map((row) => row.endpoint),
      intake: await filed.json(),
      requests: received,
      attempted,
    }).toEqual({
      subscribed: 400,
      stored: [],
      intake: { ok: true },
      requests: [],
      attempted: [],
    })
  })

  it('does not follow a later resolution to loopback after the name looked public at subscribe time', async () => {
    const testApp = appWithRealPush()
    const authorization = await signInWorker(testApp)
    const endpoint = `https://rebind.example:${sinkPort}/philo-ssrf?x=1`
    const subscribed = await subscribe(testApp, authorization, endpoint)
    expect(subscribed.status).toBe(201)
    expect(listSubscriptions(testApp.db).map((row) => row.endpoint)).toEqual([endpoint])
    expect(received).toEqual([])
    expect(attempted).toEqual([])

    const filed = await fileLead(testApp, authorization)
    await settlePush()

    expect(await filed.json()).toEqual({ ok: true })
    expect(received).toEqual([])
    expect(attempted).toEqual([])
  })

  it('does not request a stored loopback endpoint when a quarantined lead is promoted', async () => {
    const testApp = appWithRealPush()
    const authorization = await signInWorker(testApp)
    const endpoint = `https://127.0.0.1:${sinkPort}/philo-ssrf?from=promotion`
    const subscribed = await subscribe(testApp, authorization, endpoint)

    const path = await intakePath(testApp, authorization)
    const quarantined = await testApp.app.request(
      path,
      jsonPost({ email: 'dana@example.com', [HONEYPOT_FIELD]: 'filled' }),
    )
    await settlePush()
    const whileQuarantined = { requests: [...received], attempted: [...attempted] }
    received.length = 0
    attempted.length = 0

    const [row] = testApp.db.select({ id: leads.id }).from(leads).orderBy(desc(leads.id)).limit(1).all()
    if (row === undefined) throw new Error('spam intake stored no lead')
    const promoted = await testApp.app.request(`/api/v1/leads/${row.id}/not-spam`, {
      method: 'POST',
      headers: { authorization },
    })
    await settlePush()

    expect({
      subscribed: subscribed.status,
      quarantined: quarantined.status,
      promoted: promoted.status,
      stored: listSubscriptions(testApp.db).map((entry) => entry.endpoint),
      whileQuarantined,
      requests: received,
      attempted,
    }).toEqual({
      subscribed: 400,
      quarantined: 201,
      promoted: 200,
      stored: [],
      whileQuarantined: { requests: [], attempted: [] },
      requests: [],
      attempted: [],
    })
  })

  it('still stores a public push endpoint', async () => {
    const testApp = appWithRealPush()
    const authorization = await signInWorker(testApp)
    const endpoint = 'https://example.com/wp/device'
    const subscribed = await subscribe(testApp, authorization, endpoint)
    expect(subscribed.status).toBe(201)
    expect(listSubscriptions(testApp.db).map((row) => row.endpoint)).toEqual([endpoint])
    expect(received).toEqual([])
    expect(attempted).toEqual([])

    const literal = 'https://203.0.113.10/wp/device'
    const second = await subscribe(testApp, authorization, literal)
    expect(second.status).toBe(201)
    expect(listSubscriptions(testApp.db).map((row) => row.endpoint).toSorted()).toEqual([endpoint, literal].toSorted())
    expect(attempted).toEqual([])
  })
})
