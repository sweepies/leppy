// Database setup for the demo. Run through mise: `mise run db:setup`,
// `mise run db:reset-leppy`, `mise run db:reset-legacy`.
//
// One Neon project holds two databases:
//   the default one   Leppy's own state
//   freshymart        the customer's "legacy" system, which Leppy reads
//                     through the read-only role leppy_ro
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import pg from 'pg'

const LEGACY_DB = 'freshymart'
const RO_ROLE = 'leppy_ro'
const adminUrl = process.env.DATABASE_URL_UNPOOLED
const pooledUrl = process.env.DATABASE_URL
if (!adminUrl || !pooledUrl) throw new Error('DATABASE_URL and DATABASE_URL_UNPOOLED must be set (run through mise)')

const sql = (name) => readFileSync(new URL(`../db/${name}.sql`, import.meta.url), 'utf8')
const withDb = (url, db) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString() }

async function run(url, fn) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try { return await fn(client) } finally { await client.end() }
}

async function resetLeppy() {
  await run(adminUrl, async (c) => {
    await c.query('drop schema public cascade; create schema public;')
    await c.query(sql('leppy_schema'))
    await c.query(sql('leppy_seed'))
    const { rows } = await c.query('select (select count(*) from slots) slots, (select count(*) from users) users, (select count(*) from claims) claims, (select count(*) from claim_lines) claim_lines')
    console.log('leppy database reset:', rows[0])
  })
}

async function resetLegacy() {
  await run(withDb(adminUrl, LEGACY_DB), async (c) => {
    await c.query('drop schema if exists legacy cascade;')
    await c.query(sql('legacy_schema'))
    await c.query(sql('legacy_seed'))
    const { rows } = await c.query('select (select count(*) from legacy.str_mstr) stores, (select count(*) from legacy.sls_dly_dtl) sales_rows, (select count(*) from legacy.po_hdr) pos')
    console.log('legacy database reset:', rows[0])
  })
}

// Creates the legacy database and the read-only role, gives the role a new
// password, and stores its connection string in fnox as LEGACY_DATABASE_URL.
async function setup() {
  const password = randomBytes(24).toString('hex')
  const leppyDb = new URL(adminUrl).pathname.slice(1)
  await run(adminUrl, async (c) => {
    const db = await c.query('select 1 from pg_database where datname = $1', [LEGACY_DB])
    if (db.rowCount === 0) await c.query(`create database ${LEGACY_DB}`)
    const role = await c.query('select 1 from pg_roles where rolname = $1', [RO_ROLE])
    await c.query(`${role.rowCount === 0 ? 'create' : 'alter'} role ${RO_ROLE} login password '${password}'`)
    // The read-only role may connect to the legacy database only.
    await c.query(`revoke connect on database "${leppyDb}" from public`)
    await c.query(`grant connect on database ${LEGACY_DB} to ${RO_ROLE}`)
    // No query from Leppy may run on the customer's database for more than five seconds.
    await c.query(`alter role ${RO_ROLE} set statement_timeout = '5s'`)
  })
  await resetLegacy()
  await resetLeppy()

  const ro = new URL(withDb(pooledUrl, LEGACY_DB))
  ro.username = RO_ROLE
  ro.password = password
  // Encrypted into fnox.toml; the value goes over stdin and is never printed.
  const set = spawnSync('fnox', ['set', '--provider', 'age', 'LEGACY_DATABASE_URL'], { input: ro.toString(), stdio: ['pipe', 'ignore', 'inherit'] })
  if (set.status !== 0) throw new Error('fnox set LEGACY_DATABASE_URL failed')
  console.log('LEGACY_DATABASE_URL stored in fnox.toml. Update it on Vercel too if the password changed.')

  // Prove the role can read legacy and cannot reach Leppy's database.
  await run(ro.toString(), async (c) => {
    const { rows } = await c.query('select count(*) from legacy.str_mstr')
    console.log('read-only role sees', rows[0].count, 'stores')
    try { await c.query("insert into legacy.dept_mstr values ('XXX', 'X')"); console.log('PROBLEM: read-only role could write') }
    catch (e) { console.log('read-only role write refused:', e.message) }
  })
  try { await run(withDb(ro.toString(), leppyDb), (c) => c.query('select 1')); console.log('PROBLEM: read-only role reached Leppy database') }
  catch (e) { console.log('read-only role refused on Leppy database:', e.message) }
}

// Removes test people (phones starting +1999555) and what they created.
async function testCleanup() {
  await run(adminUrl, async (c) => {
    const t = "(select id from users where phone like '+1999555%')"
    await c.query(`delete from notifications where user_id in ${t}`)
    await c.query(`delete from directive_acks where user_id in ${t}`)
    await c.query(`delete from directive_acks where directive_id in (select id from directives where created_by in ${t})`)
    await c.query(`delete from directives where created_by in ${t}`)
    await c.query(`delete from claims where submitted_by in ${t}`)
    await c.query(`update claims set decided_by = null, decided_at = null, status = 'pending_rm', sent_to_ap_at = null where decided_by in ${t}`)
    await c.query(`delete from production_logs where submitted_by in ${t}`)
    await c.query(`delete from par_sheets where submitted_by in ${t}`)
    await c.query(`delete from invoices where submitted_by in ${t}`)
    await c.query(`delete from reminders where user_id in ${t}`)
    await c.query(`delete from saved_queries where created_by in ${t}`)
    const r = await c.query(`delete from users where phone like '+1999555%'`)
    console.log('removed', r.rowCount, 'test people and their records')
  })
}

const commands = { setup, 'reset-leppy': resetLeppy, 'reset-legacy': resetLegacy, 'test-cleanup': testCleanup }
const command = commands[process.argv[2]]
if (!command) throw new Error(`usage: db.mjs ${Object.keys(commands).join(' | ')}`)
await command()
