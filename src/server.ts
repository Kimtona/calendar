import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js'
import { confirmHuman, type Asking } from './captcha'
import { readDays, type Days, type Mode, type Role, type Selection } from './data'
import { formatDay } from './dates'
import type { Moved, State } from './merge'
import type { SelectionOp, SelectionState } from './selections'

declare const __SERVER__: { url: string; key: string; siteKey: string }

/** False in a build without a server, and where the browser has no Web Crypto. */
export const hasServer = !!__SERVER__.url && !!globalThis.crypto?.subtle
/** Google has to be able to send us back here, which does not work for a file. */
export const canSignIn = hasServer && location.protocol !== 'file:'

/** `offline` means that trying again later can help. */
export class ServerError extends Error {
  constructor(
    message: string,
    readonly offline: boolean,
  ) {
    super(message)
  }
}

const TIMEOUT = 20_000

/** Runs one at a time across all windows of the app, where the browser supports that. */
export async function exclusively<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return run()
  let started = false
  const asked = Date.now()
  try {
    return await navigator.locks.request(name, { signal: AbortSignal.timeout(TIMEOUT) }, async () => {
      started = true
      // Another window has just done this. What it saved can take a moment to arrive here.
      if (Date.now() - asked > 20) await new Promise((resolve) => setTimeout(resolve, 100))
      return run()
    })
  } catch (error) {
    // A suspended window can hold on to a lock. Going ahead without it is safe, only wasteful.
    if (started) throw error
    return run()
  }
}

// ---- Connection ----

const ACCOUNT_KEY = 'calendar.account'
const open = (storageKey: string) =>
  createClient(__SERVER__.url, __SERVER__.key, {
    auth: { storageKey, detectSessionInUrl: false, flowType: 'pkce' },
  })

// Created on first use, so nothing is contacted by people who neither sync nor open links.
// The two know nothing of each other: signing in or out does not touch what came with a link.
let owner: SupabaseClient | undefined
let guest: SupabaseClient | undefined
/** Signed in with Google, for our own calendars. */
const asOwner = () => (owner ??= open(ACCOUNT_KEY))
/** An anonymous account that lives in this browser, for links. */
const asGuest = () => (guest ??= open('calendar.session'))

async function call<T>(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error, status } = await client.rpc(name, args).abortSignal(AbortSignal.timeout(TIMEOUT))
  if (!error) return data as T
  throw Object.assign(
    new ServerError(
      // Our own limits explain themselves. Other messages are for developers.
      error.code === '54000' ? error.message : 'The server did not accept this',
      status < 400 || status >= 500 || status === 401 || status === 429,
    ),
    // The account no longer exists.
    { gone: status === 401 || error.code === '23503' },
  )
}

/** Calls back whenever something changes on the server that this topic is about. */
function listen(
  client: SupabaseClient,
  topic: string,
  onChange: (payload: Record<string, unknown>) => void,
  onLive: (live: boolean) => void,
): () => void {
  const channel = client
    .channel(topic, { config: { private: true } })
    .on('broadcast', { event: 'changed' }, ({ payload }) => onChange(payload ?? {}))
    .subscribe((status) => onLive(status === 'SUBSCRIBED'))
  return () => void client.removeChannel(channel)
}

// ---- Our own account ----

export interface Account {
  id: string
  email: string
}

/** Who is signed in. Read from storage, so that it is known at once and without a connection. */
export function getAccount(): Account | null {
  try {
    const { user } = JSON.parse(localStorage.getItem(ACCOUNT_KEY)!)
    return typeof user.id === 'string' ? { id: user.id, email: String(user.email ?? '') } : null
  } catch {
    return null
  }
}

/** Reports signing in and out, also in other windows and when the server ends it. */
export function watchAccount(onChange: (account: Account | null) => void): () => void {
  let last = getAccount()?.id
  const check = () => {
    const account = getAccount()
    if (account?.id === last) return
    last = account?.id
    onChange(account)
  }
  const onStorage = (e: StorageEvent) => e.key === ACCOUNT_KEY && check()
  window.addEventListener('storage', onStorage)
  const subscription = last ? asOwner().auth.onAuthStateChange(() => void setTimeout(check)) : undefined
  return () => {
    window.removeEventListener('storage', onStorage)
    subscription?.data.subscription.unsubscribe()
  }
}

/** Leaves the page. Google sends the browser back to it, see `finishSignIn`. */
export async function signIn() {
  const { error } = await asOwner().auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: location.origin + location.pathname,
      queryParams: { prompt: 'select_account' },
    },
  })
  if (error) throw new ServerError('Couldn’t start signing in', true)
}

/** Completes signing in if that is how this page was opened. Returns what went wrong, or null. */
export async function finishSignIn(): Promise<string | null> {
  if (!canSignIn) return null
  const query = new URLSearchParams(location.search)
  const [code, failure] = [query.get('code'), query.get('error')]
  if (!code && !failure) return null
  history.replaceState(null, '', location.pathname)
  if (!code) {
    return query.get('error_description')?.includes('cannot be used')
      ? 'This Google account can’t use cloud sync here. Your calendar stays on this device.'
      : 'You are not signed in. Your calendar stays on this device.'
  }
  const { error } = await asOwner().auth.exchangeCodeForSession(code)
  if (!error) return null
  return isAuthRetryableFetchError(error)
    ? 'Couldn’t reach the server. Try signing in again.'
    : 'Signing in didn’t finish. Try again in this window.'
}

/** Everything stays on this device. */
export async function signOut() {
  const telling = asOwner().auth.signOut({ scope: 'local' }).catch(() => {})
  // Do not wait for a server that does not answer.
  await Promise.race([telling, new Promise((resolve) => setTimeout(resolve, 3000))])
  localStorage.removeItem(ACCOUNT_KEY) // still there if the server could not be reached
}

async function callAsOwner<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await asOwner().auth.getSession()
  if (!data.session) throw new ServerError('You are signed out', !!error && isAuthRetryableFetchError(error))
  return call<T>(asOwner(), name, args)
}

export type Answer = ({ access: true } & State) | { access: false; deleted?: boolean; moved?: Moved }

export interface Listed {
  id: string
  /** Of the mode or selection. */
  key: string
  rev: number
  deleted: boolean
}

export const listCalendars = () =>
  callAsOwner<
    | { allowed: false }
    /**
     * Without `selections`, the database is from before there were any. The same goes for
     * `picks` and events in several modes.
     */
    | { allowed: true; calendars: Listed[]; selections?: Listed[]; picks?: boolean }
  >('list_calendars')

/** Null if another device has made one since we last looked: then `known` is not all of them. */
export const createCalendar = (
  id: string,
  known: number,
  { id: key, name, color, palette, customColors }: Mode,
  ops: unknown[],
) =>
  callAsOwner<number | null>('create_calendar', {
    p_id: id,
    p_known: known,
    p_key: key,
    p_name: name,
    p_color: color,
    p_palette: { palette, customColors },
    p_ops: ops,
  })

/** `removed`: false to bring it back, or the calendar for what is in no other one. */
export const deleteCalendar = (calendar: string, removed: boolean | string) =>
  callAsOwner('delete_calendar', {
    p_calendar: calendar,
    p_deleted: removed !== false,
    ...(typeof removed === 'string' && { p_move_to: removed }),
  })

export const syncCalendar = (calendar: string, since: number, op: string | null, ops: unknown[]) =>
  callAsOwner<Answer>('sync_calendar', { p_calendar: calendar, p_since: since, p_op: op, p_ops: ops })

/** Like `createCalendar`. */
export const createSelection = (id: string, known: number, { id: key, name, color }: Selection, ops: SelectionOp[]) =>
  callAsOwner<number | null>('create_selection', {
    p_id: id,
    p_known: known,
    p_key: key,
    p_name: name,
    p_color: color,
    p_ops: ops,
  })

export const syncSelection = (selection: string, ops: SelectionOp[]) =>
  callAsOwner<({ access: true } & SelectionState) | { access: false; deleted?: boolean }>('sync_selection', {
    p_calendar: selection,
    p_ops: ops,
  })

/** One channel tells about all of our calendars. */
export const listenToAccount = (
  { id }: Account,
  onChange: (calendar: string, rev: number) => void,
  onLive: (live: boolean) => void,
) => listen(asOwner(), `account:${id}`, (p) => onChange(String(p.calendar), Number(p.rev)), onLive)

// ---- Links to our own calendars ----

export interface LinkOptions {
  role: 'editor' | 'viewer'
  /** The days that are shared, or null for all of them. */
  days: Days | null
  notes: boolean
}

export interface Link extends LinkOptions {
  id: string
  token: string
  /** How many browsers have opened it. */
  people: number
}

const options = ({ role, days, notes }: LinkOptions) => ({
  p_role: role,
  p_from: days && formatDay(days.first),
  p_to: days && formatDay(days.last),
  p_notes: notes,
})

/** 256 random bits: nobody can guess one. */
const newToken = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

export async function listLinks(calendar: string): Promise<Link[]> {
  type Row = Omit<Link, 'days'> & { from: unknown; to: unknown }
  const rows = await callAsOwner<Row[]>('list_links', { p_calendar: calendar })
  return rows.map(({ from, to, ...link }) => ({ ...link, days: readDays(from, to) }))
}

export const createLink = (calendar: string, link: LinkOptions) =>
  callAsOwner('create_link', { p_calendar: calendar, ...options(link), p_token: newToken() })

export const updateLink = (link: string, to: LinkOptions) =>
  callAsOwner('update_link', { p_link: link, ...options(to) })

export const deleteLink = (link: string) => callAsOwner('delete_link', { p_link: link })

export const resetLink = (link: string) => callAsOwner('reset_link', { p_link: link, p_token: newToken() })

const HOME = 'https://kimtona.github.io/calendar/'
const LINK_PATTERN = /#join=([\w-]{43})(?![\w-])/

/** What follows the # stays in the browser: it is not part of what is requested from a web server. */
export function linkFor(token: string): string {
  const here = location.protocol === 'file:' ? HOME : location.origin + location.pathname
  return `${here}#join=${token}`
}

export const tokenIn = (text: string): string | null => LINK_PATTERN.exec(text)?.[1] ?? null

// ---- Calendars we have a link to ----

/** One at a time, so that nobody is asked twice whether they are human. */
let entering: Promise<unknown> = Promise.resolve()

/** Makes sure there is an account. The server only makes one for somebody with a working link. */
async function enter(token: string, asking?: Asking): Promise<boolean> {
  const { auth } = asGuest()
  const { data, error } = await auth.getSession()
  if (data.session) return true
  if (error && isAuthRetryableFetchError(error)) throw new ServerError(error.message, true)
  const turn = entering.then(() => exclusively('calendar.session', () => signUp(token, asking)))
  entering = turn.catch(() => {})
  return turn
}

async function signUp(token: string, asking?: Asking): Promise<boolean> {
  const { auth } = asGuest()
  if ((await auth.getSession()).data.session) return true
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const invite = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')

  for (let again = true; ; again = false) {
    const captchaToken = __SERVER__.siteKey ? await confirm(asking) : undefined
    const { error } = await auth.signInAnonymously({ options: { data: { invite }, captchaToken } })
    if (!error) return true
    if (error.status === 403) return false
    if (error.code === 'captcha_failed') {
      if (again) continue // it can have become too old on the way
      throw new ServerError(NOT_CONFIRMED, false)
    }
    if (error.status === 429) {
      throw new ServerError('Too many people opened links from this network. Try again in an hour.', true)
    }
    throw new ServerError(error.message, isAuthRetryableFetchError(error))
  }
}

const NOT_CONFIRMED = 'Couldn’t confirm that you are human. A content blocker can be the reason'

const confirm = (asking?: Asking) =>
  confirmHuman(__SERVER__.siteKey, asking).catch(() => {
    throw navigator.onLine ? new ServerError(NOT_CONFIRMED, false) : new ServerError('Offline', true)
  })

/** Null if the link does not work. */
async function callAsGuest<T>(
  token: string,
  name: string,
  args: Record<string, unknown>,
  asking?: Asking,
): Promise<T | null> {
  if (!(await enter(token, asking))) return null
  try {
    return await call<T>(asGuest(), name, args)
  } catch (error) {
    if (!(error as { gone?: boolean }).gone) throw error
    // Accounts that were not used for long are removed. A new one gets in with the same link.
    await asGuest().auth.signOut({ scope: 'local' })
    return (await enter(token, asking)) ? call<T>(asGuest(), name, args) : null
  }
}

export interface Invitation {
  link: string
  calendar: string
  name: string
  color: string
  role: Role
  from: string | null
  to: string | null
  notes: boolean
}

/** Null if the link does not work (any more). */
export const joinLink = (token: string, asking?: Asking) =>
  callAsGuest<Invitation>(token, 'join_link', { p_token: token }, asking)

export async function leaveLink(link: string) {
  const { data } = await asGuest().auth.getSession()
  // Without an account there is nothing to leave.
  if (data.session) await call(asGuest(), 'leave_link', { p_link: link })
}

export const syncLink = async (
  token: string,
  link: string,
  since: number,
  op: string | null,
  ops: unknown[],
): Promise<Answer> =>
  (await callAsGuest<Answer>(token, 'sync_link', { p_link: link, p_since: since, p_op: op, p_ops: ops })) ?? {
    access: false,
  }

export const listenToLink = (link: string, onChange: (rev?: number) => void, onLive: (live: boolean) => void) =>
  listen(asGuest(), `link:${link}`, (p) => onChange(typeof p.rev === 'number' ? p.rev : undefined), onLive)
