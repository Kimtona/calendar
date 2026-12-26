import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js'
import type { PaletteSettings, Role } from './data'
import type { State } from './merge'

declare const __SERVER__: { url: string; key: string }

/** False in a build without a server, and where the browser has no Web Crypto. */
export const canShare = !!__SERVER__.url && !!globalThis.crypto?.subtle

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
  try {
    return await navigator.locks.request(name, { signal: AbortSignal.timeout(TIMEOUT) }, () => {
      started = true
      return run()
    })
  } catch (error) {
    // A suspended window can hold on to a lock. Going ahead without it is safe, only wasteful.
    if (started) throw error
    return run()
  }
}

// ---- Connection ----

// Created on first use, so nothing is contacted by people who do not share.
let client: SupabaseClient | undefined
const connect = () =>
  (client ??= createClient(__SERVER__.url, __SERVER__.key, {
    auth: { storageKey: 'calendar.session', detectSessionInUrl: false },
  }))

/** Makes sure there is an account. It is anonymous and lives in this browser. */
async function signIn() {
  const { auth } = connect()
  const { data, error } = await auth.getSession()
  if (data.session) return
  if (error && isAuthRetryableFetchError(error)) throw new ServerError(error.message, true)
  await exclusively('calendar.session', async () => {
    if ((await auth.getSession()).data.session) return
    const { error } = await auth.signInAnonymously()
    if (error?.status === 429) {
      throw new ServerError('Too many people joined from this network. Try again in an hour.', true)
    }
    if (error) throw new ServerError(error.message, isAuthRetryableFetchError(error))
  })
}

async function call<T>(name: string, args: Record<string, unknown>, again = true): Promise<T> {
  await signIn()
  const { data, error, status } = await connect()
    .rpc(name, args)
    .abortSignal(AbortSignal.timeout(TIMEOUT))
  if (!error) return data as T
  // The account no longer exists. A new one gets back in with the links we have.
  if (again && (status === 401 || error.code === '23503')) {
    await connect().auth.signOut({ scope: 'local' })
    return call(name, args, false)
  }
  throw new ServerError(
    // Our own limits explain themselves. Other messages are for developers.
    error.code === '54000' ? error.message : 'The server did not accept this',
    status < 400 || status >= 500 || status === 401 || status === 429,
  )
}

/** Calls back when the calendar changes on the server, with its new revision if known. */
export function listen(
  calendar: string,
  onChange: (rev?: number) => void,
  onLive: (live: boolean) => void,
): () => void {
  const channel = connect()
    .channel(`calendar:${calendar}`, { config: { private: true } })
    .on('broadcast', { event: 'changed' }, ({ payload }) => {
      const rev: unknown = payload?.rev
      onChange(typeof rev === 'number' ? rev : undefined)
    })
    .subscribe((status) => onLive(status === 'SUBSCRIBED'))
  return () => void connect().removeChannel(channel)
}

export const syncCalendar = (calendar: string, since: number, op: string | null, ops: unknown[]) =>
  call<({ access: true } & State) | { access: false }>('sync_calendar', {
    p_calendar: calendar,
    p_since: since,
    p_op: op,
    p_ops: ops,
  })

// ---- Links ----

const encode = (text: string) => new TextEncoder().encode(text)
const sha256 = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', encode(text)))

const toBase64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const newToken = () => toBase64(crypto.getRandomValues(new Uint8Array(32)))
/** The server only ever sees this until somebody uses the link. */
const hash = async (token: string) =>
  [...(await sha256(token))].map((b) => b.toString(16).padStart(2, '0')).join('')

/**
 * Links are stored encrypted with the recovery link, so that every browser of the
 * owner can show them again while the server cannot.
 */
const sealingKey = async (ownerToken: string) =>
  crypto.subtle.importKey('raw', await sha256(`seal:${ownerToken}`), 'AES-GCM', false, ['encrypt', 'decrypt'])

async function seal(token: string, ownerToken: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await sealingKey(ownerToken)
  const text = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encode(token))
  return `${toBase64(iv)}.${toBase64(new Uint8Array(text))}`
}

async function unseal(sealed: string | null, ownerToken: string): Promise<string | null> {
  try {
    const [iv, text] = sealed!.split('.').map(fromBase64)
    const key = await sealingKey(ownerToken)
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv! }, key, text!))
  } catch {
    return null
  }
}

const HOME = 'https://kimtona.github.io/calendar/'
const LINK_PATTERN = /#join=([\w-]{43})(?![\w-])/

/** What follows the # stays in the browser: it is not part of what is requested from a web server. */
export function linkFor(token: string): string {
  const here = location.protocol === 'file:' ? HOME : location.origin + location.pathname
  return `${here}#join=${token}`
}

export const tokenIn = (text: string): string | null => LINK_PATTERN.exec(text)?.[1] ?? null

export interface Link {
  id: string
  role: 'editor' | 'viewer'
  /** Null if it was made with a recovery link that this browser does not have. */
  token: string | null
  /** How many browsers came in with it. */
  people: number
}

type Row = { id: string; role: Role; sealed: string | null; people: number }

export async function listLinks(calendar: string, ownerToken: string): Promise<Link[]> {
  const rows = await call<Row[]>('list_links', { p_calendar: calendar })
  return Promise.all(
    rows.flatMap(({ id, role, sealed, people }) =>
      role === 'owner' ? [] : [unseal(sealed, ownerToken).then((token) => ({ id, role, token, people }))],
    ),
  )
}

export async function createCalendar(name: string, { palette, customColors }: PaletteSettings) {
  const token = newToken()
  const id = await call<string>('create_calendar', {
    p_name: name,
    p_palette: { palette, customColors },
    p_owner_hash: await hash(token),
  })
  return { id, token }
}

export async function createLink(calendar: string, ownerToken: string, role: Link['role']) {
  const token = newToken()
  await call('create_link', {
    p_calendar: calendar,
    p_role: role,
    p_hash: await hash(token),
    p_sealed: await seal(token, ownerToken),
  })
}

export const setLinkRole = (link: string, role: Link['role']) =>
  call('set_link_role', { p_link: link, p_role: role })

export const deleteLink = (link: string) => call('delete_link', { p_link: link })

export async function resetLink(link: string, ownerToken: string) {
  const token = newToken()
  await call('reset_link', { p_link: link, p_hash: await hash(token), p_sealed: await seal(token, ownerToken) })
}

/** Returns the new recovery link's token. The old one and everyone who used it are out. */
export async function resetRecovery(calendar: string, ownerToken: string): Promise<string> {
  const token = newToken()
  const sealed: Record<string, string> = {}
  for (const link of await listLinks(calendar, ownerToken)) {
    if (link.token) sealed[link.id] = await seal(link.token, token)
  }
  await call('reset_owner_link', { p_calendar: calendar, p_hash: await hash(token), p_sealed: sealed })
  return token
}

export interface Invitation {
  calendar: string
  name: string
  role: Role
}

/** What a link leads to, or null if it does not work (any more). */
export const peekLink = (token: string) => call<Invitation | null>('peek_link', { p_token: token })
export const joinLink = (token: string) => call<Invitation | null>('join_link', { p_token: token })
export const leaveCalendar = (calendar: string) => call('leave_calendar', { p_calendar: calendar })
export const deleteCalendar = (calendar: string) => call('delete_calendar', { p_calendar: calendar })
