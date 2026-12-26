// Tries to get around the permissions of synced and shared calendars, on a local Supabase.
//   npx supabase start && npm run test:server
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createClient } from '@supabase/supabase-js'

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
const { SUPABASE_KEY: key, SUPABASE_SECRET: secret } = process.env
if (!key || !secret) {
  throw new Error('Set SUPABASE_KEY and SUPABASE_SECRET to the local keys shown by: npx supabase status')
}
const options = { auth: { persistSession: false } }
const admin = createClient(url, secret, options)
const sql = (text) =>
  execFileSync('docker', ['exec', '-i', 'supabase_db_calendar', 'psql', '-U', 'postgres', '-qtA', '-v', 'ON_ERROR_STOP=1'], {
    input: text,
  }).toString()

const newToken = () => randomBytes(32).toString('base64url')
const hash = (token) => createHash('sha256').update(token).digest('hex')
const palette = { palette: 'Lavender', customColors: [] }
const add = (id, more = {}) =>
  ({ op: 'add', id, title: id, start: '2027-01-05', end: '2027-01-06', color: '0', sort: 1, ...more })

function wrap(client) {
  const call = async (name, args) => {
    const { data, error } = await client.rpc(name, args)
    if (error) throw Object.assign(new Error(error.message), { code: error.code })
    return data
  }
  const batch = (since, ops, op) => ({ p_since: since, ...(ops && { p_op: op, p_ops: ops }) })
  return {
    client,
    call,
    join: (token) => call('join_link', { p_token: token }),
    sync: (calendar, ops, since = 0, op = randomUUID()) =>
      call('sync_calendar', { p_calendar: calendar, ...batch(since, ops, op) }),
    syncLink: (link, ops, since = 0, op = randomUUID()) =>
      call('sync_link', { p_link: link, ...batch(since, ops, op) }),
    create: async (name, { id = randomUUID(), key = name, ops = [], known } = {}) => {
      const { calendars = [] } = await call('list_calendars')
      const rev = await call('create_calendar', {
        p_id: id, p_known: known ?? calendars.length, p_key: key, p_name: name, p_color: '#DCD2F0', p_palette: palette, p_ops: ops,
      })
      return rev && id
    },
  }
}

/** Someone with a password account; Google is only what the database says it is. */
async function account({ google = true, allowed = true, verified = true, email = `${randomUUID()}@example.com` } = {}) {
  const password = randomUUID()
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  assert.ifError(error)
  const identity = JSON.stringify({ sub: email, email, email_verified: verified })
  sql(`${allowed ? `insert into private.cloud_users (email) values ('${email}') on conflict do nothing;` : ''}
    ${google ? `insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at) values ('${data.user.id}', '${data.user.id}', '${identity}', 'google', now(), now());` : ''}`)
  const client = createClient(url, key, options)
  assert.ifError((await client.auth.signInWithPassword({ email, password })).error)
  return { ...wrap(client), email }
}

const signUp = (data) => createClient(url, key, options).auth.signInAnonymously({ options: { data } })

/** Somebody without an account who opens a link. */
async function guest(token) {
  const client = createClient(url, key, options)
  const { error } = await client.auth.signInAnonymously({ options: { data: { invite: hash(token) } } })
  assert.ifError(error)
  return wrap(client)
}

async function share(owner, calendar, { role = 'viewer', from = null, to = null, notes = true } = {}) {
  const token = newToken()
  const link = await owner.call('create_link', {
    p_calendar: calendar, p_role: role, p_from: from, p_to: to, p_notes: notes, p_token: token,
  })
  return { link, token }
}

/** An owner with two calendars, one of them shared with an editor and a viewer. */
async function scene() {
  const owner = await account()
  const [calendar, secretOne] = [await owner.create('Shared'), await owner.create('Private diary')]
  const [edit, view] = [await share(owner, calendar, { role: 'editor' }), await share(owner, calendar)]
  const [editor, viewer] = await Promise.all([guest(edit.token), guest(view.token)])
  await editor.join(edit.token)
  await viewer.join(view.token)
  await owner.sync(calendar, [add('one', { note: 'secret' })])
  await owner.sync(secretOne, [add('hidden', { note: 'very secret' })])
  return { owner, editor, viewer, edit, view, calendar, secretOne }
}

const forbidden = (promise) => assert.rejects(promise, { code: '42501' })
const live = (state) => state.events.filter((e) => !e.deleted)
const titles = (state) => live(state).map((e) => e.title).sort()
const none = { access: false }

// ---- Who can use the server at all ----

test('without a working link or an allowed account, nobody can even sign up', async () => {
  const { owner, view, calendar } = await scene()
  for (const data of [undefined, {}, { invite: hash(newToken()) }, { invite: view.token }, { invite: "' or true --" }]) {
    assert.equal((await signUp(data)).error?.status, 403)
  }
  const client = createClient(url, key, options)
  const { error } = await client.auth.signUp({ email: `${randomUUID()}@example.com`, password: randomUUID() })
  assert.equal(error?.status, 403)
  assert.ifError((await signUp({ invite: hash(view.token) })).error)
  await owner.call('delete_link', { p_link: view.link })
  assert.equal((await signUp({ invite: hash(view.token) })).error?.status, 403)
  const other = await share(owner, calendar)
  await owner.call('delete_calendar', { p_calendar: calendar, p_deleted: true })
  assert.equal((await signUp({ invite: hash(other.token) })).error?.status, 403)
})

test('only allowed Google accounts can store calendars', async () => {
  const { editor } = await scene()
  const allowed = await account()
  const strangers = {
    'a guest': editor,
    'another Google account': await account({ allowed: false }),
    'the right address without Google': await account({ google: false }),
    'an address Google has not verified': await account({ verified: false }),
  }
  for (const [name, who] of Object.entries(strangers)) {
    await forbidden(who.create('Mine'), name)
    assert.deepEqual(await who.call('list_calendars'), { allowed: false }, name)
  }
  assert.deepEqual((await allowed.call('list_calendars')).calendars, [])
  sql(`delete from private.cloud_users where email = '${allowed.email}'`)
  await forbidden(allowed.create('Mine'))
})

test('allowed accounts do not see each other', async () => {
  const { owner, calendar, view } = await scene()
  const other = await account()
  assert.deepEqual(await other.sync(calendar), none)
  assert.deepEqual(await other.sync(calendar, [add('evil')]), none)
  assert.deepEqual((await other.call('list_calendars')).calendars, [])
  for (const [name, args] of [
    ['list_links', { p_calendar: calendar }],
    ['delete_calendar', { p_calendar: calendar, p_deleted: true }],
    ['delete_link', { p_link: view.link }],
    ['reset_link', { p_link: view.link, p_token: newToken() }],
    ['update_link', { p_link: view.link, p_role: 'editor', p_from: null, p_to: null, p_notes: true }],
  ]) await forbidden(other.call(name, args), name)
  // Knowing the id of a calendar does not help in taking it over either.
  await assert.rejects(other.create('Mine', { id: calendar }))
  assert.deepEqual(titles(await owner.sync(calendar)), ['one'])
})

test('without signing in, nothing can be called or read', async () => {
  const { calendar, view } = await scene()
  const nobody = wrap(createClient(url, key, options))
  await forbidden(nobody.sync(calendar))
  await forbidden(nobody.syncLink(view.link))
  await forbidden(nobody.join(view.token))
  await forbidden(nobody.call('list_calendars'))
  await forbidden(nobody.call('check_new_user', { event: {} }))
})

test('no table can be touched directly, by anyone', async () => {
  const { owner, editor, viewer } = await scene()
  for (const who of [owner, editor, viewer, wrap(createClient(url, key, options))]) {
    // Valid requests on purpose: only a missing permission may be what stops them.
    for (const [table, column, value] of [
      ['calendars', 'rev', 1], ['events', 'rev', 1], ['members', 'joined_at', '2027-01-01'],
      ['share_links', 'role', 'editor'], ['applied_ops', 'created_at', '2027-01-01'],
    ]) {
      const from = () => who.client.from(table)
      const attempts = {
        select: from().select('*'), count: from().select('*', { count: 'exact', head: true }),
        insert: from().insert({ [column]: value }),
        update: from().update({ [column]: value }).not(column, 'is', null),
        delete: from().delete().not(column, 'is', null),
      }
      for (const [name, attempt] of Object.entries(attempts)) {
        const { error, status } = await attempt
        // A HEAD request has no body, so there the status has to do.
        assert.ok(error?.code === '42501' || (name === 'count' && [401, 403].includes(status)), `${name} ${table}: ${error?.code}`)
      }
    }
    await forbidden(who.call('check_new_user', { event: {} }))
  }
})

// ---- Links ----

test('an editor can write, a viewer can only read, and neither sees other calendars', async () => {
  const { owner, editor, viewer, edit, view, calendar, secretOne } = await scene()
  assert.equal((await editor.syncLink(edit.link, [add('two')])).role, 'editor')
  const denied = await viewer.syncLink(view.link, [add('three'), { op: 'del', id: 'one' }, { op: 'edit', id: 'one', title: 'x' }])
  assert.deepEqual([denied.denied, denied.role], [true, 'viewer'])
  assert.deepEqual(titles(await owner.sync(calendar)), ['one', 'two'])
  for (const [who, link] of [[editor, edit.link], [viewer, view.link]]) {
    const state = await who.syncLink(link)
    assert.deepEqual(titles(state), ['one', 'two'])
    assert.ok(!/hidden|diary|very secret/.test(JSON.stringify(state)))
    assert.deepEqual(await who.sync(calendar), none)
    assert.deepEqual(await who.sync(secretOne), none)
  }
  // Someone else's link id is worth nothing without having joined.
  assert.deepEqual(await viewer.syncLink(edit.link, [add('evil')]), none)
})

test('guests cannot manage links, names or palettes', async () => {
  const { owner, editor, viewer, calendar, edit, view } = await scene()
  for (const who of [editor, viewer]) {
    await forbidden(who.call('list_links', { p_calendar: calendar }))
    await forbidden(share(who, calendar, { role: 'editor' }))
    await forbidden(who.call('update_link', { p_link: view.link, p_role: 'editor', p_from: null, p_to: null, p_notes: true }))
    await forbidden(who.call('delete_link', { p_link: view.link }))
    await forbidden(who.call('reset_link', { p_link: view.link, p_token: newToken() }))
    await forbidden(who.call('delete_calendar', { p_calendar: calendar, p_deleted: true }))
  }
  await editor.syncLink(edit.link, [{ op: 'set', name: 'Hijacked', color: '#000000', palette: { palette: 'Custom' } }])
  assert.equal((await owner.sync(calendar)).name, 'Shared')
})

test('changing, turning off or resetting a link applies to everyone who used it', async () => {
  const { owner, editor, viewer, edit, view, calendar } = await scene()
  const update = (role, more = {}) =>
    owner.call('update_link', { p_link: edit.link, p_role: role, p_from: null, p_to: null, p_notes: true, ...more })
  await update('viewer')
  assert.equal((await editor.syncLink(edit.link, [add('late')])).denied, true)
  await assert.rejects(update('owner'))
  await update('editor')
  assert.equal((await editor.syncLink(edit.link, [add('back')])).denied, undefined)

  await owner.call('delete_link', { p_link: edit.link })
  assert.deepEqual(await editor.syncLink(edit.link, [add('gone')]), none)
  assert.equal(await editor.join(edit.token), null)
  assert.equal((await viewer.syncLink(view.link)).access, true)

  const next = newToken()
  const link = await owner.call('reset_link', { p_link: view.link, p_token: next })
  assert.deepEqual(await viewer.syncLink(view.link), none)
  assert.equal(await viewer.join(view.token), null)
  assert.equal((await viewer.join(next)).link, link)
  assert.deepEqual(titles(await viewer.syncLink(link)), ['back', 'one'])
  assert.deepEqual(titles(await owner.sync(calendar)), ['back', 'one'])

  await viewer.call('leave_link', { p_link: link })
  assert.deepEqual(await viewer.syncLink(link), none)
})

test('deleting a calendar ends every link; taking that back restores them', async () => {
  const { owner, viewer, view, calendar } = await scene()
  await owner.call('delete_calendar', { p_calendar: calendar, p_deleted: true })
  assert.deepEqual(await viewer.syncLink(view.link), none)
  assert.equal(await viewer.join(view.token), null)
  assert.deepEqual(await owner.sync(calendar), { access: false, deleted: true })
  await owner.call('delete_calendar', { p_calendar: calendar, p_deleted: false })
  assert.deepEqual(titles(await viewer.syncLink(view.link)), ['one'])
})

// ---- Shared days and notes ----

/** January 10 to 20 is shared; events lie inside, outside and across both ends. */
async function january(options) {
  const owner = await account()
  const calendar = await owner.create('SKK')
  await owner.sync(calendar, [
    add('inside', { start: '2027-01-12', end: '2027-01-13', note: 'inside note' }),
    add('edges', { start: '2027-01-10', end: '2027-01-20' }),
    add('before', { start: '2027-01-01', end: '2027-01-09', note: 'private' }),
    add('after', { start: '2027-01-21', end: '2027-01-25', note: 'private' }),
    add('into', { start: '2027-01-08', end: '2027-01-11' }),
    add('out', { start: '2027-01-19', end: '2027-02-03' }),
    add('through', { start: '2026-12-01', end: '2027-03-01' }),
  ])
  const { link, token } = await share(owner, calendar, { from: '2027-01-10', to: '2027-01-20', role: 'editor', ...options })
  const person = await guest(token)
  const info = await person.join(token)
  return { owner, calendar, link, token, person, info }
}
const days = (state) =>
  Object.fromEntries(live(state).map((e) => [e.id, [e.start.slice(5), e.end.slice(5), e.cut ?? null].join(' ').trim()]))
const visible = {
  inside: '01-12 01-13', edges: '01-10 01-20', into: '01-10 01-11 start',
  out: '01-19 01-20 end', through: '01-10 01-20 both',
}

test('outside the shared days nothing is revealed, and events across the border are cut', async () => {
  const { owner, calendar, person, link, info } = await january()
  assert.deepEqual([info.from, info.to, info.role], ['2027-01-10', '2027-01-20', 'editor'])
  const state = await person.syncLink(link)
  assert.deepEqual(days(state), visible)
  assert.ok(!/before|after|private|2026-12|2027-0[23]|01-08/.test(JSON.stringify(state)))

  // Nor when something changes there, or moves there.
  await owner.sync(calendar, [{ op: 'edit', id: 'before', title: 'renamed' }, { op: 'del', id: 'after' }])
  let next = await person.syncLink(link, undefined, state.rev)
  assert.deepEqual(days(next), visible)
  assert.ok(!/before|after|renamed/.test(JSON.stringify(next)))
  await owner.sync(calendar, [{ op: 'edit', id: 'inside', start: '2027-02-01', end: '2027-02-02' }])
  next = await person.syncLink(link, undefined, next.rev)
  assert.ok(!JSON.stringify(next).includes('inside'))
  await owner.sync(calendar, [{ op: 'edit', id: 'before', start: '2027-01-15', end: '2027-01-15' }])
  assert.equal(days(await person.syncLink(link, undefined, next.rev)).before, '01-15 01-15')
})

test('even with edit rights, nothing outside or across the border can be made or changed', async () => {
  const { owner, calendar, person, link } = await january()
  const before = JSON.stringify((await owner.sync(calendar)).events)
  const attempts = [
    add('new', { start: '2027-01-09', end: '2027-01-09' }),
    add('new', { start: '2027-01-20', end: '2027-01-21' }),
    add('new', { start: '2026-01-01', end: '2028-01-01' }),
    add('before', { start: '2027-01-12', end: '2027-01-12' }), // an id from outside, pulled in
    { op: 'edit', id: 'inside', start: '2027-01-09', end: '2027-01-12' },
    { op: 'edit', id: 'inside', end: '2027-01-21' },
    { op: 'edit', id: 'inside', start: '2027-02-01', end: '2027-02-01' },
    { op: 'edit', id: 'into', title: 'x' },
    { op: 'edit', id: 'out', sort: 5 },
    { op: 'edit', id: 'through', start: '2027-01-12', end: '2027-01-13' },
    { op: 'edit', id: 'before', title: 'x' },
    { op: 'edit', id: 'after', start: '2027-01-12', end: '2027-01-12' },
    { op: 'del', id: 'into' }, { op: 'del', id: 'through' }, { op: 'del', id: 'before' },
  ]
  for (const op of attempts) assert.deepEqual((await person.syncLink(link, [op])).refused, [op.id], JSON.stringify(op))
  assert.equal(JSON.stringify((await owner.sync(calendar)).events), before)

  const { refused } = await person.syncLink(link, [
    { op: 'edit', id: 'inside', start: '2027-01-10', end: '2027-01-20', title: 'Fine' }, add('mine', { start: '2027-01-20', end: '2027-01-20' }), { op: 'del', id: 'edges' },
  ])
  assert.deepEqual(refused, [])
  assert.deepEqual(titles(await owner.sync(calendar)), ['Fine', 'after', 'before', 'into', 'mine', 'out', 'through'])
})

test('links to the same calendar do not add up', async () => {
  const { owner, calendar, person, link, token } = await january({ role: 'viewer' })
  const other = await share(owner, calendar, { from: '2027-01-21', to: '2027-01-31', role: 'editor' })
  await person.join(other.token)
  assert.equal((await person.syncLink(link, [{ op: 'del', id: 'inside' }])).denied, true)
  assert.deepEqual((await person.syncLink(other.link, [{ op: 'del', id: 'inside' }])).refused, ['inside'])
  assert.deepEqual(days(await person.syncLink(link)), visible)
  await owner.call('delete_link', { p_link: other.link })
  assert.equal((await person.join(token)).link, link)
  assert.deepEqual(await person.syncLink(other.link), none)
})

test('changing the shared days takes effect at once, in both directions', async () => {
  const { owner, person, link } = await january()
  const { rev } = await person.syncLink(link)
  const update = (from, to) => owner.call('update_link', { p_link: link, p_role: 'editor', p_from: from, p_to: to, p_notes: true })
  await update('2027-01-12', '2027-01-12')
  const smaller = await person.syncLink(link, undefined, rev)
  assert.deepEqual([smaller.full, smaller.from, days(smaller)], [true, '2027-01-12', { inside: '01-12 01-12 end', edges: '01-12 01-12 both', through: '01-12 01-12 both' }])
  await update(null, null)
  const all = await person.syncLink(link, undefined, smaller.rev)
  assert.deepEqual([all.full, live(all).length, all.from], [true, 7, null])
  await assert.rejects(update('2027-01-12', null))
  await assert.rejects(update('2027-01-12', '2027-01-11'))
})

test('hidden notes are neither sent nor changed, by any route', async () => {
  const { owner, calendar, person, link } = await january({ notes: false })
  const note = async () => (await owner.sync(calendar)).events.find((e) => e.id === 'inside').note
  const state = await person.syncLink(link)
  assert.equal(state.notes, false)
  assert.ok(!/note"|inside note/.test(JSON.stringify(state.events)))

  await person.syncLink(link, [{ op: 'edit', id: 'inside', note: 'overwritten', title: 'Renamed' }])
  assert.equal(await note(), 'inside note')
  await person.syncLink(link, [add('inside', { note: 'overwritten', start: '2027-01-12', end: '2027-01-12' })])
  assert.equal(await note(), 'inside note')
  await person.syncLink(link, [{ op: 'del', id: 'inside' }])
  await person.syncLink(link, [add('inside', { start: '2027-01-12', end: '2027-01-12' })]) // Undo
  assert.equal(await note(), 'inside note')
  await person.syncLink(link, [add('new', { note: 'smuggled', start: '2027-01-12', end: '2027-01-12' })])
  assert.equal((await owner.sync(calendar)).events.find((e) => e.id === 'new').note, '')

  await owner.call('update_link', { p_link: link, p_role: 'viewer', p_from: null, p_to: null, p_notes: true })
  const open = await person.syncLink(link, undefined, state.rev)
  assert.ok(JSON.stringify(open).includes('inside note'))
  await owner.call('update_link', { p_link: link, p_role: 'viewer', p_from: null, p_to: null, p_notes: false })
  const closed = await person.syncLink(link, undefined, open.rev)
  assert.ok(closed.full && !JSON.stringify(closed).includes('inside note'))
})

// ---- Syncing ----

test('two devices of one account share calendars without doubling them', async () => {
  const { owner, calendar, secretOne } = await scene()
  // Both at once: one is told to look again, and what the other sent is complete.
  const made = await Promise.all(['a', 'b'].map((name) => owner.create('Trip', { key: name, known: 2, ops: [add(name)] })))
  const a = made.find(Boolean)
  assert.equal(made.filter(Boolean).length, 1)
  assert.equal((await owner.sync(a)).events.length, 1)
  const { calendars } = await owner.call('list_calendars')
  assert.deepEqual(calendars.map((c) => c.id), [calendar, secretOne, a])
  await owner.sync(calendar, [{ op: 'set', name: 'Renamed', color: '#AABBCC' }])
  const state = await owner.sync(calendar)
  assert.deepEqual([state.name, state.color, state.shared], ['Renamed', '#AABBCC', true])
  assert.equal((await owner.sync(a)).shared, false)
})

test('changes: once only, both notes kept, deletion wins and can be undone', async () => {
  const { owner, editor, calendar, edit } = await scene()
  const { rev } = await owner.sync(calendar)
  const op = randomUUID()
  await editor.syncLink(edit.link, [{ op: 'edit', id: 'one', title: 'Mine' }], rev, op)
  await owner.sync(calendar, [{ op: 'edit', id: 'one', title: 'Theirs', start: '2027-02-01', end: '2027-02-02' }], rev)
  await editor.syncLink(edit.link, [{ op: 'edit', id: 'one', title: 'Mine' }], rev, op) // the same batch again
  let one = (await owner.sync(calendar)).events[0]
  assert.deepEqual([one.title, one.start, one.note], ['Theirs', '2027-02-01', 'secret'])

  await editor.syncLink(edit.link, [{ op: 'edit', id: 'one', note: 'from the editor' }], rev)
  await owner.sync(calendar, [{ op: 'edit', id: 'one', note: 'from the owner' }], rev)
  one = (await owner.sync(calendar)).events[0]
  assert.equal(one.note, 'from the editor\n\nfrom the owner')

  await owner.sync(calendar, [{ op: 'del', id: 'one' }], rev)
  const lost = await editor.syncLink(edit.link, [{ op: 'edit', id: 'one', title: 'Too late' }], rev)
  assert.deepEqual([lost.lost, titles(lost)], [['one'], []])
  await editor.syncLink(edit.link, [add('one', { title: 'Restored' })], rev)
  assert.deepEqual(titles(await owner.sync(calendar)), ['Restored'])
})

test('nonsense and floods are refused as a whole', async () => {
  const { editor, edit } = await scene()
  const bad = [
    [add('x', { color: 'red' })], [add('x', { end: '2026-01-01' })],
    [add('x', { sort: 'NaN' })], [add('x', { id: 'x'.repeat(65) })], [add('fine'), { op: 'drop' }], [add('fine'), {}],
    Array.from({ length: 501 }, (_, i) => add(`n${i}`)),
  ]
  for (const ops of bad) await assert.rejects(editor.syncLink(edit.link, ops))
  assert.deepEqual((await editor.syncLink(edit.link, [add('x', { start: '-infinity', end: 'infinity' })])).refused, ['x'])
  await editor.syncLink(edit.link, [add('long', { title: 't'.repeat(9999), note: 'n'.repeat(99999) })])
  const { events } = await editor.syncLink(edit.link)
  assert.deepEqual(events.map((e) => [e.id, e.title.length, e.note.length]).sort(), [['long', 300, 20000], ['one', 3, 6]])
  const big = Array.from({ length: 60 }, (_, i) => add(`b${i}`, { note: 'n'.repeat(20000) }))
  await assert.rejects(editor.syncLink(edit.link, big), { code: '54000' })
})

test('live signals reach the right people only, carry no content, and cannot be forged', async () => {
  const { owner, viewer, editor, view, calendar } = await scene()
  const { data } = await owner.client.auth.getUser()
  const listen = (who, topic, isPrivate = true) =>
    new Promise((resolve) => {
      const heard = []
      const channel = who.client
        .channel(topic, { config: { private: isPrivate } })
        .on('broadcast', { event: '*' }, (message) => heard.push(message))
        .subscribe((status) => resolve({ status, heard, channel }))
    })
  const stranger = wrap(createClient(url, key, options))
  const [own, member, wrongLink, spy, nobody] = await Promise.all([
    listen(owner, `account:${data.user.id}`), listen(viewer, `link:${view.link}`),
    listen(editor, `link:${view.link}`), listen(viewer, `account:${data.user.id}`),
    listen(stranger, `link:${view.link}`, false),
  ])
  assert.deepEqual([own.status, member.status], ['SUBSCRIBED', 'SUBSCRIBED'])
  assert.notEqual(wrongLink.status, 'SUBSCRIBED')
  assert.notEqual(spy.status, 'SUBSCRIBED')

  await member.channel.send({ type: 'broadcast', event: 'changed', payload: { rev: 1e9 } })
  const { rev } = await owner.sync(calendar, [add('live', { title: 'private title' })])
  for (let i = 0; i < 50 && !(member.heard.length && own.heard.length); i++) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual([member.heard.map((m) => m.payload.rev), own.heard.map((m) => m.payload.rev)], [[rev], [rev]])
  assert.ok(!JSON.stringify([member.heard, own.heard]).includes('private title'))
  assert.deepEqual([wrongLink.heard, spy.heard, nobody.heard], [[], [], []])
  for (const who of [owner, viewer, editor, stranger]) await who.client.removeAllChannels()
})
