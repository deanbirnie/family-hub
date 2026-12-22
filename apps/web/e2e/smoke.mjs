// End-to-end check of the web app against a real server: first-run setup,
// two-factor set-up (the code is worked out here from the key the page shows,
// as an authenticator app would), the hub, inviting a member who joins and
// sets up their own two-factor sign-in, signing out and back in, and the
// phone layout.
//
//   npm run e2e -w @family-hub/web        (builds first)
//   SCREENSHOTS=1 ... also saves screenshots to apps/web/test-results
//
// Uses CHROME_PATH when set (CI), otherwise Playwright's own Chromium.
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { documentChecks } from './documents.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const out = resolve(here, '../test-results')
const shots = process.env.SCREENSHOTS === '1'
mkdirSync(out, { recursive: true })

// ---- an authenticator app, in a few lines ----
function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let value = 0
  const bytes = []
  for (const ch of text.replace(/\s/g, '')) {
    value = ((value << 5) | alphabet.indexOf(ch)) & 0xffff
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}
function totp(secret, offsetSteps = 0) {
  const counter = Math.floor(Date.now() / 30000) + offsetSteps
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', base32(secret)).update(msg).digest()
  const o = mac[mac.length - 1] & 15
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
/** Waits for the next 30-second step, so a code is not the one just used. */
async function nextCode(secret) {
  const wait = 30000 - (Date.now() % 30000) + 200
  await new Promise((r) => setTimeout(r, wait))
  return totp(secret)
}

const freePort = () =>
  new Promise((res) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => res(port))
    })
  })

// A tiny mail server on this machine, so the hub's email can be checked (phase 9).
const mailbox = []
const smtp = createServer((socket) => {
  let inData = false
  let buffer = ''
  let message = ''
  socket.write('220 e2e ESMTP\r\n')
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    let i
    while ((i = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 2)
      if (inData) {
        if (line === '.') {
          inData = false
          mailbox.push(message)
          message = ''
          socket.write('250 queued\r\n')
        } else message += `${line}\r\n`
      } else if (/^EHLO/i.test(line)) socket.write('250-e2e\r\n250 SIZE 10000000\r\n')
      else if (/^DATA/i.test(line)) {
        inData = true
        socket.write('354 go\r\n')
      } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n')
      else socket.write('250 ok\r\n')
    }
  })
})
await new Promise((r) => smtp.listen(0, '127.0.0.1', r))

// A tiny GitHub on this machine, for turning reports into issues (issue #96). It
// creates the first issue but loses the answer, as a dropped connection would.
const issues = []
const github = createHttpServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const answer = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (req.headers.authorization !== 'Bearer e2etoken1234') return answer(401, {})
    if (req.method === 'GET') return answer(200, issues)
    const issue = JSON.parse(body)
    issues.push({ ...issue, number: issues.length + 1, labels: issue.labels.map((name) => ({ name })) })
    if (issues.length === 1) return req.socket.destroy()
    answer(201, issues.at(-1))
  })
})
await new Promise((r) => github.listen(0, '127.0.0.1', r))

const data = mkdtempSync(join(tmpdir(), 'family-hub-e2e-'))
const port = await freePort()
const server = spawn(process.execPath, ['apps/server/src/main.ts'], {
  cwd: repo,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', FAMILY_HUB_DATA: data, FAMILY_HUB_KEY_FILE: join(data + '-key', 'server.key'), FAMILY_HUB_WEB_DIR: 'apps/web/dist', FAMILY_HUB_VERSION: 'e2e', FAMILY_HUB_SMTP_HOST: '127.0.0.1', FAMILY_HUB_SMTP_PORT: String(smtp.address().port), FAMILY_HUB_SMTP_SECURITY: 'none', FAMILY_HUB_SMTP_FROM: 'hub@example.com', FAMILY_HUB_REPORTS_TO: 'alex', FAMILY_HUB_GITHUB_TOKEN: 'e2etoken1234', FAMILY_HUB_GITHUB_API: `http://127.0.0.1:${github.address().port}` },
  stdio: ['ignore', 'inherit', 'inherit'],
})
const base = `http://localhost:${port}`
for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${base}/api/health`)).ok) break
  } catch {}
  if (i > 50) throw new Error('server did not start')
  await new Promise((r) => setTimeout(r, 100))
}

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
let failed = false
try {
  // Somewhere in Cape Town, for "Arrived" (phase 10).
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: shots ? 2 : 1, geolocation: { latitude: -33.9249, longitude: 18.4241, accuracy: 15 }, permissions: ['geolocation'] })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  // 401s while signed out (and for the deliberately wrong password) are expected.
  page.on('console', (m) => m.type() === 'error' && !/status of 401/.test(m.text()) && errors.push(m.text()))
  const shot = async (p, name) => shots && p.screenshot({ path: join(out, `${name}.png`), fullPage: true, animations: 'disabled' })
  /** The page as it is now fits a phone: nothing scrolls sideways at 390 or 320 wide. */
  const fits = async (p, name) => {
    const size = p.viewportSize()
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 844 })
      const wide = await p.evaluate(() => {
        if (document.documentElement.scrollWidth <= innerWidth) return null
        const over = [...document.querySelectorAll('.content *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4)
        return `${document.documentElement.scrollWidth}: ${over.map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class')}`).join(', ')}`
      })
      if (wide) throw new Error(`${name} scrolls sideways at ${width} wide (${wide})`)
      if (width === 390) await shot(p, `${name}-phone`)
    }
    if (shots) {
      await p.setViewportSize({ width: 390, height: 844 })
      await p.emulateMedia({ colorScheme: 'dark' })
      await shot(p, `${name}-phone-dark`)
      await p.emulateMedia({ colorScheme: null })
    }
    await p.setViewportSize(size)
  }

  // First run: the admin.
  await page.goto(base)
  await page.getByRole('heading', { name: 'Welcome' }).waitFor()
  await shot(page, '01-setup')
  await page.getByLabel('Family name').fill('The Testers')
  await page.getByLabel('Your name').fill('Alex Tester')
  await page.getByLabel('Username').fill('alex')
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery staple')
  await page.getByLabel('Password again').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Create the family hub' }).click()

  // Two-factor set-up is required before anything else.
  await page.getByRole('heading', { name: 'Set up two-factor sign-in' }).waitFor()
  await page.getByRole('img', { name: 'QR code for your authenticator app' }).waitFor()
  await shot(page, '02-two-factor-setup')
  const secret = (await page.getByLabel('Setup key').textContent()).replace(/\s/g, '')
  await page.getByLabel('6-digit code').fill(totp(secret))
  await page.getByRole('button', { name: 'Turn on two-factor sign-in' }).click()
  await page.getByRole('heading', { name: 'Save your recovery codes' }).waitFor()
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).locator('li').allTextContents()
  if (codes.length !== 10) throw new Error(`expected 10 recovery codes, got ${codes.length}`)
  await shot(page, '03-recovery-codes')
  await page.getByLabel('I have saved my recovery codes').check()
  await page.getByRole('button', { name: 'Continue' }).click()

  // The hub.
  await page.getByRole('heading', { name: /Good (morning|afternoon|evening), Alex/ }).waitFor()
  await page.getByRole('navigation', { name: 'Your hub' }).getByRole('link', { name: 'Files' }).waitFor()
  // What is not built yet is named quietly, not shown as a module.
  await page.getByText(/^Planned:/).waitFor()
  // Parents are reminded to save the server key until one confirms it.
  await page.getByText('Save the server key to your password manager.').waitFor()
  await shot(page, '04-home')
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Files' }).click()
  await page.getByRole('heading', { name: 'No documents yet' }).waitFor()
  await page.getByLabel('Choose documents').setInputFiles({ name: 'Policy.txt', mimeType: 'text/plain', buffer: Buffer.from('Family paperwork') })
  await page.getByText('1 document uploaded.').waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Policy.txt', exact: true }).click()])
  if (download.suggestedFilename() !== 'Policy.txt') throw new Error('wrong document name')
  await documentChecks(page, (name) => shot(page, name))
  await shot(page, '05-files')

  // Invite a member.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Family' }).click()
  await page.getByRole('button', { name: 'Invite someone' }).click()
  await page.getByLabel('Their name').fill('Sam Tester')
  await page.getByRole('button', { name: 'Create invite link' }).click()
  const link = (await page.locator('.dialog .secret').textContent()).trim()
  if (!link.startsWith(`${base}/invite/`)) throw new Error(`unexpected invite link ${link}`)
  await shot(page, '06-invite')
  await page.getByRole('button', { name: 'Done' }).click()
  await page.getByText('Waiting to join').waitFor()

  // The member joins in their own browser and must set up two-factor too.
  const sam = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage()
  await sam.goto(link)
  await sam.getByRole('heading', { name: 'Join The Testers' }).waitFor()
  await sam.getByLabel('Username').fill('sam')
  await sam.getByLabel('Password', { exact: true }).fill('another long passphrase')
  await sam.getByLabel('Password again').fill('another long passphrase')
  await sam.getByRole('button', { name: 'Join' }).click()
  await sam.getByRole('heading', { name: 'Set up two-factor sign-in' }).waitFor()
  const samSecret = (await sam.getByLabel('Setup key').textContent()).replace(/\s/g, '')
  await sam.getByLabel('6-digit code').fill(totp(samSecret))
  await sam.getByRole('button', { name: 'Turn on two-factor sign-in' }).click()
  await sam.getByLabel('I have saved my recovery codes').check()
  await sam.getByRole('button', { name: 'Continue' }).click()
  await sam.getByRole('heading', { name: /Good (morning|afternoon|evening), Sam/ }).waitFor()
  // Members cannot invite.
  await sam.goto(`${base}/files`)
  await sam.getByText('Policy.txt', { exact: true }).waitFor()
  await sam.getByRole('button', { name: 'More for Policy.txt', exact: true }).click()
  await sam.getByRole('menuitem', { name: 'Rename' }).click()
  await sam.getByLabel('Name', { exact: true }).fill('Shared policy.txt')
  await sam.getByRole('button', { name: 'Save', exact: true }).click()
  await sam.getByRole('dialog').waitFor({ state: 'hidden' })
  await sam.getByRole('button', { name: 'Shared policy.txt', exact: true }).waitFor()
  await sam.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Family' }).click()
  await sam.getByText('Alex Tester').waitFor()
  if (await sam.getByRole('button', { name: 'Invite someone' }).count()) throw new Error('a member can see the invite button')

  // Members are not reminded about the server key.
  if (await sam.getByText('Save the server key to your password manager.').count()) throw new Error('a member sees the server key reminder')

  // The reminder leads to Settings: show the key with a fresh code, confirm it is saved.
  await page.getByRole('button', { name: 'Save it now' }).click()
  await page.getByRole('heading', { name: 'Server key' }).waitFor()
  await page.getByLabel('Enter a code from your authenticator app to show the key').fill(await nextCode(secret))
  await page.getByRole('button', { name: 'Show the key' }).click()
  const shownKey = (await page.getByLabel('Server key').textContent()).trim()
  if (!/^[A-Za-z0-9+/]{43}=$/.test(shownKey)) throw new Error(`unexpected server key ${shownKey}`)
  await shot(page, '07a-server-key')
  await page.getByRole('button', { name: 'I’ve saved it in my password manager' }).click()
  await page.getByText('Saved', { exact: true }).waitFor()
  await page.goto(base)
  await page.getByRole('heading', { name: /Good (morning|afternoon|evening), Alex/ }).waitFor()
  if (await page.getByText('Save the server key to your password manager.').count()) throw new Error('the server key reminder is still shown after saving')

  // The family vault. Chromium's virtual authenticator stands in for a passkey
  // (with the PRF extension, which is what unwraps the family key).
  const authenticator = async (p) => {
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
    })
  }
  await authenticator(page)
  await page.goto(`${base}/settings/security`)
  const vaultCard = page.locator('section', { has: page.getByRole('heading', { name: 'Family vault' }) })
  await vaultCard.getByRole('button', { name: 'Set up the family vault' }).click()
  const recoveryKey = (await page.getByLabel('Recovery key', { exact: true }).textContent()).trim()
  if (!/^FH1-([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/.test(recoveryKey)) throw new Error(`unexpected recovery key ${recoveryKey}`)
  await shot(page, '07b-vault-setup')
  // Not until the recovery key is confirmed saved.
  if (await vaultCard.getByRole('button', { name: 'Create the vault and add a passkey' }).isEnabled()) throw new Error('the vault can be created before saving the recovery key')
  await page.getByLabel('I have saved the recovery key in my password manager').check()
  await vaultCard.getByRole('button', { name: 'Create the vault and add a passkey' }).click()
  await vaultCard.getByText('Open on this device').waitFor()
  await vaultCard.getByText(/^Passkey: /).waitFor()
  await vaultCard.getByRole('button', { name: 'Lock now' }).click()
  await vaultCard.getByRole('button', { name: 'Open with your passkey' }).click()
  await vaultCard.getByText('Open on this device').waitFor()
  await shot(page, '07c-vault-open')

  // A second browser for the same parent gets access by pairing: a code and
  // six words that must match on both screens.
  const second = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, storageState: await context.storageState() })).newPage()
  second.on('pageerror', (e) => errors.push(e.message))
  await second.goto(`${base}/settings/security`)
  const secondVault = second.locator('section', { has: second.getByRole('heading', { name: 'Family vault' }) })
  await secondVault.getByText('Locked', { exact: true }).waitFor()
  await secondVault.getByRole('button', { name: 'Get access from another device' }).click()
  const pairingCode = (await second.getByLabel('Pairing code').textContent()).trim()
  const newDeviceWords = (await second.getByLabel('Check words').textContent()).trim()
  await shot(second, '07d-vault-pair-request')
  await vaultCard.getByRole('button', { name: 'Approve a new device' }).click()
  await page.getByLabel('Code shown on the new device').fill(pairingCode.toLowerCase())
  await vaultCard.getByRole('button', { name: 'Continue' }).click()
  const approverWords = (await page.getByLabel('Check words').textContent()).trim()
  if (approverWords !== newDeviceWords) throw new Error(`check words differ: ${approverWords} / ${newDeviceWords}`)
  await shot(page, '07e-vault-approve')
  await vaultCard.getByRole('button', { name: 'The words match: approve' }).click()
  await vaultCard.getByText('Approved. The other device can now open the family vault.').waitFor()
  await vaultCard.getByRole('button', { name: 'Done' }).click()
  await secondVault.getByText('Open on this device').waitFor({ timeout: 15000 })

  // Locked again, the second browser opens the vault with the recovery key
  // (and a fresh authenticator code).
  await secondVault.getByRole('button', { name: 'Lock now' }).click()
  await secondVault.getByRole('button', { name: 'Use the recovery key' }).click()
  await secondVault.getByLabel('Recovery key', { exact: true }).fill(recoveryKey.toLowerCase())
  await secondVault.getByLabel('Code from your authenticator app').fill(await nextCode(secret))
  await secondVault.getByRole('button', { name: 'Open the vault' }).click()
  await secondVault.getByText('Open on this device').waitFor()
  await second.context().close()

  // Members never see the vault.
  await sam.goto(`${base}/settings/security`)
  await sam.getByRole('heading', { name: 'Where you’re signed in' }).waitFor()
  if (await sam.getByRole('heading', { name: 'Family vault' }).count()) throw new Error('a member sees the family vault')

  // Quick Info, in the open vault: records are encrypted on the device.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Quick Info' }).click()
  await page.getByRole('heading', { name: 'Quick Info' }).waitFor()
  await page.getByRole('button', { name: 'Add a person' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Alex Tester' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click()
  const alexCard = page.locator('section.card', { has: page.getByRole('heading', { name: 'Alex Tester' }) })
  await alexCard.getByRole('button', { name: 'Add personal details' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Full legal name').fill('Alex Quinn Tester')
  await dialog.getByLabel('South African ID number').fill('8001015009088')
  await dialog.getByText('check digit is wrong').waitFor()
  await dialog.getByLabel('South African ID number').fill('8001015009087')
  if ((await dialog.getByLabel('Date of birth').inputValue()) !== '1980-01-01') throw new Error('date of birth not filled from the ID number')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await alexCard.getByText('Alex Quinn Tester').waitFor()
  // Masked until tapped.
  if (await alexCard.getByText('8001015009087').count()) throw new Error('the ID number is shown unmasked')
  await alexCard.getByRole('button', { name: 'Show South African ID number' }).click()
  await alexCard.getByText('8001015009087').waitFor()
  await shot(page, '07f-quick-info')
  // The server holds only ciphertext.
  const stored = await page.evaluate(async () => (await fetch('/api/quick-info')).text())
  if (stored.includes('8001015009087') || stored.includes('Alex Quinn Tester')) throw new Error('Quick Info reached the server unencrypted')

  // Family Contacts: add, search, export, and use as an emergency contact.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Contacts' }).click()
  await page.getByRole('heading', { name: 'Contacts', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Add contact' }).click()
  const contactDialog = page.getByRole('dialog')
  await contactDialog.getByLabel('Name').fill('Gran Tester')
  await contactDialog.getByLabel('Phone 1', { exact: true }).fill('+27 82 555 0101')
  await contactDialog.getByLabel('Shared note').fill('Spare key is with her')
  await contactDialog.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'Edit Gran Tester' }).waitFor()
  await page.getByLabel('Search contacts').fill('0101')
  await page.getByRole('link', { name: 'Call Gran Tester (Mobile)' }).waitFor()
  await shot(page, '07g-contacts')
  await fits(page, '07g-contacts')
  await page.getByRole('button', { name: 'Export' }).click()
  const [vcf] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Save file' }).click()])
  const vcard = readFileSync(await vcf.path(), 'utf8')
  if (!vcard.includes('FN:Gran Tester') || vcard.includes('Spare key')) throw new Error(`unexpected vCard export:\n${vcard}`)
  // People and dates: Gran's birthday (year known) in five days, and a grandchild added in one step.
  const soon = new Date(Date.now() + 5 * 86_400_000)
  await page.getByRole('button', { name: 'Edit Gran Tester' }).click()
  const gran = page.getByRole('dialog')
  await gran.getByRole('button', { name: 'Add a date' }).click()
  await gran.getByLabel('Date 1: day').selectOption(String(soon.getDate()))
  await gran.getByLabel('Date 1: month').selectOption(String(soon.getMonth() + 1))
  await gran.getByLabel('Date 1: year (optional)').fill(String(soon.getFullYear() - 80))
  // A young grandchild is kept on Gran's contact (not a contact of her own).
  await gran.getByRole('button', { name: 'Add a child' }).click()
  await gran.getByLabel('Child’s name').fill('Isla Tester')
  await gran.getByLabel('I know their birthday').uncheck()
  await gran.getByRole('button', { name: 'Add child', exact: true }).click()
  await gran.getByRole('button', { name: 'Edit Isla Tester' }).waitFor()
  await gran.getByRole('button', { name: 'Save' }).click()
  await gran.waitFor({ state: 'detached' })
  const thisMonth = page.locator('section.card', { has: page.getByRole('heading', { name: 'Coming up this month' }) })
  await thisMonth.getByText('in 5 days · turns 80').waitFor()
  await shot(page, '07g2-people-dates')
  await page.getByLabel('Search contacts').fill('')
  if (await page.getByRole('button', { name: 'Edit Isla Tester' }).count()) throw new Error('a child kept on a contact shows in the main list')
  // Thandi, a full contact, linked as Gran's daughter: she shows Gran as her parent.
  await page.getByRole('button', { name: 'Add contact' }).click()
  await page.getByRole('dialog').getByLabel('Name').fill('Thandi Tester')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Edit Thandi Tester' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Link someone in Contacts' }).click()
  await page.getByRole('dialog').getByLabel('Who').selectOption({ label: 'Gran Tester' })
  await page.getByRole('dialog').getByLabel('Relationship').selectOption('parent')
  await page.getByRole('dialog').getByRole('button', { name: 'Link', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Gran Tester', exact: true }).waitFor()
  await page.getByRole('dialog').getByText('Parent', { exact: true }).waitFor()
  // Keeping in touch: "We spoke", a life event and a gift idea, all on her timeline.
  const thandi = page.getByRole('dialog')
  await thandi.getByRole('button', { name: 'We spoke today' }).click()
  await thandi.getByText('· in touch').waitFor()
  await thandi.getByRole('button', { name: 'Add a note or life event' }).click()
  await thandi.getByLabel('Kind of entry').selectOption('event')
  await thandi.getByLabel('Life event').selectOption('new_job')
  await thandi.getByLabel('Entry text').fill('Started at the hospital')
  await thandi.getByRole('button', { name: 'Add to timeline' }).click()
  await thandi.getByText('Started at the hospital').waitFor()
  await thandi.getByRole('button', { name: 'Add a gift idea' }).click()
  await thandi.getByLabel('Gift idea').fill('Hiking boots')
  await thandi.getByRole('button', { name: 'Add gift idea', exact: true }).click()
  await thandi.getByRole('button', { name: 'Mark Hiking boots as given' }).click()
  await thandi.getByText('Given before').waitFor()
  await shot(page, '07g3-timeline')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).first().click()
  // Nothing readable about Gran in what the server stores is checked by the server tests; the home page lists her birthday.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Home', exact: true }).click()
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'Coming up' }) }).getByText('Gran Tester’s birthday').waitFor()
  // Import from a vCard file: a preview first, then the chosen people, with family linked by name.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Contacts' }).click()
  await page.getByRole('button', { name: 'Import' }).click()
  const importing = page.getByRole('dialog')
  await importing.getByLabel('vCard file').setInputFiles({
    name: 'contacts.vcf',
    mimeType: 'text/vcard',
    buffer: Buffer.from(
      'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sipho Tester\r\nBDAY:--03-15\r\nitem1.X-ABRELATEDNAMES:Thandi Tester\r\nitem1.X-ABLabel:_$!<Spouse>!$_\r\nEND:VCARD\r\n' +
        'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Gran Tester\r\nEND:VCARD\r\n',
    ),
  })
  await importing.getByText('Looks like Gran Tester').waitFor()
  await importing.getByRole('button', { name: 'Add 1 person' }).click()
  await importing.getByText('Added 1 person, and linked 1 relationship').waitFor()
  await importing.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'Edit Sipho Tester' }).waitFor()
  // A group, Gran in it, and its address labels.
  await page.getByRole('button', { name: 'Groups' }).click()
  await page.getByRole('dialog').getByLabel('New group name').fill('Christmas cards')
  await page.getByRole('dialog').getByRole('button', { name: 'Add group' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Rename Christmas cards' }).waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('button', { name: 'Edit Gran Tester' }).click()
  await page.getByRole('dialog').getByLabel('Christmas cards').check()
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('group', { name: 'Group' }).getByRole('button', { name: 'Christmas cards' }).click()
  if (await page.getByRole('button', { name: 'Edit Sipho Tester' }).count()) throw new Error('the group filter shows people outside the group')
  await page.getByRole('button', { name: 'Export' }).click()
  await page.getByRole('dialog').getByLabel('Who').selectOption({ label: 'Group: Christmas cards' })
  await page.getByRole('dialog').getByLabel(/Birthdays and anniversaries \(\.ics\)/).check()
  const [ics] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Save file' }).click()])
  const calendar = readFileSync(await ics.path(), 'utf8')
  if (!calendar.includes('SUMMARY:Gran Tester’s birthday') || calendar.includes('Sipho')) throw new Error(`unexpected calendar export:\n${calendar}`)
  await page.getByRole('group', { name: 'Group' }).getByRole('button', { name: 'Christmas cards' }).click()
  // The family calendar: a weekly event tagged to me, sent out as .ics.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Calendar' }).click()
  await page.getByRole('heading', { name: 'Calendar', exact: true }).waitFor()
  await page.getByRole('button', { name: 'New event' }).click()
  const ev = page.getByRole('dialog')
  const tomorrow = new Date(Date.now() + 86_400_000)
  const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
  await ev.getByLabel('Title').fill('Swimming')
  await ev.locator('#ev-start').fill(tomorrowIso)
  await ev.locator('#ev-start-time').fill('16:00')
  await ev.locator('#ev-end').fill(tomorrowIso)
  await ev.locator('#ev-end-time').fill('17:00')
  await ev.getByRole('button', { name: 'Family' }).click()
  await ev.locator('#ev-repeat').selectOption('weekly')
  await ev.getByRole('button', { name: 'Save' }).click()
  await ev.waitFor({ state: 'detached' })
  await page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Agenda' }).click()
  await page.getByRole('button', { name: /Swimming/ }).first().click()
  await page.getByRole('dialog').getByText('Every week').waitFor()
  const [evIcs] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Add to my calendar' }).click()])
  const evText = readFileSync(await evIcs.path(), 'utf8')
  if (!evText.includes('SUMMARY:Swimming') || !evText.includes('RRULE:FREQ=WEEKLY')) throw new Error(`unexpected event export:\n${evText}`)
  await shot(page, '07i-calendar')
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click()
  // Importing an .ics file: its events wait in the inbox until accepted.
  const concert = new Date(Date.now() + 3 * 86_400_000)
  const concertDay = `${concert.getFullYear()}${String(concert.getMonth() + 1).padStart(2, '0')}${String(concert.getDate()).padStart(2, '0')}`
  await page.getByRole('button', { name: 'Outside calendars' }).click()
  await page.getByRole('dialog').getByLabel('Calendar file').setInputFiles({
    name: 'school.ics',
    mimeType: 'text/calendar',
    buffer: Buffer.from(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:concert@school\r\nDTSTART;VALUE=DATE:${concertDay}\r\nSUMMARY:School concert\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`),
  })
  await page.getByRole('dialog').getByText('1 event is waiting in the inbox').waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('button', { name: 'Inbox (1)' }).click()
  await page.getByRole('dialog').getByText('School concert').waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Accept School concert' }).click()
  await page.getByRole('dialog').getByText('Nothing waiting.').waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('button', { name: /School concert/ }).first().waitFor()
  const nav2 = page.getByRole('navigation', { name: 'Main' }).first()
  await nav2.getByRole('link', { name: 'Quick Info' }).click()
  await alexCard.getByRole('button', { name: 'Choose emergency contacts' }).click()
  await alexCard.getByLabel('First call').selectOption({ label: 'Gran Tester' })
  await alexCard.getByRole('button', { name: 'Save', exact: true }).click()
  await alexCard.getByRole('link', { name: 'Call Gran Tester' }).waitFor()
  // A passport expiry date becomes a reminder (only the date leaves the device) and shows under "Coming up".
  await alexCard.getByRole('button', { name: 'Add passport' }).click()
  const expiry = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
  await page.getByRole('dialog').getByLabel('Passport number').fill('A12345678')
  await page.getByRole('dialog').getByLabel('Expiry date').fill(expiry)
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  for (let i = 0; ; i++) {
    const dates = await page.evaluate(async () => (await fetch('/api/reminders/quick-info')).json())
    if (dates.dates.some((d) => d.field === 'expiry' && d.date)) {
      if (JSON.stringify(dates).includes('A12345678')) throw new Error('the passport number reached the server')
      break
    }
    if (i > 50) throw new Error(`the passport reminder was not registered: ${JSON.stringify(dates)}`)
    await page.waitForTimeout(100)
  }
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Home', exact: true }).click()
  const comingUp = page.locator('section.card', { has: page.getByRole('heading', { name: 'Coming up' }) })
  await comingUp.getByText('Passport renewal').waitFor()
  await comingUp.getByText('Alex Tester').waitFor()
  await comingUp.getByText('in 4 weeks').waitFor()
  await shot(page, '07h-coming-up')
  // Settings has the notifications card; the service worker that shows them is served.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Notifications' }).click()
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'Notifications' }) }).getByText('Send date and expiry reminders from').waitFor()
  const sw = await page.evaluate(async () => {
    const r = await fetch('/sw.js')
    return { status: r.status, type: r.headers.get('content-type'), text: await r.text() }
  })
  if (sw.status !== 200 || !sw.type?.includes('javascript') || !sw.text.includes("addEventListener('push'")) throw new Error(`service worker not served: ${JSON.stringify(sw)}`)
  // Health, in the open vault: a severe allergy, a medicine, and a history entry with a document in the Health folder.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Health' }).click()
  await page.getByRole('heading', { name: 'Health', exact: true }).waitFor()
  await page.getByText('This is your own health record').waitFor()
  await page.getByRole('button', { name: 'Add an allergy' }).click()
  const hd = page.getByRole('dialog')
  await hd.getByLabel('Allergic to').fill('Penicillin')
  await hd.getByLabel('How severe').selectOption('anaphylaxis')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Severe allergies:').waitFor()
  const section = (name) => page.getByRole('tab', { name, exact: true }).click()
  await section('Medicines & visits')
  await page.getByRole('button', { name: 'Add a medicine' }).click()
  await hd.getByLabel('Medicine', { exact: true }).fill('Ventolin')
  await hd.getByLabel('Dose and how often').fill('2 puffs when needed')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('2 puffs when needed').waitFor()
  // A severe allergy stays in view on every section.
  await section('History')
  await page.getByText('Severe allergies:').waitFor()
  await page.getByRole('button', { name: 'Add to history' }).click()
  await hd.getByLabel('Title').fill('Chest X-ray')
  await hd.getByLabel('Upload a health document').setInputFiles({ name: 'xray-report.txt', mimeType: 'text/plain', buffer: Buffer.from('Clear lungs.') })
  await hd.getByText('xray-report.txt').waitFor()
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'xray-report.txt' }).waitFor()
  // An appointment goes on the family calendar as "Appointment – name" (nothing medical); a measurement draws a chart.
  await section('Medicines & visits')
  await page.getByRole('button', { name: 'Add an appointment' }).click()
  const apptDay = new Date(Date.now() + 86_400_000)
  const apptIso = `${apptDay.getFullYear()}-${String(apptDay.getMonth() + 1).padStart(2, '0')}-${String(apptDay.getDate()).padStart(2, '0')}`
  await hd.getByLabel('Date', { exact: true }).fill(apptIso)
  await hd.getByLabel('What for').fill('Asthma review')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Asthma review').waitFor()
  const calendarEvents = await page.evaluate(async (day) => (await fetch(`/api/calendar/events?from=${day}&to=${day}`)).text(), apptIso)
  if (!calendarEvents.includes('Appointment – Alex Tester') || calendarEvents.includes('Asthma')) throw new Error(`unexpected calendar entry: ${calendarEvents}`)
  await fits(page, '07j-health-visits')
  // One measurement is a number with its date; the second makes it a chart.
  await section('Vaccines & growth')
  const measure = async (day, height, weight) => {
    await page.getByRole('button', { name: 'Add a measurement' }).click()
    await hd.getByLabel('Date', { exact: true }).fill(day)
    await hd.getByLabel('Height (cm)').fill(height)
    await hd.getByLabel('Weight (kg)').fill(weight)
    await hd.getByRole('button', { name: 'Save' }).click()
    await hd.waitFor({ state: 'detached' })
  }
  await measure(apptIso.replace(/^\d{4}/, (y) => String(Number(y) - 1)), '177', '79')
  await page.locator('.trend-single', { hasText: 'Weight' }).getByText('79 kg').waitFor()
  if (await page.getByRole('img', { name: 'Weight over time' }).count()) throw new Error('one measurement is drawn as a chart')
  await measure(apptIso.replace(/^\d{4}/, (y) => String(Number(y) - 1)).replace(/\d\d$/, (d) => (d === '01' ? '02' : '01')), '178', '80')
  await page.getByRole('img', { name: 'Weight over time' }).waitFor()
  await fits(page, '07j-health-growth')
  await section('Overview')
  await shot(page, '07j-health')
  await fits(page, '07j-health')
  // An episode: a medicine plan, a dose, a second dose too soon (warned, given with a reason), an observation, a hospital stay.
  await page.getByRole('button', { name: 'Start an episode' }).click()
  await hd.getByLabel('What is it').fill('Fever and cough')
  await hd.getByRole('button', { name: 'Start' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Open episode Fever and cough' }).click()
  await page.getByRole('button', { name: 'Add a medicine plan' }).click()
  await hd.getByLabel('Medicine', { exact: true }).fill('Paracetamol')
  await hd.getByLabel('Dose', { exact: true }).fill('5 ml')
  await hd.getByLabel('Every how many hours').fill('6')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('5 ml every 6 hours').waitFor()
  await page.getByRole('button', { name: 'Log a dose of Paracetamol' }).click()
  await hd.getByRole('button', { name: 'Save', exact: true }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/Next: due /).waitFor()
  await page.getByRole('button', { name: 'Log a dose of Paracetamol' }).click()
  await hd.getByText(/Too soon: the prescription says at least 6 hours apart/).waitFor()
  await hd.getByRole('button', { name: 'Save anyway' }).click()
  await hd.getByText('Say why it is being given anyway').waitFor()
  await hd.getByLabel('Why it is being given anyway').fill('Dr Naidoo said to')
  await hd.getByRole('button', { name: 'Save anyway' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Given against a warning: Dr Naidoo said to').waitFor()
  await page.getByRole('group', { name: 'Add to the timeline' }).getByRole('button', { name: 'Observation' }).click()
  await hd.getByLabel('Temperature (°C)').fill('38.6')
  await hd.getByRole('button', { name: 'Cough', exact: true }).click()
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.locator('.trend-single', { hasText: 'Temperature' }).getByText('38.6 °C').waitFor()
  await page.getByRole('button', { name: 'Admitted to hospital' }).click()
  await hd.getByLabel('Hospital', { exact: true }).fill('Red Cross Children’s')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByRole('group', { name: 'Add to the timeline' }).getByRole('button', { name: 'Vitals' }).waitFor()
  await shot(page, '07k-episode')
  await fits(page, '07k-episode')
  // A handover report, made in the browser: previewed, then saved as a PDF.
  await page.getByRole('button', { name: 'Handover report (PDF)' }).click()
  await hd.getByRole('button', { name: 'Make the PDF' }).click()
  await hd.getByRole('img', { name: 'PDF page 1' }).waitFor()
  await hd.getByRole('status').getByText(/Page 1 of \d/).waitFor()
  const [handover] = await Promise.all([page.waitForEvent('download'), hd.getByRole('button', { name: 'Save', exact: true }).click()])
  if (!/^Alex-Tester-Fever-and-cough-handover-\d{4}-\d{2}-\d{2}\.pdf$/.test(handover.suggestedFilename())) throw new Error(`unexpected report name ${handover.suggestedFilename()}`)
  const handoverBytes = readFileSync(await handover.path())
  if (handoverBytes.subarray(0, 8).toString('latin1') !== '%PDF-1.4') throw new Error('the handover report is not a PDF')
  await shot(page, '07l-handover')
  await page.keyboard.press('Escape')
  await hd.waitFor({ state: 'detached' })
  // The server holds only "a health reminder at this time" for the next dose.
  const doseReminders = await page.evaluate(async () => (await (await fetch('/api/reminders/health')).json()).items)
  if (!doseReminders.some((r) => /T\d{2}:\d{2}$/.test(r.date))) throw new Error(`no timed dose reminder: ${JSON.stringify(doseReminders)}`)
  // It shows on the home page while it is open.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Home', exact: true }).click()
  await page.getByText('Fever and cough').waitFor()
  await page.getByRole('button', { name: /Fever and cough/ }).click()
  // Closing it: the diagnosis goes to Conditions, the medicine to Medicines.
  await page.getByRole('button', { name: 'Close the episode' }).click()
  await hd.getByLabel('Diagnosis', { exact: true }).fill('Bronchiolitis')
  await hd.getByLabel('Add the diagnosis to Conditions').check()
  await hd.getByLabel('Add Paracetamol to Medicines').check()
  await hd.getByRole('button', { name: 'Close the episode' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/^Closed /).waitFor()
  await page.getByRole('button', { name: /’s health$/ }).click()
  await page.getByText('Bronchiolitis').first().waitFor()
  // The visit summary for a doctor, with the history of the last year.
  await page.getByRole('button', { name: 'Visit summary (PDF)' }).click()
  await hd.getByLabel('History').selectOption('year')
  await hd.getByRole('button', { name: 'Make the PDF' }).click()
  await hd.getByRole('img', { name: 'PDF page 1' }).waitFor()
  const [visit] = await Promise.all([page.waitForEvent('download'), hd.getByRole('button', { name: 'Save', exact: true }).click()])
  if (!visit.suggestedFilename().startsWith('Alex-Tester-health-summary-')) throw new Error(`unexpected summary name ${visit.suggestedFilename()}`)
  await page.keyboard.press('Escape')
  await hd.waitFor({ state: 'detached' })
  // Money: an account, a bill paid by hand (marked paid, then a price rise), a subscription on a free trial, and an overdue invoice with its PDF.
  const isoIn = (days) => {
    const d = new Date(Date.now() + days * 86_400_000)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Bills & budget' }).click()
  await page.getByRole('heading', { name: 'Getting started' }).waitFor()
  const tab = (name) => page.getByRole('tab', { name, exact: true }).click()
  await tab('Accounts')
  await page.getByRole('button', { name: 'Add an account' }).click()
  await hd.getByLabel('Nickname').fill('Joint')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Joint', { exact: true }).waitFor()
  await tab('Bills')
  await page.getByRole('button', { name: 'Add a bill' }).click()
  await hd.getByLabel('What it is').fill('Municipal rates')
  await hd.getByLabel('Amount (R)').fill('2 450,00')
  await hd.getByLabel('Next due date').fill(isoIn(2))
  await hd.getByLabel('How it is paid').selectOption('eft')
  await hd.getByLabel('From which account').selectOption({ label: 'Capitec, Joint' })
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/R\s2\s450\.00/).first().waitFor()
  await page.getByRole('button', { name: 'Mark Municipal rates paid' }).click()
  await hd.getByRole('button', { name: 'Mark paid' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/in 2 days\), paid/).waitFor()
  await page.getByRole('button', { name: 'Edit Municipal rates' }).click()
  await hd.getByLabel('Amount (R)').fill('2650')
  await hd.getByLabel('The new amount applies from').waitFor()
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/R\s2\s650\.00/).first().waitFor()
  await tab('Subscriptions')
  await page.getByRole('button', { name: 'Add a subscription' }).click()
  await hd.getByLabel('Service').fill('Showmax')
  await hd.getByLabel('Amount (R)').fill('99')
  await hd.getByLabel('Free trial ends').fill(isoIn(5))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/Free trial to/).waitFor()
  await tab('Invoices')
  await page.getByRole('button', { name: 'Add an invoice' }).click()
  await hd.getByLabel('From', { exact: true }).fill('Joe’s Plumbing')
  await hd.getByLabel('Amount (R)').fill('850')
  await hd.getByLabel('Invoice date').fill(isoIn(-10))
  await hd.getByLabel('Due', { exact: true }).fill(isoIn(-1))
  await hd.getByLabel('Upload to the Household folder').setInputFiles({ name: 'plumber-invoice.txt', mimeType: 'text/plain', buffer: Buffer.from('Invoice 17') })
  await hd.getByText('plumber-invoice.txt').waitFor()
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'plumber-invoice.txt' }).waitFor()
  await tab('Overview')
  await page.getByRole('heading', { name: 'Overdue' }).waitFor()
  await page.getByText('Invoice: Joe’s Plumbing').waitFor()
  await page.getByText('Showmax: free trial ends', { exact: false }).waitFor()
  await shot(page, '07m-money')
  await fits(page, '07m-money')
  // The budget: a planned expense saved for over two months, a debt, then this month's plan with income and spending.
  const monthIn = (n) => {
    const d = new Date()
    d.setDate(1)
    d.setMonth(d.getMonth() + n)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }
  await tab('Planned')
  await page.getByRole('button', { name: 'Plan an expense' }).click()
  await hd.getByLabel('What', { exact: true }).fill('School camp')
  await hd.getByLabel('Amount (R)').fill('1200')
  await hd.getByLabel('Month it is spent').fill(monthIn(2))
  await hd.getByLabel('Category').selectOption('school')
  await hd.getByLabel('Save towards it from').fill(monthIn(0))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/saving R\s400\.00 a month/).waitFor()
  await tab('Debt')
  await page.getByRole('button', { name: 'Add a debt' }).click()
  await hd.getByLabel('Name', { exact: true }).fill('Store card')
  await hd.getByLabel('Balance (R)').fill('3000')
  await hd.getByLabel('Minimum payment (R)').fill('500')
  await hd.getByLabel('Interest (% a year)').fill('0')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Paying off now').waitFor()
  await page.getByRole('heading', { name: 'Milestones' }).waitFor()
  await tab('Budget')
  await page.getByRole('button', { name: /^Plan [A-Z][a-z]+ \d{4}$/ }).click()
  await page.getByRole('heading', { name: 'Income' }).waitFor()
  await page.getByLabel('Amount for Saving for School camp').waitFor()
  await page.getByLabel('Amount for Store card').waitFor()
  await page.getByRole('button', { name: 'Add income' }).click()
  const salary = page.getByLabel('Amount of Salary')
  await salary.fill('30000')
  await salary.blur()
  await page.getByText('Give it a job: saving, debt or a goal.').waitFor()
  await page.getByRole('heading', { name: 'Spending' }).locator('..').locator('..').getByRole('button', { name: 'Add' }).click()
  await hd.getByLabel('What', { exact: true }).fill('Woolworths')
  await hd.getByLabel('Amount (R)').fill('850')
  await hd.getByLabel('Category').selectOption('groceries')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.locator('.budget-cat', { hasText: 'Groceries' }).getByText(/Spent R\s850\.00/).waitFor()
  // The bank's CSV export: a new layout (columns guessed, then remembered), duplicates skipped on the second import, and a rule offered.
  const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
  const today = isoIn(0)
  const csv = `Statement for Joint\n\nDate,Description,Reference,Money In,Money Out,Balance\n${dmy(today)},SPAR KLOOF ST,Card 1234,,312.40,1000.00\n${dmy(today)},Salary ACME,,25000.00,,26000.00\n,Closing balance,,,,26000.00\n`
  const importCsv = async () => {
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await hd.getByLabel('Bank export (CSV)').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await hd.getByText('2 transactions read').waitFor()
    await hd.getByRole('button', { name: 'Import 2 transactions' }).click()
  }
  await importCsv()
  await hd.getByText('2 new transactions added').waitFor()
  await hd.getByRole('button', { name: 'Done' }).click()
  await hd.waitFor({ state: 'detached' })
  await importCsv()
  await hd.getByText('2 already in the hub skipped').waitFor()
  await hd.getByRole('button', { name: 'Done' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByLabel('Category for SPAR KLOOF ST').selectOption('groceries')
  await page.getByText('Always put anything with').waitFor()
  await page.getByRole('button', { name: 'Yes', exact: true }).click()
  await page.getByText('Rules (1)').waitFor()
  await shot(page, '07o-budget')
  await fits(page, '07o-budget')
  await page.getByRole('button', { name: '12 months', exact: true }).click()
  await page.getByRole('heading', { name: 'The last 12 months' }).waitFor()
  await page.getByRole('button', { name: 'The month', exact: true }).click()
  // On the home page, under "Coming up".
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Home', exact: true }).click()
  await page.locator('.coming-up').getByText(/Joe’s Plumbing/).waitFor()
  await page.locator('.coming-up').getByText('Overdue').first().waitFor()
  // Home and car: a vehicle with its last service, maintenance that comes back, a warranty, and the tradesperson.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Home & car' }).click()
  await page.getByRole('heading', { name: 'Getting started' }).waitFor()
  await page.getByRole('button', { name: 'Add a vehicle' }).click()
  await hd.getByLabel('Name', { exact: true }).fill('The Polo')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await tab('Vehicles')
  await page.getByRole('button', { name: 'Log a service or repair' }).click()
  await hd.getByLabel('Date', { exact: true }).fill(isoIn(-340))
  await hd.getByLabel('Odometer (km)').fill('80000')
  await hd.getByLabel('Or their name').fill('Corner Garage')
  await hd.getByLabel('Cost (R)').fill('4500')
  await hd.getByLabel('Yes', { exact: true }).check()
  await hd.getByRole('button', { name: 'Log it' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Due in 25 days').waitFor()
  await tab('Maintenance')
  await page.getByRole('button', { name: '+ Geyser service' }).click()
  await hd.getByLabel('Last done').fill(isoIn(-800))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Overdue', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Mark Geyser service done' }).click()
  await hd.getByRole('button', { name: 'Log it' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText(/next \d+ \w+ \d{4}/).waitFor()
  if (await page.getByText('Overdue', { exact: true }).count()) throw new Error('the geyser service is still overdue after it was done')
  await tab('Warranties')
  await page.getByRole('button', { name: 'Add something' }).click()
  await hd.getByLabel('What it is').fill('Fridge')
  await hd.getByLabel('Warranty ends').fill(isoIn(20))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Due in 20 days').waitFor()
  await tab('Jobs and tradespeople')
  await page.getByRole('heading', { name: 'Tradespeople' }).waitFor()
  await page.getByLabel('Would use again').first().waitFor()
  await tab('Overview')
  await page.getByText('The Polo: service').waitFor()
  await shot(page, '07n-home-care')
  await fits(page, '07n-home-care')
  // School: a child's year with a term, dates from school onto the calendar, a reminder, an extra-mural (weekly on the calendar), a school contact, a school cost, the child's folder.
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'School' }).click()
  await page.getByRole('heading', { name: 'Getting started' }).waitFor()
  await page.getByRole('button', { name: 'Add a child' }).first().click()
  await hd.getByRole('button', { name: 'Alex Tester' }).click()
  await hd.getByLabel('School', { exact: true }).fill('Little Acorns')
  await hd.getByLabel('Grade or class').fill('Butterflies')
  await hd.getByRole('button', { name: '+ Add a term' }).click()
  await hd.getByLabel('Term 1 starts').fill(isoIn(-10))
  await hd.getByLabel('Term 1 ends').fill(isoIn(60))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Little Acorns').waitFor()
  await page.getByText('Term 1 now').waitFor()
  await section('Dates & activities')
  await page.getByRole('button', { name: 'Add dates from school' }).click()
  await hd.getByLabel('What (1)').fill('Sports day')
  await hd.getByLabel('Date (1)').fill(isoIn(14))
  await hd.getByRole('button', { name: 'Add to the calendar' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Sports day – Alex Tester').waitFor()
  await section('To do')
  await page.getByRole('button', { name: 'Add a reminder' }).click()
  await hd.getByLabel('What', { exact: true }).fill('Costume for the concert')
  await hd.getByLabel('When it is needed').fill(isoIn(3))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Costume for the concert').waitFor()
  await section('Dates & activities')
  await page.getByRole('button', { name: 'Add an extra-mural' }).click()
  await hd.getByLabel('Activity').fill('Swimming')
  await hd.getByLabel('Who runs it').fill('Aqua Kids')
  await hd.getByLabel('Where').fill('Sea Point pool')
  await hd.getByLabel('or this number').fill('082 555 0123')
  await hd.getByLabel('Cost (R)').fill('950')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Tuesdays 14:30–15:30').waitFor()
  await page.getByRole('link', { name: /Call to cancel or postpone Swimming/ }).waitFor()
  const swimEvents = await page.evaluate(async (range) => (await fetch(`/api/calendar/events?from=${range[0]}&to=${range[1]}`)).text(), [isoIn(0), isoIn(21)])
  if ((swimEvents.match(/Swimming – Alex Tester/g) ?? []).length < 2) throw new Error('the extra-mural is not weekly on the calendar')
  await fits(page, '07p-school-dates')
  await section('The school year')
  await page.getByRole('button', { name: 'Add a contact' }).click()
  await hd.getByLabel('Who (from Contacts)').selectOption({ label: 'Gran Tester' })
  await hd.getByLabel('Role').selectOption('teacher')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Gran Tester').first().waitFor()
  await page.getByRole('button', { name: 'Plan a school cost' }).click()
  await hd.getByLabel('What', { exact: true }).fill('Concert costume')
  await hd.getByLabel('Amount (R)').fill('250')
  await hd.getByLabel('Month it is spent').fill(monthIn(1))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Concert costume').waitFor()
  // 7b: plan the year, what to bring (tomorrow's first), a form ticked off, a stationery list ticked and copied.
  await section('To do')
  await page.getByText(/\d of 7 done/).waitFor()
  const nextSchoolDay = (() => {
    let n = (new Date().getDay() + 1) % 7
    if (n === 6 || n === 0) n = 1
    return ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][n]
  })()
  await page.getByRole('button', { name: 'Set it up' }).click()
  await hd.getByLabel('Day for item 1').selectOption(nextSchoolDay)
  await hd.getByLabel('Item 1', { exact: true }).fill('Swimming bag')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.locator('.school-tomorrow').getByText('Swimming bag').waitFor()
  await page.getByRole('button', { name: 'Add a form' }).click()
  await hd.getByLabel('What it is').fill('Zoo outing')
  await hd.getByLabel('It needs').selectOption('sign and pay')
  await hd.getByLabel('Amount (R)').fill('150')
  await hd.getByLabel('Back by').fill(isoIn(3))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Zoo outing').waitFor()
  await page.getByLabel('Done: Zoo outing').click()
  await page.getByText('Done (1)').waitFor()
  await section('The school year')
  await page.getByRole('button', { name: 'Add a list' }).click()
  await hd.getByLabel('Item 1', { exact: true }).fill('HB pencils')
  await hd.getByLabel('How many of item 1').fill('4')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('0 of 1 bought').waitFor()
  await page.getByLabel('HB pencils').click()
  await page.getByText('1 of 1 bought').waitFor()
  await page.getByRole('button', { name: 'Copy Stationery' }).click()
  await hd.getByRole('button', { name: 'Copy', exact: true }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('0 of 1 bought').waitFor()
  // 7c: a test (reminded a week and a day before) and the timetable.
  await fits(page, '07p-school-year')
  await section('To do')
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'Homework, projects and tests' }) }).getByRole('button', { name: 'Add' }).click()
  await hd.getByLabel('Kind').selectOption('test')
  await hd.getByLabel('Subject').fill('Maths')
  await hd.getByLabel('What', { exact: true }).fill('Times tables')
  await hd.getByLabel('On', { exact: true }).fill(isoIn(5))
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByText('Times tables').waitFor()
  await page.getByRole('button', { name: 'Add the timetable' }).click()
  await hd.getByLabel('Subject of lesson 1').fill('English')
  await hd.getByRole('button', { name: 'Save' }).click()
  await hd.waitFor({ state: 'detached' })
  await page.getByRole('heading', { name: /^Timetable \d{4}$/ }).waitFor()
  await shot(page, '07p-school')
  await fits(page, '07p-school')
  await section('The school year')
  await page.getByRole('button', { name: 'Open Alex Tester’s folder' }).click()
  await page.waitForURL(/\/files\/[A-Za-z0-9-]+$/)
  await page.getByRole('heading', { name: 'Files' }).waitFor()
  const healthStored = await page.evaluate(async () => (await fetch('/api/health/records')).text())
  if (['Penicillin', 'Ventolin', 'X-ray', 'Fever', 'Paracetamol', 'Bronchiolitis'].some((w) => healthStored.includes(w))) throw new Error('Health reached the server unencrypted')
  // Locking the vault hides it all (in-app navigation: a reload would already forget the key).
  const nav = page.getByRole('navigation', { name: 'Main' }).first()
  await nav.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Security' }).click()
  await page.locator('section', { has: page.getByRole('heading', { name: 'Family vault' }) }).getByRole('button', { name: 'Lock now' }).click()
  await nav.getByRole('link', { name: 'Quick Info' }).click()
  await page.getByRole('heading', { name: 'Family vault' }).waitFor()
  // And a reload forgets the key: the vault is locked again.
  await page.reload()
  await page.getByRole('heading', { name: 'Family vault' }).waitFor()
  if (await page.getByText('Alex Quinn Tester').count()) throw new Error('Quick Info is shown while the vault is locked')
  // Members neither see it in the menu nor can open it, nor see the Health folder in Files.
  const samFiles = await sam.evaluate(async () => (await fetch('/api/files')).text())
  if (samFiles.includes('Health') || samFiles.includes('xray')) throw new Error(`a member can see the Health folder: ${samFiles}`)
  if (samFiles.includes('Household') || samFiles.includes('plumber')) throw new Error(`a member can see the Household folder: ${samFiles}`)
  if ((await sam.evaluate(async () => (await fetch('/api/money')).status)) !== 403) throw new Error('a member can read Money')
  if ((await sam.evaluate(async () => (await fetch('/api/home-care')).status)) !== 403) throw new Error('a member can read Home & car')
  if ((await sam.evaluate(async () => (await fetch('/api/budget')).status)) !== 403) throw new Error('a member can read the budget')
  if ((await sam.evaluate(async () => (await fetch('/api/school')).status)) !== 403) throw new Error('a member can read School')
  await sam.goto(`${base}/`)
  if (await sam.getByRole('link', { name: 'Quick Info' }).count()) throw new Error('a member sees Quick Info in the menu')
  if (await sam.getByRole('link', { name: 'Bills & budget' }).count()) throw new Error('a member sees Money in the menu')
  await sam.goto(`${base}/info`)
  await sam.getByText('It is kept for parents only.').waitFor()
  // But everyone sees the family calendar: tomorrow's swimming is on the home page.
  await sam.goto(`${base}/`)
  await sam.locator('section.card', { has: sam.getByRole('heading', { name: 'Next three days' }) }).getByText('Swimming', { exact: true }).waitFor()

  // Wishlists: Alex adds a wish; Sam marks it as theirs to get; Alex never sees that.
  await page.goto(`${base}/wishlists`)
  await page.getByRole('button', { name: 'My list' }).waitFor()
  await page.getByRole('button', { name: 'Add a wish' }).click()
  await page.getByLabel('What', { exact: true }).fill('Trail running shoes')
  await page.getByLabel('Link to it (optional)').fill('https://shop.example.com/shoes')
  await page.getByLabel('About how much (optional)').fill('1 899')
  await page.getByLabel('How much', { exact: true }).selectOption('really')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByText('Trail running shoes').waitFor()
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'Sizes' }) }).getByRole('button', { name: 'Add sizes' }).click()
  await page.getByLabel('Shoes', { exact: true }).fill('UK 9')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByText('UK 9').waitFor()
  await shot(page, '06n-wishlist')
  await fits(page, '06n-wishlist')
  // Sam opens Alex's list and is getting the shoes.
  const alexList = await sam.evaluate(async () => {
    const w = await (await fetch('/api/wishlists')).json()
    const item = w.items.find((i) => i.what === 'Trail running shoes')
    return w.profiles.find((p) => p.id === item.profileId).displayName
  })
  await sam.goto(`${base}/wishlists`)
  await sam.getByRole('button', { name: alexList, exact: true }).click()
  const shoes = sam.locator('.item-list li', { hasText: 'Trail running shoes' })
  await shoes.getByRole('button', { name: 'I’m getting this' }).click()
  await sam.getByLabel('A note for the others (optional)').fill('Ordered')
  await sam.getByRole('dialog').getByRole('button', { name: 'I’m getting this' }).click()
  await sam.getByRole('dialog').waitFor({ state: 'hidden' })
  await shoes.getByText('You’re getting this.').waitFor()
  await shot(sam, '06o-wishlist-claimed')
  // Alex sees the wish, but nothing about who is getting it.
  await page.reload()
  await page.getByText('Trail running shoes').waitFor()
  if (await page.locator('.item-list', { hasText: 'Trail running shoes' }).getByText(/getting|Sam|Ordered/).count()) throw new Error('the owner of a wishlist can see who is getting what')
  const ownView = await page.evaluate(async () => (await fetch('/api/wishlists')).text())
  if (ownView.includes('Ordered') || ownView.includes('"claims"')) throw new Error('the server tells the owner about claims')

  // Share links: Sam adds a wish; Alex shares Sam's list; a visitor with no account marks it.
  await sam.evaluate(async () => {
    const w = await (await fetch('/api/wishlists')).json()
    const me = w.profiles.find((p) => p.mine)
    await fetch(`/api/wishlists/${me.id}/items`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'family-hub' }, body: JSON.stringify({ item: { what: 'Skateboard', price: 89900 } }) })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Sam Tester', exact: true }).click()
  await page.getByText('Skateboard').waitFor()
  await page.getByRole('button', { name: 'Make a link' }).click()
  const shareLink = await page.getByLabel('The link').inputValue()
  if (!/\/wishlist\/[\w-]{20,}$/.test(shareLink)) throw new Error(`odd share link: ${shareLink}`)
  await page.getByRole('button', { name: 'Done' }).click()
  await page.getByText(/A link is on/).waitFor()
  const visitor = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  visitor.on('pageerror', (e) => errors.push(e.message))
  await visitor.goto(shareLink)
  await visitor.getByRole('heading', { name: 'Sam Tester’s wishlist' }).waitFor()
  await visitor.getByRole('button', { name: 'I’m getting this' }).click()
  await visitor.getByLabel('Your name').fill('Granny Jo')
  await visitor.getByRole('form').getByRole('button', { name: 'I’m getting this' }).click()
  await visitor.getByText('You marked this.').waitFor()
  await shot(visitor, '06p-shared-wishlist')
  // The parents see who; Sam sees nothing.
  await page.reload()
  await page.getByRole('button', { name: 'Sam Tester', exact: true }).click()
  await page.getByText('Granny Jo (via the link) is getting this.').waitFor()
  await sam.goto(`${base}/wishlists`)
  await sam.getByText('Skateboard').waitFor()
  if ((await sam.evaluate(async () => (await fetch('/api/wishlists')).text())).includes('Granny')) throw new Error('the child can see who is getting their gift')
  // Turned off, the link stops working.
  // Asked first, in the hub's own dialog: cancelling changes nothing.
  await page.getByRole('button', { name: 'Turn off' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Turn off' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /^Turn (it )?off$/ }).click()
  await page.getByRole('button', { name: 'Make a link' }).waitFor()
  await visitor.reload()
  await visitor.getByText(/This wishlist link is not working/).waitFor()

  // The gift planner: an idea for Gran's birthday (in five days), bought, then into the budget.
  await page.goto(`${base}/wishlists`)
  await page.getByRole('button', { name: 'Gift planner' }).click()
  await page.getByRole('heading', { name: 'Gift planner' }).waitFor()
  await page.getByRole('button', { name: 'Add a gift idea' }).click()
  await page.getByLabel('For', { exact: true }).selectOption({ label: 'Gran Tester' })
  await page.getByLabel('The gift').fill('Cashmere scarf')
  const granDay = await page.getByLabel('For which day').locator('option', { hasText: 'Gran Tester’s birthday' }).getAttribute('value')
  await page.getByLabel('For which day').selectOption(granDay)
  await page.getByLabel('About how much').fill('450')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const granCard = page.locator('section.card', { has: page.getByRole('heading', { name: /Gran Tester’s birthday/ }) })
  await granCard.getByText('Cashmere scarf').waitFor()
  await granCard.getByRole('button', { name: 'Bought: Cashmere scarf' }).click()
  await granCard.getByRole('button', { name: 'Wrapped: Cashmere scarf' }).waitFor()
  await granCard.getByRole('button', { name: 'Plan in the budget' }).click()
  if ((await page.getByLabel('What', { exact: true }).inputValue()) !== 'Gifts: Gran Tester’s birthday') throw new Error('the planned expense is not named for the occasion')
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await granCard.getByText(/in the budget: Gifts: Gran Tester’s birthday, R\s450\.00/).waitFor()
  if (await granCard.getByRole('button', { name: 'Plan in the budget' }).count()) throw new Error('a gift in the budget is offered for the budget again')
  // Christmas is always there; Gran's Contacts page shows the gift as bought.
  await page.locator('section.card', { has: page.getByRole('heading', { name: /Christmas/ }) }).waitFor()
  await shot(page, '06q-gift-planner')
  await fits(page, '06q-gift-planner')

  // In case of emergency: the hub's email works; a guardian, and their letter with the pack's password.
  await page.goto(`${base}/settings/family`)
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'In case of emergency' }) }).getByRole('button', { name: 'Open' }).click()
  await page.getByRole('heading', { name: 'In case of emergency', level: 1 }).waitFor()
  await page.getByText('The hub sends from hub@example.com.').waitFor()
  await page.getByLabel('Send a test to').fill('alex@example.com')
  await page.getByRole('button', { name: 'Send a test' }).click()
  await page.getByText('Sent to alex@example.com.').waitFor()
  if (!mailbox.some((m) => m.includes('To: alex@example.com'))) throw new Error('the test email did not reach the mail server')
  await page.getByRole('button', { name: 'Add someone' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Aunt Mary')
  await page.getByLabel('Email', { exact: true }).fill('mary@example.org')
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByText('no letter yet').waitFor()
  // The pack: open the vault, choose its password (kept only encrypted with the family key), write instructions.
  const packCard = page.locator('section.card', { has: page.getByRole('heading', { name: 'The pack' }) })
  await packCard.getByText('Not made yet').waitFor()
  await packCard.getByRole('button', { name: 'Use the recovery key' }).click()
  await packCard.getByLabel('Recovery key', { exact: true }).fill(recoveryKey)
  await packCard.getByLabel('Code from your authenticator app').fill(await nextCode(secret))
  await packCard.getByRole('button', { name: 'Open the vault' }).click()
  await packCard.getByRole('button', { name: 'Choose the password' }).click()
  const packPassword = await page.getByLabel('Password', { exact: true }).inputValue()
  if (!/^[a-z2-9]{4}(-[a-z2-9]{4}){4}$/.test(packPassword)) throw new Error(`odd suggested password: ${packPassword}`)
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Save it in your password manager first.').waitFor()
  await page.getByText('It is saved in our password manager').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  // Saving the password makes the pack at once.
  await packCard.getByText(/^Last made/).waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: 'Write them' }).click()
  await page.getByLabel('The children: routines and care').fill('Sam needs his blue blanket to sleep.')
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'Our instructions' }) }).getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText(/Last changed/).waitFor()
  // The letter carries the stored password, opened on this device.
  await page.getByRole('button', { name: 'Letter', exact: true }).click()
  const letterMade = page.waitForResponse((r) => r.url().endsWith('/letter') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Make the letter' }).click()
  const letterSecret = (await (await letterMade).json()).secret
  await page.getByText('The letter is ready.').waitFor()
  const letterDownload = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  const letterFile = readFileSync(await (await letterDownload).path())
  if (!letterFile.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('the letter is not a PDF')
  await shot(page, '06r-emergency-letter')
  await page.getByRole('button', { name: 'Done' }).click()
  await page.getByText(/letter made/).waitFor()
  // The pack, downloaded: locked, opens with the password, and holds the instructions and the family.
  await packCard.getByRole('button', { name: 'Refresh now' }).click()
  await packCard.getByRole('button', { name: 'Refresh now' }).waitFor()
  const packDownload = page.waitForEvent('download')
  await packCard.getByRole('button', { name: 'Download, to keep with the will' }).click()
  const packFile = new Uint8Array(readFileSync(await (await packDownload).path()))
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  await getDocument({ data: packFile.slice() }).promise.then(
    () => {
      throw new Error('the pack opens without a password')
    },
    (e) => {
      if (e.name !== 'PasswordException') throw e
    },
  )
  const pack = await getDocument({ data: packFile.slice(), password: packPassword }).promise
  let packText = ''
  for (let i = 1; i <= pack.numPages; i++) packText += (await (await pack.getPage(i)).getTextContent()).items.map((it) => it.str ?? '').join(' ') + ' '
  for (const w of ['Sam needs his blue blanket to sleep.', 'Aunt Mary', 'Alex Quinn Tester', 'Gran Tester']) if (!packText.includes(w)) throw new Error(`the pack is missing "${w}"`)
  await shot(page, '06s-emergency-pack')
  await fits(page, '06s-emergency-pack')
  // Neither the password nor the instructions reached the server readable.
  const served = await page.evaluate(async () => (await fetch('/api/emergency')).text())
  if (served.includes(packPassword) || served.includes('blue blanket')) throw new Error('the server can read the password or the instructions')

  // Releasing the pack: Alex's email for warnings; Aunt Mary asks with her letter's link; Alex sees it everywhere and cancels.
  await page.getByLabel('Your email, for these warnings').fill('alex@example.com')
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'When the pack is sent' }) }).getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Saved.').waitFor()
  const mary = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  mary.on('pageerror', (e) => errors.push(e.message))
  await mary.goto(`${base}/emergency/${letterSecret}`)
  await mary.getByRole('heading', { name: 'The Testers: in case of emergency' }).waitFor()
  await mary.getByLabel('What has happened (optional)').fill('There was a car accident.')
  await mary.getByRole('button', { name: 'Ask for the emergency pack' }).click()
  await mary.getByText('Tick the box to confirm.').waitFor()
  await mary.getByText('I believe something has happened to both of them').click()
  await mary.getByRole('button', { name: 'Ask for the emergency pack' }).click()
  await mary.getByText('The parents have been told.').waitFor()
  await shot(mary, '06t-emergency-request')
  if (!mailbox.some((m) => m.includes('To: alex@example.com') && m.includes('Subject: Family Hub: Aunt Mary asked for the emergency pack'))) throw new Error('the parent was not emailed about the request')
  await page.goto(`${base}/`)
  await page.getByText('Someone has asked for the emergency pack.').waitFor()
  await page.getByRole('link', { name: 'Open In case of emergency' }).click()
  await page.getByText('There was a car accident.', { exact: false }).waitFor()
  await shot(page, '06u-emergency-release')
  await page.getByRole('button', { name: 'All is well: cancel it' }).click()
  await page.getByText(/Stopped .*a parent said all is well/).waitFor()
  if (!mailbox.some((m) => m.includes('To: mary@example.org') && m.includes('all is well'))) throw new Error('Aunt Mary was not told all is well')
  await mary.reload()
  await mary.getByRole('button', { name: 'Ask for the emergency pack' }).waitFor()

  // Safety: Alex arrived (with the location); Sam sees it; Sam is home safe and Alex sees that.
  await page.goto(`${base}/`)
  const safety = page.locator('section.card', { has: page.getByRole('heading', { name: 'Safety' }) })
  await safety.getByRole('button', { name: 'Arrived' }).click()
  await safety.getByLabel('Where (optional)').fill('gymnastics')
  await safety.getByRole('button', { name: 'Send with my location' }).click()
  await safety.getByText('You arrived (gymnastics)').waitFor()
  await safety.getByText('-33.92490, 18.42410 (within 15 m)').waitFor()
  const maps = await safety.getByRole('link', { name: 'Open in Google Maps' }).getAttribute('href')
  if (maps !== 'https://www.google.com/maps/search/?api=1&query=-33.9249,18.4241') throw new Error(`odd maps link: ${maps}`)
  await shot(page, '06v-safety')
  await sam.goto(`${base}/`)
  const samSafety = sam.locator('section.card', { has: sam.getByRole('heading', { name: 'Safety' }) })
  await samSafety.getByText('Alex Tester arrived (gymnastics)').waitFor()
  await samSafety.getByRole('button', { name: 'Home safe' }).click()
  await samSafety.getByText('You are home safe').waitFor()
  await page.reload()
  await safety.getByText('Sam Tester is home safe').waitFor()

  // Settings, then sign out and back in with password and a fresh code.
  await page.goto(`${base}/settings/security`)
  await page.getByRole('heading', { name: 'Where you’re signed in' }).waitFor()
  await page.getByText('This one', { exact: true }).waitFor()
  await shot(page, '07-settings')
  // /settings on its own opens on You, with the list of sections beside it.
  await page.goto(`${base}/settings`)
  await page.locator('section.card', { has: page.getByRole('heading', { name: 'This browser' }) }).getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'Sign in' }).waitFor()
  await page.getByLabel('Username').fill('alex')
  await page.getByLabel('Password').fill('wrong password here')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByText('Wrong username or password.').waitFor()
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('heading', { name: 'Two-factor sign-in' }).waitFor()
  await shot(page, '08-code')
  await page.getByLabel('Code').fill(await nextCode(secret))
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: /Good (morning|afternoon|evening), Alex/ }).waitFor()

  // Phone-sized layout: bottom navigation instead of the sidebar.
  const phone = page
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.goto(base)
  await phone.getByRole('heading', { name: /Good (morning|afternoon|evening), Alex/ }).waitFor()
  if (!(await phone.locator('.bottom-nav').isVisible())) throw new Error('no bottom navigation on a phone-sized screen')
  await shot(phone, '09-phone-home')
  // The bottom bar: four places, and "More" for everything else.
  const bar = phone.locator('.bottom-nav')
  const inBar = (await bar.locator('.nav-link').allTextContents()).map((t) => t.trim())
  if (inBar.join() !== 'Home,Calendar,Files,Quick Info,More') throw new Error(`unexpected bottom bar: ${inBar}`)
  await bar.getByRole('button', { name: 'More' }).click()
  const more = phone.getByRole('dialog', { name: 'More' })
  for (const name of ['Contacts', 'Health', 'School', 'Bills & budget', 'Home & car', 'Wishlists', 'Family', 'In case of emergency', 'Settings']) await more.getByRole('link', { name, exact: true }).waitFor()
  await shot(phone, '09-phone-more')
  await more.getByRole('link', { name: 'Contacts', exact: true }).click()
  await phone.getByRole('heading', { name: 'Contacts', level: 1 }).waitFor()
  await more.waitFor({ state: 'detached' })
  // On a phone, a page's other actions are behind "⋯".
  await phone.getByRole('button', { name: 'More actions' }).click()
  await phone.getByRole('menuitem', { name: 'Groups' }).waitFor()
  await shot(phone, '09-phone-menu')
  await phone.keyboard.press('Escape')
  await phone.getByRole('menuitem', { name: 'Groups' }).waitFor({ state: 'detached' })
  // A long form keeps Save in view, and deleting asks in the hub's own dialog, which Cancel leaves untouched.
  const inView = async (l) => {
    const box = await l.boundingBox()
    return !!box && box.y >= 0 && box.y + box.height <= 844
  }
  await phone.getByRole('button', { name: 'Edit Gran Tester' }).click()
  const editor = phone.getByRole('dialog', { name: /Gran Tester|contact/i })
  if (!(await inView(editor.getByRole('button', { name: 'Save', exact: true })))) throw new Error('Save is out of view in a long form')
  await shot(phone, '09-phone-dialog')
  await editor.getByRole('button', { name: 'Delete', exact: true }).click()
  await phone.locator('.dialog-confirm').getByRole('button', { name: 'Delete' }).waitFor()
  await shot(phone, '09-phone-confirm')
  await phone.locator('.dialog-confirm').getByRole('button', { name: 'Cancel' }).click()
  await phone.locator('.dialog-confirm').waitFor({ state: 'detached' })
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await phone.getByRole('button', { name: 'Edit Gran Tester' }).waitFor()
  // A month on a phone: tapping a day lists its events below.
  await phone.goto(`${base}/calendar`)
  await phone.getByRole('button', { name: 'Everyone' }).click()
  await phone.getByRole('button', { name: 'Month', exact: true }).click()
  await phone.locator('.cal-day', { has: phone.locator('.cal-mark') }).first().click()
  await phone.locator('.cal-daylist .cal-item').first().waitFor()
  await fits(phone, '09-phone-month')
  if (shots) {
    await phone.setViewportSize({ width: 1280, height: 860 })
    await shot(phone, '09-desktop-month')
    await phone.setViewportSize({ width: 390, height: 844 })
  }
  // Members have Wishlists in the bar instead of Quick Info, and nothing of the parents' in "More".
  await sam.setViewportSize({ width: 390, height: 844 })
  await sam.goto(base)
  await sam.locator('.bottom-nav').getByRole('button', { name: 'More' }).click()
  const samBar = (await sam.locator('.bottom-nav .nav-link').allTextContents()).map((t) => t.trim())
  if (samBar.join() !== 'Home,Calendar,Files,Wishlists,More') throw new Error(`unexpected bottom bar for a member: ${samBar}`)
  if (await sam.getByRole('dialog', { name: 'More' }).getByRole('link', { name: /Health|Quick Info|budget|emergency/ }).count()) throw new Error('a member sees the parents’ modules in "More"')
  await shot(sam, '09-phone-more-member')
  // Every main page fits a phone, narrow ones too.
  for (const path of ['/', '/files', '/info', '/contacts', '/calendar', '/wishlists', '/gifts', '/emergency', '/family', '/settings', '/settings/you', '/settings/security', '/settings/notifications', '/settings/family', '/settings/app']) {
    await phone.goto(`${base}${path}`)
    await phone.locator('.content h1').first().waitFor()
    await phone.waitForLoadState('networkidle')
    await fits(phone, `10${path.replaceAll('/', '-')}`)
  }

  // ---- reports to the owner (issue #96) ----
  // A member reports from inside a dialog, with a bad connection first: the dialog and the text both stay.
  await sam.setViewportSize({ width: 390, height: 844 })
  await sam.goto(`${base}/wishlists`)
  await sam.getByRole('button', { name: 'Add a wish' }).first().click()
  const wish = sam.getByRole('dialog').first()
  await wish.getByLabel('What').first().fill('Half-typed wish')
  await wish.getByRole('button', { name: 'Report a problem' }).click()
  const form = sam.getByRole('dialog', { name: 'Report a problem' })
  await form.getByLabel('What happened?').fill('The wish list jumps when Alex opens it. Ask @octocat.')
  await form.getByLabel('What did you expect? (optional)').fill('It stays still')
  await form.getByText('What is sent with this').click()
  await form.getByText('/wishlists', { exact: true }).waitFor()
  await shot(sam, '11-report-form')
  await sam.route('**/api/reports', (r) => r.abort())
  await form.getByRole('button', { name: 'Send' }).click()
  await form.getByText('Your text is still here.').waitFor()
  await sam.unroute('**/api/reports')
  await form.getByRole('button', { name: 'Close', exact: true }).last().click()
  if ((await wish.getByLabel('What').first().inputValue()) !== 'Half-typed wish') throw new Error('reporting lost what was typed in the dialog')
  await wish.getByRole('button', { name: 'Report a problem' }).click()
  await form.getByRole('button', { name: 'Send' }).click()
  await sam.getByText('Your report has been sent.').waitFor()
  await sam.getByRole('button', { name: 'Done' }).click()
  // Only the owner has the reports page.
  await sam.goto(`${base}/settings/app`)
  await sam.getByText('Your report goes to the person who looks after the hub.').waitFor()
  if (await sam.getByRole('button', { name: 'See reports' }).count()) throw new Error('a member is offered the reports')
  await sam.goto(`${base}/reports`)
  await sam.getByRole('heading', { name: 'Page not found' }).waitFor()

  // A page that crashes keeps the menu, says so, and can be reported.
  const before = errors.length
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.route('**/api/wishlists', (r) => r.fulfill({ json: { profiles: 5, people: 5, items: 5 } }))
  await page.goto(`${base}/wishlists`)
  await page.getByRole('heading', { name: 'This page hit a problem' }).waitFor()
  await shot(page, '11-crash')
  await page.getByRole('button', { name: 'Report it' }).click()
  const mine = page.getByRole('dialog', { name: 'Report a problem' })
  await mine.getByText('What is sent with this').click()
  await mine.getByText(/TypeError/).waitFor()
  await mine.getByLabel('What happened?').fill('Wishlists crashed')
  await mine.getByRole('button', { name: 'Send' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await page.unroute('**/api/wishlists')
  await page.locator('.sidebar').getByRole('link', { name: 'Files' }).click()
  await page.getByRole('heading', { name: 'This page hit a problem' }).waitFor({ state: 'detached' })
  errors.length = before

  // The owner reads the member's report, and turns it into an issue.
  await page.goto(`${base}/settings/app`)
  await page.getByRole('button', { name: 'See reports' }).click()
  await page.getByRole('tab', { name: 'New (2)' }).waitFor()
  await fits(page, '11-reports')
  await page.getByRole('button', { name: /The wish list jumps/ }).click()
  await page.getByText('It stays still').waitFor()
  await page.getByText('Technical details').click()
  await page.getByText('POST /api/reports: no answer (offline)').waitFor({ state: 'detached' })
  await fits(page, '11-report')
  await page.getByRole('button', { name: 'Prepare issue' }).click()
  const body = page.getByLabel('Text', { exact: true })
  if (!(await body.inputValue()).includes('`@octocat`')) throw new Error('the draft would notify someone on GitHub')
  await shot(page, '11-report-draft')
  await page.getByRole('button', { name: 'Save and check' }).click()
  await page.getByText('This will be public').waitFor()
  const create = page.getByRole('button', { name: 'Create issue' })
  if (!(await create.isDisabled())) throw new Error('an issue with a family name can be sent without confirming it')
  await fits(page, '11-report-public')
  await page.getByRole('button', { name: 'Back to editing' }).click()
  await body.fill((await body.inputValue()).replace('Alex', 'someone'))
  await page.getByLabel('Title').fill('The wish list jumps when someone opens it')
  await page.getByRole('button', { name: 'Save and check' }).click()
  await create.click()
  await page.getByText('GitHub could not be reached. The draft is kept.').waitFor()
  await page.getByRole('link', { name: 'Open GitHub’s page' }).waitFor()
  await create.click()
  await page.getByText('An earlier try had already created this issue').waitFor()
  await page.getByRole('link', { name: 'Issue 1 on GitHub' }).waitFor()
  if (issues.length !== 1) throw new Error(`${issues.length} issues were created for one report`)
  if (/Alex|Sam/.test(JSON.stringify(issues))) throw new Error('a name reached GitHub')
  await shot(page, '11-report-sent')
  errors.splice(before) // the 502 for the lost answer is logged by the browser

  if (errors.length) throw new Error(`errors in the page:\n${errors.join('\n')}`)
  console.log('web e2e: passed')
} catch (e) {
  failed = true
  console.error(e)
  for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) {
    await p.screenshot({ path: join(out, `failure-${i}.png`), fullPage: true }).catch(() => {})
  }
} finally {
  await browser.close()
  smtp.close()
  github.close()
  await new Promise((resolve) => { server.once('exit', resolve); server.kill() })
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  rmSync(data + '-key', { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
