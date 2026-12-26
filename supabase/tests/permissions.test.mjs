// Tries to get around the permissions of shared calendars, on a local Supabase.
//   npx supabase start && npm run test:server
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createClient } from '@supabase/supabase-js'

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
const key = process.env.SUPABASE_KEY
if (!key) throw new Error('Set SUPABASE_KEY to the publishable key shown by: npx supabase status')

const newToken = () => randomBytes(32).toString('base64url')
const hash = (token) => createHash('sha256').update(token).digest('hex')
const palette = { palette: 'Lavender', customColors: [] }
const add = (id, more = {}) =>
  ({ op: 'add', id, title: id, start: '2027-01-05', end: '2027-01-06', color: '0', sort: 1, ...more })

async function person(signIn = true) {
  const client = createClient(url, key, { auth: { persistSession: false } })
  if (signIn) assert.ifError((await client.auth.signInAnonymously()).error)
  const call = async (name, args) => {
    const { data, error } = await client.rpc(name, args)
    if (error) throw Object.assign(new Error(error.message), { code: error.code })
    return data
  }
  return {
    client,
    call,
    join: (token) => call('join_link', { p_token: token }),
    sync: (calendar, ops, since = 0, op = randomUUID()) =>
      call('sync_calendar', { p_calendar: calendar, p_since: since, ...(ops && { p_op: op, p_ops: ops }) }),
  }
}

/** An owner, an editor and a viewer of one calendar, and someone who only has another one. */
async function scene() {
  const [owner, editor, viewer, stranger] = await Promise.all([person(), person(), person(), person()])
  const tokens = { owner: newToken(), editor: newToken(), viewer: newToken() }
  const calendar = await owner.call('create_calendar', {
    p_name: 'Shared', p_palette: palette, p_owner_hash: hash(tokens.owner),
  })
  const links = {}
  for (const role of ['editor', 'viewer']) {
    links[role] = await owner.call('create_link', {
      p_calendar: calendar, p_role: role, p_hash: hash(tokens[role]), p_sealed: 'sealed',
    })
  }
  await editor.join(tokens.editor)
  await viewer.join(tokens.viewer)
  await stranger.call('create_calendar', { p_name: 'Other', p_palette: palette, p_owner_hash: hash(newToken()) })
  await owner.sync(calendar, [add('one', { note: 'secret' })])
  return { owner, editor, viewer, stranger, tokens, links, calendar }
}

const forbidden = (promise) => assert.rejects(promise, { code: '42501' })
const titles = (state) => state.events.filter((e) => !e.deleted).map((e) => e.title).sort()

test('owner and editor can write, a viewer can only read', async () => {
  const { owner, editor, viewer, calendar } = await scene()
  assert.equal((await editor.sync(calendar, [add('two')])).role, 'editor')
  const denied = await viewer.sync(calendar, [add('three'), { op: 'del', id: 'one' }, { op: 'edit', id: 'one', title: 'x' }])
  assert.equal(denied.denied, true)
  assert.equal(denied.role, 'viewer')
  for (const who of [owner, editor, viewer]) assert.deepEqual(titles(await who.sync(calendar)), ['one', 'two'])
})

test('outsiders see nothing, even when they know the ids', async () => {
  const { stranger, calendar, links } = await scene()
  assert.deepEqual(await stranger.sync(calendar), { access: false })
  assert.deepEqual(await stranger.sync(calendar, [add('evil')]), { access: false })
  for (const table of ['calendars', 'events']) {
    const columns = table === 'events' ? 'title' : 'name'
    const { data, error } = await stranger.client.from(table).select(columns)
    assert.ifError(error)
    assert.ok(!JSON.stringify(data).match(/one|Shared/), `${table} leaked`)
  }
  await forbidden(stranger.call('list_links', { p_calendar: calendar }))
  await forbidden(stranger.call('delete_calendar', { p_calendar: calendar }))
  await forbidden(stranger.call('delete_link', { p_link: links.viewer }))
  assert.equal(await stranger.join(newToken()), null)
  assert.equal(await stranger.join(hash(newToken())), null)
})

test('without signing in, nothing can be called or read', async () => {
  const { calendar, tokens } = await scene()
  const nobody = await person(false)
  await forbidden(nobody.sync(calendar))
  await forbidden(nobody.join(tokens.editor))
  await forbidden(nobody.call('peek_link', { p_token: tokens.editor }))
  for (const table of ['calendars', 'events', 'members', 'share_links', 'applied_ops']) {
    assert.equal((await nobody.client.from(table).select('*')).error?.code, '42501', table)
  }
})

test('tables cannot be written to, and links and members cannot be read', async () => {
  const { owner, editor, calendar, links } = await scene()
  const { data } = await editor.client.auth.getUser()
  for (const who of [owner, editor]) {
    const attempts = {
      'read links': who.client.from('share_links').select('*'),
      'read members': who.client.from('members').select('*'),
      'read batches': who.client.from('applied_ops').select('*'),
      'read who created it': who.client.from('calendars').select('created_by'),
      'read who edited': who.client.from('events').select('updated_by'),
      'update an event': who.client.from('events').update({ title: 'x' }).eq('id', 'one'),
      'delete an event': who.client.from('events').delete().eq('id', 'one'),
      'insert an event': who.client.from('events').insert({ calendar_id: calendar, id: 'x', title: 'x' }),
      'update a calendar': who.client.from('calendars').update({ name: 'x' }).eq('id', calendar),
      'become owner': who.client.from('members').insert({ calendar_id: calendar, user_id: data.user.id, link_id: links.editor }),
      'raise a role': who.client.from('share_links').update({ role: 'owner' }).eq('id', links.editor),
    }
    for (const [name, attempt] of Object.entries(attempts)) {
      assert.equal((await attempt).error?.code, '42501', name)
    }
  }
})

test('only an owner manages links, name and palette', async () => {
  const { owner, editor, viewer, calendar, links } = await scene()
  const fresh = hash(newToken())
  for (const who of [editor, viewer]) {
    await forbidden(who.call('list_links', { p_calendar: calendar }))
    await forbidden(who.call('create_link', { p_calendar: calendar, p_role: 'editor', p_hash: fresh, p_sealed: '' }))
    await forbidden(who.call('set_link_role', { p_link: links.viewer, p_role: 'editor' }))
    await forbidden(who.call('delete_link', { p_link: links.viewer }))
    await forbidden(who.call('reset_link', { p_link: links.viewer, p_hash: fresh, p_sealed: '' }))
    await forbidden(who.call('reset_owner_link', { p_calendar: calendar, p_hash: fresh, p_sealed: {} }))
    await forbidden(who.call('delete_calendar', { p_calendar: calendar }))
  }
  await editor.sync(calendar, [{ op: 'set', name: 'Hijacked', palette: { palette: 'Custom' } }])
  assert.equal((await owner.sync(calendar)).name, 'Shared')
  await owner.sync(calendar, [{ op: 'set', name: 'Renamed' }])
  assert.equal((await viewer.sync(calendar)).name, 'Renamed')
})

test('nobody can make or change an owner link through the link functions', async () => {
  const { owner, calendar, links } = await scene()
  const make = (role) =>
    owner.call('create_link', { p_calendar: calendar, p_role: role, p_hash: hash(newToken()), p_sealed: '' })
  await assert.rejects(make('owner'), { code: '22023' })
  await assert.rejects(make(null), { code: '22023' })
  await assert.rejects(owner.call('set_link_role', { p_link: links.viewer, p_role: 'owner' }), { code: '22023' })
  const own = (await owner.call('list_links', { p_calendar: calendar })).find((l) => l.role === 'owner')
  await forbidden(owner.call('delete_link', { p_link: own.id }))
  await forbidden(owner.call('set_link_role', { p_link: own.id, p_role: 'viewer' }))
})

test('changing, turning off or resetting a link applies to everyone who used it', async () => {
  const { owner, editor, viewer, tokens, links, calendar } = await scene()
  await owner.call('set_link_role', { p_link: links.editor, p_role: 'viewer' })
  assert.equal((await editor.sync(calendar, [add('late')])).denied, true)
  await owner.call('set_link_role', { p_link: links.editor, p_role: 'editor' })
  assert.equal((await editor.sync(calendar, [add('back')])).denied, false)

  await owner.call('delete_link', { p_link: links.editor })
  assert.deepEqual(await editor.sync(calendar, [add('gone')]), { access: false })
  assert.equal(await editor.join(tokens.editor), null)
  assert.deepEqual((await editor.client.from('events').select('title')).data, [])
  assert.equal((await viewer.sync(calendar)).access, true)

  const next = newToken()
  await owner.call('reset_link', { p_link: links.viewer, p_hash: hash(next), p_sealed: 'new' })
  assert.deepEqual(await viewer.sync(calendar), { access: false })
  assert.equal(await viewer.join(tokens.viewer), null)
  assert.equal((await viewer.join(next)).role, 'viewer')
  assert.deepEqual(titles(await viewer.sync(calendar)), ['back', 'one'])
})

test('the recovery link restores ownership until it is reset', async () => {
  const { owner, tokens, links, calendar } = await scene()
  const phone = await person()
  assert.equal((await phone.join(tokens.owner)).role, 'owner')
  const next = newToken()
  await phone.call('reset_owner_link', { p_calendar: calendar, p_hash: hash(next), p_sealed: { [links.viewer]: 'again' } })
  assert.deepEqual(await owner.sync(calendar), { access: false })
  assert.equal(await owner.join(tokens.owner), null)
  const listed = await phone.call('list_links', { p_calendar: calendar })
  assert.equal(listed.find((l) => l.id === links.viewer).sealed, 'again')
  assert.equal((await owner.join(next)).role, 'owner')
})

test('someone with two links has the stronger role', async () => {
  const { viewer, owner, tokens, links, calendar } = await scene()
  await viewer.join(tokens.editor)
  assert.equal((await viewer.sync(calendar)).role, 'editor')
  await owner.call('delete_link', { p_link: links.editor })
  assert.equal((await viewer.sync(calendar)).role, 'viewer')
})

test('changes: once only, both notes kept, deletion wins and can be undone', async () => {
  const { owner, editor, calendar } = await scene()
  const { rev } = await owner.sync(calendar)

  const op = randomUUID()
  await editor.sync(calendar, [{ op: 'edit', id: 'one', title: 'Mine' }], rev, op)
  await owner.sync(calendar, [{ op: 'edit', id: 'one', title: 'Theirs', start: '2027-02-01', end: '2027-02-02' }], rev)
  await editor.sync(calendar, [{ op: 'edit', id: 'one', title: 'Mine' }], rev, op) // the same batch again
  let one = (await owner.sync(calendar)).events[0]
  assert.deepEqual([one.title, one.start, one.note], ['Theirs', '2027-02-01', 'secret'])

  await editor.sync(calendar, [{ op: 'edit', id: 'one', note: 'from the editor' }], rev)
  await owner.sync(calendar, [{ op: 'edit', id: 'one', note: 'from the owner' }], rev)
  one = (await owner.sync(calendar)).events[0]
  assert.equal(one.note, 'from the editor\n\nfrom the owner')

  await owner.sync(calendar, [{ op: 'del', id: 'one' }], rev)
  const lost = await editor.sync(calendar, [{ op: 'edit', id: 'one', title: 'Too late' }], rev)
  assert.deepEqual(lost.lost, ['one'])
  assert.deepEqual(titles(lost), [])
  await editor.sync(calendar, [add('one', { title: 'Restored' })], rev)
  assert.deepEqual(titles(await owner.sync(calendar)), ['Restored'])
})

test('nonsense and floods are refused as a whole', async () => {
  const { editor, calendar } = await scene()
  const bad = [
    [add('x', { color: 'red' })], [add('x', { end: '2026-01-01' })], [add('x', { start: 'infinity', end: 'infinity' })],
    [add('x', { sort: 'NaN' })], [add('x', { id: 'x'.repeat(65) })], [add('fine'), { op: 'drop' }],
    Array.from({ length: 501 }, (_, i) => add(`n${i}`)),
  ]
  for (const ops of bad) await assert.rejects(editor.sync(calendar, ops))
  await editor.sync(calendar, [add('long', { title: 't'.repeat(9999), note: 'n'.repeat(99999) })])
  const { events } = await editor.sync(calendar)
  assert.deepEqual(events.map((e) => [e.id, e.title.length, e.note.length]), [['one', 3, 6], ['long', 300, 20000]])
  const big = Array.from({ length: 60 }, (_, i) => add(`b${i}`, { note: 'n'.repeat(20000) }))
  await assert.rejects(editor.sync(calendar, big), { code: '54000' })
})

test('live signals reach members only, carry no content, and cannot be forged', async () => {
  const { owner, viewer, stranger, calendar } = await scene()
  const listen = (who, isPrivate = true) =>
    new Promise((resolve) => {
      const heard = []
      const channel = who.client
        .channel(`calendar:${calendar}`, { config: { private: isPrivate } })
        .on('broadcast', { event: '*' }, (message) => heard.push(message))
        .subscribe((status) => resolve({ status, heard, channel }))
    })
  const [member, outsider, eavesdropper] = await Promise.all([
    listen(viewer), listen(stranger), listen(await person(false), false),
  ])
  assert.equal(member.status, 'SUBSCRIBED')
  assert.notEqual(outsider.status, 'SUBSCRIBED')

  await member.channel.send({ type: 'broadcast', event: 'changed', payload: { rev: 1e9 } })
  const { rev } = await owner.sync(calendar, [add('live', { title: 'private title' })])
  for (let i = 0; i < 50 && !member.heard.length; i++) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(member.heard.map((m) => m.payload.rev), [rev])
  assert.ok(!JSON.stringify(member.heard).includes('private title'))
  assert.deepEqual([outsider.heard, eavesdropper.heard], [[], []])
  for (const who of [viewer, stranger]) await who.client.removeAllChannels()
  await eavesdropper.channel.unsubscribe()
})

test('stopping deletes everything on the server', async () => {
  const { owner, viewer, tokens, calendar } = await scene()
  await owner.call('delete_calendar', { p_calendar: calendar })
  assert.deepEqual(await viewer.sync(calendar), { access: false })
  assert.equal(await viewer.join(tokens.owner), null)
})
