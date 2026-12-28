import { useEffect, useMemo, useState } from 'react'
import { App } from './App'
import { ME, newId, readDays, takesAll, type CalendarData, type Mode } from './data'
import { today } from './dates'
import { keepUnsent, removeMode } from './merge'
import { ServerError, hasServer, joinLink, leaveLink, linkFor, tokenIn, type Invitation } from './server'
import { forgetOldVisits, forgetVisit, loadView, personal, saveView, visitStore, visited, type Store } from './storage'

/** The address without a link in it. */
const home = () => location.pathname + location.search

function show(mode: Mode) {
  saveView({ current: mode.id, last: takesAll(mode) ? mode.id : loadView().last })
}

/** The link in the address bar. One that is among our modes already just opens that mode. */
function openedLink(): string | null {
  const token = hasServer ? tokenIn(location.hash) : null
  const known = token && personal.load().modes.find((m) => m.sync?.link?.token === token)
  if (!known) return token
  show(known)
  history.replaceState(null, '', home())
  return null
}

const first = openedLink()
if (hasServer) forgetOldVisits(today())

/** Shows our own calendar, or the one that the address leads to. */
export function Root() {
  // The number makes a new App when something else is to be shown.
  const [at, setAt] = useState({ token: first, visit: 0 })

  useEffect(() => {
    const go = () => setAt(({ visit }) => ({ token: openedLink(), visit: visit + 1 }))
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])

  const close = (replace: boolean) => {
    // The browser's back button returns to the shared calendar, unless it was added or is gone.
    if (replace) history.replaceState(null, '', home())
    else history.pushState(null, '', home())
    setAt(({ visit }) => ({ token: null, visit: visit + 1 }))
  }
  return at.token ? (
    <Visitor key={at.visit} token={at.token} onClose={close} />
  ) : (
    <App key={at.visit} store={personal} onLink={(token) => (location.href = linkFor(token))} />
  )
}

/** A mode for a calendar that nothing has been fetched of yet. */
function begin({ link, calendar, name, color, role, from, to, notes }: Invitation, token: string): Mode {
  const look = { name, color, palette: 'Lavender' as const, customColors: [] }
  return {
    ...look,
    id: newId(),
    picks: [],
    activeSlot: 0,
    sync: {
      id: link,
      role,
      base: { ...look, rev: 0, events: [] },
      link: { token, calendar, days: readDays(from, to), notes },
    },
  }
}

const withSeen = (data: CalendarData): CalendarData => ({
  ...data,
  modes: data.modes.map((m) =>
    m.sync?.link ? { ...m, sync: { ...m.sync, link: { ...m.sync.link, seen: today() } } } : m,
  ),
})

/** Keeps a shared calendar in a place of its own. What has to be rescued from it comes to us. */
function storeFor(token: string): Store {
  const store = visitStore(token)
  return {
    ...store,
    save(data) {
      const saved = personal.load()
      const rescued = data.modes.filter((m) => !m.sync && m.id !== ME && !saved.modes.some((o) => o.id === m.id))
      if (rescued.length) {
        const ids = new Set(rescued.map((m) => m.id))
        personal.save({
          ...saved,
          modes: [...saved.modes, ...rescued],
          events: [...saved.events, ...data.events.filter((e) => ids.has(e.mode))],
        })
      }
      return store.save(data)
    },
  }
}

/** Moves the calendar over to our own modes, with everything that was fetched or changed in it. */
function add(store: Store, token: string) {
  const { modes, events } = store.load()
  const mode = visited({ modes, events, selections: [], removals: {} })
  if (!mode) return
  let data = personal.load()
  // Another link to the same calendar: this one takes its place.
  const old = data.modes.find((m) => m.sync?.link?.calendar === mode.sync!.link!.calendar)
  if (old) {
    data = removeMode(keepUnsent(data, old).data, old.id)
    leaveLink(old.sync!.id).catch(() => {})
  }
  const { seen: _, ...link } = mode.sync!.link!
  const own = events.filter((e) => e.mode === mode.id)
  const taken = new Set(data.events.map((e) => e.id))
  const clash = own.some((e) => taken.has(e.id))
  const added: Mode = {
    ...mode,
    // Ids that are in use here have to be sorted out while fetching, so do that again.
    sync: { ...mode.sync!, link, ...(clash && { base: { ...mode.sync!.base, rev: 0, events: [] } }) },
  }
  const problem = personal.save({
    ...data,
    modes: [...data.modes, added],
    events: clash ? data.events : [...data.events, ...own],
  })
  if (problem) return
  forgetVisit(token)
  show(added)
}

const sentence = (text: string) => `${text}.`.replace('..', '.')

type State = 'opening' | 'asking' | 'open' | { problem: string; again?: boolean }

/** Shows a shared calendar right away. Adding it is up to whoever opened the link. */
function Visitor({ token, onClose }: { token: string; onClose: (replace: boolean) => void }) {
  const store = useMemo(() => storeFor(token), [token])
  const [state, setState] = useState<State>(() => {
    const known = store.load()
    if (!visited(known)) return 'opening'
    store.save(withSeen(known))
    return 'open'
  })

  const opening = state === 'opening' || state === 'asking'
  useEffect(() => {
    if (!opening) return
    const leaving = new AbortController()
    const { signal } = leaving
    joinLink(token, { signal, onAsk: () => setState('asking') }).then(
      (invitation) => {
        if (signal.aborted) return
        if (!invitation) return setState({ problem: 'This link doesn’t work any more.' })
        const data = store.load()
        const next = visited(data) ? data : { ...data, modes: [...data.modes, begin(invitation, token)] }
        const problem = store.save(withSeen(next))
        setState(problem ? { problem } : 'open')
      },
      (error: unknown) => {
        const known = error instanceof ServerError && /^(Too many|Couldn’t confirm)/.test(error.message)
        const problem = known ? sentence(error.message) : 'Couldn’t reach the server.'
        if (!signal.aborted) setState({ problem, again: true })
      },
    )
    return () => leaving.abort()
  }, [opening, store, token])

  if (state !== 'open') {
    const text =
      state === 'opening'
        ? 'Opening the shared calendar…'
        : state === 'asking'
          ? 'Confirm that you are human to open the shared calendar.'
          : state.problem
    return (
      <main className="calendar opening">
        <p role="status">{text}</p>
        {state !== 'opening' && (
          <div>
            {state !== 'asking' && state.again && (
              <button type="button" className="text-button strong" onClick={() => setState('opening')}>
                Try again
              </button>
            )}
            <button type="button" className="text-button" onClick={() => onClose(true)}>
              My calendar
            </button>
          </div>
        )}
      </main>
    )
  }

  const calendar = visited(store.load())?.sync!.link!.calendar
  const { modes, selections } = personal.load()
  const own = [...modes, ...selections].some(({ sync }) => sync?.account && sync.id === calendar)
  return (
    <App
      store={store}
      visit={{
        onAdd: own
          ? undefined
          : () => {
              add(store, token)
              onClose(true)
            },
        onClose: () => onClose(false),
        onEnd: (text) => {
          forgetVisit(token)
          setState({ problem: sentence(text) })
        },
      }}
    />
  )
}
