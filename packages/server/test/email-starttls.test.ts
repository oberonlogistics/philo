import { createServer, type Server, type Socket } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { leadEvents, leads } from '../src/db/schema.ts'
import { sendNewLeadEmails, sendTestEmail, type EmailDeps } from '../src/email/service.ts'
import { createSmtpSender, smtpGreetingName, smtpSender } from '../src/email/transport.ts'
import {
  cleanupTestApps,
  configureEmail,
  createTestApp,
  defaultFormKey,
  setupAdmin,
  TEST_EMAIL_SETTINGS,
  type TestApp,
} from './support/app.ts'

/**
 * Obvious placeholder. The assertion is that this value is not recoverable
 * from the bytes the client writes before any TLS handshake.
 */
const SMTP_PASSWORD = 'placeholder-smtp-password'
const SMTP_USERNAME = 'smtp-user'
const LEAD_EMAIL = 'applicant-9f3c@example.com'
const LEAD_PHONE = '555-0198'
const LEAD_NAME = 'Casey 9f3c'
const TEMPLATE_MARKER = 'template-body-marker-9f3c'
const TEST_MESSAGE_MARKER = 'Your SMTP settings work'

type RelayMode = 'omit-starttls' | 'refuse-starttls' | 'break-starttls'

interface Relay {
  port: number
  /** Bytes the client wrote, and nothing the relay wrote back. */
  transcript(): string
  close(): void
}

/**
 * Speaks the SMTP dialogue nodemailer 9.0.3 drives in
 * `lib/smtp-connection/index.js` (`_actionEHLO`, `_actionSTARTTLS`, `login`):
 * a 220 greeting, EHLO, then either AUTH or STARTTLS, then MAIL/RCPT/DATA.
 * `omit-starttls` is the stripping case: AUTH is offered and STARTTLS is not.
 */
function startRelay(mode: RelayMode): Promise<Relay> {
  const clientBytes: Buffer[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let pending = ''
    let phase: 'command' | 'data' | 'login-user' | 'login-pass' | 'ignore' = 'command'

    const write = (line: string) => {
      if (!socket.destroyed) socket.write(line)
    }

    const onCommand = (line: string) => {
      const [rawVerb, ...args] = line.split(' ')
      const verb = rawVerb?.toUpperCase() ?? ''
      if (verb === 'EHLO' || verb === 'HELO') {
        const starttls = mode === 'omit-starttls' ? '' : '250-STARTTLS\r\n'
        write(`250-mail.example.com\r\n${starttls}250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n`)
        return
      }
      if (verb === 'STARTTLS') {
        if (mode === 'break-starttls') {
          phase = 'ignore'
          write('220 2.0.0 Ready to start TLS\r\n')
          write('250 this is not a tls handshake\r\n')
          return
        }
        write('454 4.7.0 TLS not available\r\n')
        return
      }
      if (verb === 'AUTH' && args[0]?.toUpperCase() === 'LOGIN') {
        phase = 'login-user'
        write('334 VXNlcm5hbWU6\r\n')
        return
      }
      if (verb === 'AUTH') {
        write('235 2.7.0 Authentication succeeded\r\n')
        return
      }
      if (verb === 'MAIL' || verb === 'RCPT' || verb === 'RSET' || verb === 'NOOP') {
        write('250 2.0.0 Ok\r\n')
        return
      }
      if (verb === 'DATA') {
        phase = 'data'
        write('354 End data with <CR><LF>.<CR><LF>\r\n')
        return
      }
      if (verb === 'QUIT') {
        write('221 2.0.0 Bye\r\n')
        socket.end()
        return
      }
      write('500 5.5.2 Command not recognized\r\n')
    }

    socket.on('data', (chunk: Buffer) => {
      clientBytes.push(chunk)
      if (phase === 'ignore') return
      pending += chunk.toString('latin1')
      for (;;) {
        const split = pending.indexOf('\n')
        if (split < 0) return
        const line = pending.slice(0, split).replace(/\r$/, '')
        pending = pending.slice(split + 1)
        if (phase === 'data') {
          if (line === '.') {
            phase = 'command'
            write('250 2.0.0 Queued\r\n')
          }
          continue
        }
        if (phase === 'login-user') {
          phase = 'login-pass'
          write('334 UGFzc3dvcmQ6\r\n')
          continue
        }
        if (phase === 'login-pass') {
          phase = 'command'
          write('235 2.7.0 Authentication succeeded\r\n')
          continue
        }
        onCommand(line)
      }
    })

    write('220 mail.example.com ESMTP\r\n')
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('relay failed to bind')
      resolve({
        port: address.port,
        transcript: () => Buffer.concat(clientBytes).toString('latin1'),
        close: () => {
          for (const socket of sockets) socket.destroy()
          server.close()
        },
      })
    })
  })
}

/** True when `password` can be read back from cleartext SMTP, including AUTH PLAIN and AUTH LOGIN. */
function cleartextCarriesPassword(transcript: string, password: string): boolean {
  if (transcript.includes(password)) return true
  for (const rawLine of transcript.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    const plain = /^AUTH PLAIN\s+(\S+)/i.exec(line)
    if (plain?.[1] !== undefined && Buffer.from(plain[1], 'base64').toString('utf8').includes(password)) return true
    if (/^[A-Za-z0-9+/=]+$/.test(line) && line.length >= 4 && line.length % 4 === 0) {
      if (Buffer.from(line, 'base64').toString('utf8').includes(password)) return true
    }
  }
  return false
}

function passwordSettings(port: number, overrides: { smtpSecure?: boolean; smtpUsername?: string; smtpPassword?: string } = {}) {
  return {
    ...TEST_EMAIL_SETTINGS,
    smtpHost: '127.0.0.1',
    smtpPort: port,
    smtpSecure: false,
    smtpUsername: SMTP_USERNAME,
    smtpPassword: SMTP_PASSWORD,
    ...overrides,
  }
}

const relays: Relay[] = []

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  for (const relay of relays.splice(0)) relay.close()
  cleanupTestApps()
  vi.restoreAllMocks()
})

describe('outbound SMTP requires STARTTLS when a password is stored and implicit TLS is off', () => {
  it('createSmtpSender does not send the password or the message when EHLO omits STARTTLS', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const send = createSmtpSender(smtpGreetingName('https://crm.example.com'))(passwordSettings(relay.port))
    const outcome = await send({
      to: ['dana@example.com'],
      subject: 'Hi',
      html: '<p>lead-body-marker-9f3c</p>',
    }).then(
      () => 'sent' as const,
      () => 'rejected' as const,
    )
    const transcript = relay.transcript()
    expect({
      outcome,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      messageInCleartext: transcript.includes('lead-body-marker-9f3c'),
    }).toEqual({ outcome: 'rejected', passwordInCleartext: false, messageInCleartext: false })
  })

  it('sendTestEmail does not send the password or the message when EHLO omits STARTTLS', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const result = await sendTestEmail({ createSender: smtpSender }, passwordSettings(relay.port), 'ops@example.com')
    const transcript = relay.transcript()
    expect({
      ok: result.ok,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      messageInCleartext: transcript.includes(TEST_MESSAGE_MARKER),
    }).toEqual({ ok: false, passwordInCleartext: false, messageInCleartext: false })
  })

  it('POST /api/v1/settings/email/test does not send the password or the message when EHLO omits STARTTLS', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const testApp = createTestApp()
    const authorization = await setupAdmin(testApp)
    const saved = await testApp.app.request('/api/v1/settings/email', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify(passwordSettings(relay.port)),
    })
    expect(saved.status).toBe(200)

    const res = await testApp.app.request('/api/v1/settings/email/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify({ to: 'ops@example.com' }),
    })
    const transcript = relay.transcript()
    expect({
      status: res.status,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      messageInCleartext: transcript.includes(TEST_MESSAGE_MARKER),
    }).toEqual({ status: 502, passwordInCleartext: false, messageInCleartext: false })
  })

  it('POST /api/v1/settings/email/templates/new_lead_notify/test does not send the password or the draft when EHLO omits STARTTLS', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const testApp = createTestApp()
    const authorization = await setupAdmin(testApp)
    const saved = await testApp.app.request('/api/v1/settings/email', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify(passwordSettings(relay.port)),
    })
    expect(saved.status).toBe(200)

    const res = await testApp.app.request('/api/v1/settings/email/templates/new_lead_notify/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify({ body: `<p>${TEMPLATE_MARKER}</p>` }),
    })
    const transcript = relay.transcript()
    expect({
      status: res.status,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      messageInCleartext: transcript.includes(TEMPLATE_MARKER),
    }).toEqual({ status: 502, passwordInCleartext: false, messageInCleartext: false })
  })

  it('sendNewLeadEmails does not send the password or the lead when EHLO omits STARTTLS', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const testApp = createTestApp()
    await setupAdmin(testApp)
    configureEmail(testApp, passwordSettings(relay.port))
    const leadId = await submitLead(testApp, { name: LEAD_NAME, email: LEAD_EMAIL, phone: LEAD_PHONE })

    const deps: EmailDeps = {
      db: testApp.db,
      appUrl: 'https://crm.example.com',
      createSender: createSmtpSender(smtpGreetingName('https://crm.example.com')),
      retry: { maxAttempts: 1, jitterRatio: 0 },
    }
    await sendNewLeadEmails(deps, leadId)

    const recordedSends = testApp.db
      .select({ type: leadEvents.type })
      .from(leadEvents)
      .where(eq(leadEvents.leadId, leadId))
      .all()
      .filter((event) => event.type === 'email_sent').length
    const transcript = relay.transcript()
    expect({
      recordedSends,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      leadInCleartext:
        transcript.includes(LEAD_EMAIL) || transcript.includes(LEAD_PHONE) || transcript.includes(LEAD_NAME),
    }).toEqual({ recordedSends: 0, passwordInCleartext: false, leadInCleartext: false })
  })

  it('still sends in cleartext when no username or password is stored', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const send = smtpSender(
      passwordSettings(relay.port, { smtpUsername: '', smtpPassword: '' }),
    )
    const outcome = await send({
      to: ['dana@example.com'],
      subject: 'Hi',
      html: '<p>relay-body-marker-9f3c</p>',
    }).then(
      () => 'sent' as const,
      () => 'rejected' as const,
    )
    const transcript = relay.transcript()
    expect({
      outcome,
      usedAuth: /\bAUTH\b/.test(transcript),
      messageInCleartext: transcript.includes('relay-body-marker-9f3c'),
    }).toEqual({ outcome: 'sent', usedAuth: false, messageInCleartext: true })
  })

  it('does not speak SMTP in cleartext when smtpSecure is on', async () => {
    const relay = await startRelay('omit-starttls')
    relays.push(relay)
    const send = smtpSender(passwordSettings(relay.port, { smtpSecure: true }))
    const outcome = await send({
      to: ['dana@example.com'],
      subject: 'Hi',
      html: '<p>implicit-tls-marker-9f3c</p>',
    }).then(
      () => 'sent' as const,
      () => 'rejected' as const,
    )
    const transcript = relay.transcript()
    expect({
      outcome,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      spokeSmtp: transcript.includes('EHLO') || transcript.includes('AUTH'),
      messageInCleartext: transcript.includes('implicit-tls-marker-9f3c'),
    }).toEqual({ outcome: 'rejected', passwordInCleartext: false, spokeSmtp: false, messageInCleartext: false })
  })

  it('does not send the password when STARTTLS is advertised and then refused', async () => {
    const relay = await startRelay('refuse-starttls')
    relays.push(relay)
    const send = smtpSender(passwordSettings(relay.port))
    const outcome = await send({
      to: ['dana@example.com'],
      subject: 'Hi',
      html: '<p>refused-upgrade-marker-9f3c</p>',
    }).then(
      () => 'sent' as const,
      () => 'rejected' as const,
    )
    const transcript = relay.transcript()
    expect({
      outcome,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      messageInCleartext: transcript.includes('refused-upgrade-marker-9f3c'),
    }).toEqual({ outcome: 'rejected', passwordInCleartext: false, messageInCleartext: false })
  })

  it('does not send the password when the STARTTLS reply is not a TLS handshake', async () => {
    const relay = await startRelay('break-starttls')
    relays.push(relay)
    const send = smtpSender(passwordSettings(relay.port))
    const outcome = await send({
      to: ['dana@example.com'],
      subject: 'Hi',
      html: '<p>broken-upgrade-marker-9f3c</p>',
    }).then(
      () => 'sent' as const,
      () => 'rejected' as const,
    )
    const transcript = relay.transcript()
    expect({
      outcome,
      passwordInCleartext: cleartextCarriesPassword(transcript, SMTP_PASSWORD),
      messageInCleartext: transcript.includes('broken-upgrade-marker-9f3c'),
    }).toEqual({ outcome: 'rejected', passwordInCleartext: false, messageInCleartext: false })
  })
})

async function submitLead(testApp: TestApp, body: Record<string, unknown>): Promise<number> {
  const res = await testApp.app.request(`/api/intake/${defaultFormKey(testApp)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status !== 201) throw new Error(`intake failed: ${res.status}`)
  const [lead] = testApp.db.select({ id: leads.id }).from(leads).all().toReversed()
  if (lead === undefined) throw new Error('intake created no lead')
  return lead.id
}
