import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarGrid, type GridHandle } from './CalendarGrid'
import { CloudIcon, CloudMenu, LABELS } from './CloudMenu'
import { EventEditor } from './EventEditor'
import { ModeMenu, ShareIcon } from './ModeMenu'
import { Chevron } from './Pick'
import { Settings } from './Settings'
import { ShareMenu } from './ShareMenu'
import { inkFor } from './colors'
import {
  ALL,
  ME,
  canEdit,
  canEditEvent,
  clampDay,
  daysOf,
  deserialize,
  isMine,
  isShared,
  mergeContent,
  mergeFile,
  moveToMode,
  newId,
  paletteColors,
  resolveColor,
  revert,
  sameContent,
  serialize,
  settle,
  takesAll,
  type CalendarData,
  type CalendarEvent,
  type Mode,
} from './data'
import { firstOfMonth, formatDay, monthLabel, monthOf, rangeLabel, today as getToday, type Day } from './dates'
import { insertEvent } from './layout'
import { changes, deleteMode as withoutMode, removeMode } from './merge'
import { canSignIn, finishSignIn, getAccount, hasServer, leaveLink, signOut, watchAccount } from './server'
import { keepBeforeSync, loadView, saveView, visited, type Store } from './storage'
import { ACCOUNT, startSync, type Status } from './sync'

interface Notice {
  text: string
  action?: { label: string; run: () => void }
}

type Change = (data: CalendarData) => CalendarData

/** While looking at a calendar that somebody shared, without having added it. */
export interface Visit {
  /** Adds it to our own modes. Absent if it is our own calendar, seen the way others see it. */
  onAdd?: () => void
  /** Back to our own calendar. */
  onClose: () => void
  /** It is not there any more. */
  onEnd: (text: string) => void
}

function hintFor(visit: Visit, mode: Mode): string {
  if (!visit.onAdd) return 'This is how others see it'
  const days = daysOf(mode)
  return days ? `Shared · ${rangeLabel(days.first, days.last)}` : 'Shared with you'
}

interface Props {
  store: Store
  visit?: Visit
  /** A share link was pasted. */
  onLink?: (token: string) => void
}

export function App({ store, visit, onLink }: Props) {
  const [data, setData] = useState(store.load)
  const [view, setView] = useState(() => {
    const id = visit && visited(data)?.id
    return id ? { current: id, last: id } : loadView()
  })
  const [today, setToday] = useState(getToday)
  const [month, setMonth] = useState(() => monthOf(getToday()))
  const [editor, setEditor] = useState<{ draft: CalendarEvent; original: CalendarEvent | null } | null>(null)
  const [modesOpen, setModesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [cloudOpen, setCloudOpen] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [account, setAccount] = useState(visit || !canSignIn ? null : getAccount)
  const [statuses, setStatuses] = useState<Record<string, Status>>({})

  const grid = useRef<GridHandle>(null)

  // The mode of a view can be gone, deleted here or in another window: fall back to Me.
  const modeById = (id: string) =>
    data.modes.find((m) => m.id === id) ?? data.modes.find((m) => m.id === ME)!
  /** The mode on screen, or null for All. */
  const current = view.current === ALL ? null : modeById(view.current)
  /** Where new events go, and whose palette the footer shows. */
  const last = modeById(view.last)
  const home = current ?? (takesAll(last) ? last : modeById(ME))
  const colors = paletteColors(home)
  const accent = colors[home.activeSlot]!
  const status = current?.sync?.link && statuses[current.sync.id]

  // Our own modes on the server. Signed out, they are only kept here.
  const synced = data.modes.filter((m) => m.sync?.account)
  const unsent = () => synced.reduce((sum, m) => sum + changes(data, m).length, 0)
  function cloudStatus(): Status | null {
    if (visit || (!account && !synced.length)) return null
    if (!account) return { state: 'problem', message: 'You are signed out' }
    const all = [statuses[ACCOUNT] ?? { state: 'busy' as const }, ...synced.flatMap((m) => statuses[m.sync!.id] ?? [])]
    for (const state of ['problem', 'offline', 'busy'] as const) {
      const found = all.find((s) => s.state === state)
      if (found) return found
    }
    return { state: 'ok' }
  }
  const cloud = cloudStatus()

  // An event being edited stays in sight even after picking another mode for it.
  const shownMode = current?.id
  const editedId = editor?.draft.id
  const inView = useCallback(
    (e: CalendarEvent) => !shownMode || e.mode === shownMode || e.id === editedId,
    [shownMode, editedId],
  )

  /** The newest data. State is a render behind, and answers from the server can come at any time. */
  const newest = useRef(data)

  /**
   * The only way data changes. It is saved at once; returns it as it was and as it is now,
   * and what went wrong while saving.
   */
  const commit = useCallback((change: Change) => {
    const from = store.loadIfChanged() ?? newest.current
    const to = change(from)
    newest.current = to
    setData(to)
    const problem = store.save(to)
    if (problem) setNotice({ text: problem })
    return { from, to, problem }
  }, [store])

  useEffect(() => void commit((data) => data), [commit])

  const visiting = !!visit
  useEffect(() => {
    if (!visiting) saveView(view)
  }, [visiting, view])

  useEffect(
    () =>
      store.watch((data) => {
        newest.current = data
        setData(data)
      }),
    [store],
  )

  const accountId = account?.id
  useEffect(() => {
    if (visiting || !canSignIn) return
    return watchAccount(setAccount)
  }, [visiting, accountId])

  // Back from Google.
  useEffect(() => {
    if (visiting) return
    void finishSignIn().then((problem) => {
      if (problem) setNotice({ text: problem })
      else setAccount(getAccount())
    })
  }, [visiting])

  const ending = useRef(visit?.onEnd)
  ending.current = visit?.onEnd

  // Does nothing, and contacts nobody, unless we are signed in or have a mode from a link.
  const sync = useRef<ReturnType<typeof startSync>>(null)
  useEffect(() => {
    if (!hasServer) return
    const running = startSync(
      {
        get: () => newest.current,
        change: commit,
        onStatus: (id, status) =>
          setStatuses(({ [id]: _, ...others }) => (status ? { ...others, [id]: status } : others)),
        onLost: (events) => setNotice(lostNotice(events)),
        onNotice: (text) => {
          if (ending.current && !visited(newest.current)) ending.current(text)
          else setNotice({ text })
        },
        onConnect: () => keepBeforeSync(newest.current),
        onRenamed: (renamed) =>
          setView(({ current, last }) => ({
            current: renamed.get(current) ?? current,
            last: renamed.get(last) ?? last,
          })),
      },
      accountId === undefined ? null : getAccount(),
    )
    sync.current = running
    running.update(newest.current)
    return () => running.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lostNotice only uses commit
  }, [commit, accountId])
  useEffect(() => sync.current?.update(data), [data])

  // Keep the today marker right when the page stays open overnight.
  useEffect(() => {
    const timer = setInterval(() => setToday(getToday()), 30_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 7000)
    return () => clearTimeout(timer)
  }, [notice])

  /** Any later change drops a pending Undo, which would otherwise be about something else. */
  function update(change: Change, notice: Notice | null = null) {
    const done = commit(change)
    if (!done.problem) setNotice(notice)
    return done
  }

  /** Like `update`, with a way back that leaves alone what others changed meanwhile. */
  function updateWithUndo(text: string, change: Change, alsoUndo?: () => void) {
    const { from, to, problem } = commit(change)
    if (problem) return
    const run = () => {
      commit((now) => revert(now, from, to))
      alsoUndo?.()
      setNotice(null)
    }
    setNotice({ text, action: { label: 'Undo', run } })
  }

  /** Deleting wins over editing, but whoever was editing can bring the event back. */
  function lostNotice(events: CalendarEvent[]): Notice {
    const title = events.length === 1 ? `“${events[0]!.title || 'Untitled'}” was` : `${events.length} events were`
    const run = () => {
      commit((data) => {
        const here = new Set(data.events.map((e) => e.id))
        const back = events.filter((e) => !here.has(e.id) && data.modes.some((m) => m.id === e.mode))
        return { ...data, events: back.reduce((all, e) => insertEvent(all, e), data.events) }
      })
      setNotice(null)
    }
    return { text: `${title} deleted in the meantime`, action: { label: 'Restore', run } }
  }

  const patchMode = (id: string, patch: (mode: Mode) => Partial<Mode>): Change => (data) => ({
    ...data,
    modes: data.modes.map((m) => (m.id === id ? { ...m, ...patch(m) } : m)),
  })
  const updateMode = (patch: Partial<Mode>) => update(patchMode(home.id, () => patch))

  function selectMode(id: string) {
    // New events made in All need a mode that takes them, whatever their day.
    const mode = id === ALL ? null : modeById(id)
    setView({ current: id, last: mode && takesAll(mode) ? id : view.last })
    setModesOpen(false)
    const days = mode && daysOf(mode)
    if (days) grid.current!.reveal(days.first, days.last)
  }

  function saveMode({ id, name, color, ...rest }: Mode) {
    if (data.modes.some((m) => m.id === id)) {
      update(patchMode(id, (m) => (isMine(m) ? { name, color } : { color })))
    } else {
      update((data) => ({ ...data, modes: [...data.modes, { id, name, color, ...rest }] }))
      setView({ current: id, last: id })
      setModesOpen(false)
    }
  }

  function deleteMode(mode: Mode, moveTo: string | null) {
    setModesOpen(false)
    updateWithUndo(
      `${mode.name} deleted`,
      (data) => {
        const from = data.modes.find((m) => m.id === mode.id)
        const to = data.modes.find((m) => m.id === moveTo)
        const rest = withoutMode(data, mode.id)
        if (!from || !to) return rest
        const move = (e: CalendarEvent) => settle(moveToMode(e, from, to), from, to)
        return { ...rest, events: data.events.map((e) => (e.mode === mode.id ? move(e) : e)) }
      },
      () => setView(view),
    )
    // Follow the events to where they went, unless something else is on screen.
    const next = moveTo ?? ME
    if (home.id === mode.id) setView({ current: current ? next : ALL, last: next })
  }

  /** Removes a mode that came with a link. */
  function leave(mode: Mode) {
    setModesOpen(false)
    setShareOpen(false)
    // If this does not get through, the calendar is gone from this device all the same.
    leaveLink(mode.sync!.link!.token, mode.sync!.id).catch(() => {})
    updateWithUndo(
      `${mode.name} removed`,
      (data) => removeMode(data, mode.id),
      () => setView(view), // the link it was joined with lets us in again
    )
  }

  async function leaveAccount() {
    setCloudOpen(false)
    await signOut()
    setAccount(null)
    setNotice({ text: 'Signed out. Everything stays on this device.' })
  }

  const draftFor = (start: Day, end: Day): CalendarEvent => ({
    id: newId(),
    mode: home.id,
    title: '',
    start,
    end,
    color: home.activeSlot,
  })

  function addEvent() {
    const day = clampDay(monthOf(today) === month ? today : firstOfMonth(month), daysOf(home))
    grid.current!.reveal(day, day)
    setEditor({ draft: draftFor(day, day), original: null })
  }

  function saveEditor() {
    if (!editor) return
    const { original } = editor
    const { note, ...draft } = editor.draft
    // The mode can be gone by now, and an event must never be left without one.
    const mode = modeById(draft.mode)
    const event: CalendarEvent = { ...draft, mode: mode.id, title: draft.title.trim() }
    if (note?.trim()) event.note = note.trim()
    setEditor(null)

    if (original && !newest.current.events.some((e) => e.id === event.id)) {
      if (!sameContent(event, original)) setNotice(lostNotice([event]))
      return
    }
    const change: Change = (data) => ({
      ...data,
      events: original
        ? data.events.map((e) => {
            if (e.id !== event.id) return e
            // Only what was changed in the editor: the rest may have been changed by others.
            return settle({ ...mergeContent(event, original, e), mode: mode.id }, modeById(e.mode), mode)
          })
        : insertEvent(data.events, event, inView),
    })
    if (!current || mode === current) {
      update(change)
      grid.current!.reveal(event.start, event.end, true)
    } else {
      // It just left the screen, so say where it went.
      updateWithUndo(`${original ? 'Moved' : 'Added'} to ${mode.name}`, change)
    }
  }

  function deleteEvent() {
    if (!editor) return
    const { id } = editor.draft
    updateWithUndo('Event deleted', (data) => ({ ...data, events: data.events.filter((e) => e.id !== id) }))
    setEditor(null)
  }

  async function importFile(file: File) {
    setSettingsOpen(false)
    try {
      const parsed = deserialize(await file.text(), 'file')
      const count = new Set(parsed.data.events.map((e) => e.id)).size
      const skipped = parsed.skipped ? `, ${parsed.skipped} unreadable` : ''
      updateWithUndo(
        `${count} ${count === 1 ? 'event' : 'events'} imported${skipped}`,
        (data) => {
          const merged = mergeFile(data, parsed, home)
          const before = new Set(data.events)
          // Show everything that came in, even if it belongs to other modes.
          if (current && merged.events.some((e) => !before.has(e) && e.mode !== current.id)) {
            setView({ current: ALL, last: home.id })
          }
          return merged
        },
        () => setView(view),
      )
    } catch {
      setNotice({ text: 'That file isn’t a calendar export' })
    }
  }

  function exportFile() {
    const url = URL.createObjectURL(new Blob([serialize(data, 'file')], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `calendar-${formatDay(getToday())}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setSettingsOpen(false)
  }

  // While editing, the grid shows the draft in place of the saved event.
  const events = !editor
    ? data.events
    : !editor.original
      ? insertEvent(data.events, editor.draft, inView)
      : data.events.map((e) => (e.id === editor.draft.id ? editor.draft : e))

  return (
    <main className="calendar">
      <header>
        <h1 aria-live="polite">{monthLabel(month)}</h1>
        {visit ? (
          <div className="text-button mode-button">
            <i className="dot" style={{ background: current?.color }} />
            <span>{current?.name}</span>
          </div>
        ) : (
          <button
            type="button"
            className="text-button mode-button"
            aria-label={`Mode: ${current?.name ?? 'All'}`}
            aria-haspopup="dialog"
            onClick={() => setModesOpen(true)}
          >
            <i className="dot" style={{ background: current?.color }} />
            <span>{current?.name ?? 'All'}</span>
            <Chevron />
          </button>
        )}
        <nav aria-label="Month">
          <button type="button" className="icon-button" aria-label="Previous month" onClick={() => grid.current!.step(-1)}>
            <svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" /></svg>
          </button>
          <button type="button" className="text-button" onClick={() => grid.current!.goToToday()}>
            Today
          </button>
          <button type="button" className="icon-button" aria-label="Next month" onClick={() => grid.current!.step(1)}>
            <svg viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" /></svg>
          </button>
        </nav>
        {!visit && (account || current?.sync?.link) && (
          <button
            type="button"
            className="icon-button share-button"
            aria-label="Share"
            aria-haspopup="dialog"
            title={current ? undefined : 'Choose one mode to share it'}
            disabled={!current}
            data-shared={(current && isShared(current)) || undefined}
            data-behind={(status && status.state !== 'ok') || undefined}
            onClick={() => setShareOpen(true)}
          >
            <ShareIcon />
          </button>
        )}
        {current && !canEdit(current) ? (
          <span className="view-only">View only</span>
        ) : (
          <button
            type="button"
            className="add-button"
            aria-label="+ Event"
            style={{ background: accent, color: inkFor(accent) }}
            onClick={addEvent}
          >
            +<span> Event</span>
          </button>
        )}
      </header>

      <CalendarGrid
        ref={grid}
        month={month}
        today={today}
        events={events}
        inView={inView}
        colorOf={(e) => resolveColor(e.color, paletteColors(modeById(e.mode)))}
        canEdit={(event) => (event ? canEditEvent(event, modeById(event.mode)) : canEdit(home))}
        days={current && daysOf(current)}
        limits={(event) => daysOf(event ? modeById(event.mode) : home)}
        draftFor={draftFor}
        onMonth={setMonth}
        onCreate={(draft) => setEditor({ draft, original: null })}
        onChange={(change) => update((data) => ({ ...data, events: change(data.events) }))}
        onOpen={(event) => setEditor({ draft: event, original: event })}
      />

      <footer>
        <div className="swatches" role="group" aria-label="Color for new events" hidden={!canEdit(home)}>
          {colors.map((color, slot) => (
            <button
              key={slot}
              type="button"
              className="swatch"
              style={{ background: color }}
              title="Color for new events"
              aria-label={`Color ${slot + 1}, ${color}`}
              aria-pressed={home.activeSlot === slot}
              onClick={() => updateMode({ activeSlot: slot })}
            />
          ))}
        </div>
        <div className="notice" role="status">
          {notice?.text ?? (visit && current && hintFor(visit, current))}
          {notice?.action && (
            <button type="button" className="text-button strong" onClick={notice.action.run}>
              {notice.action.label}
            </button>
          )}
          {!notice && visit?.onAdd && (
            <button type="button" className="text-button strong" onClick={visit.onAdd}>
              Add to my modes
            </button>
          )}
        </div>
        {cloud && (
          <button
            type="button"
            className="icon-button cloud-button"
            aria-label={`Cloud sync: ${LABELS[cloud.state]}`}
            aria-haspopup="dialog"
            onClick={() => setCloudOpen(true)}
          >
            <CloudIcon state={cloud.state} />
          </button>
        )}
        {visit ? (
          <button type="button" className="text-button palette-button" onClick={visit.onClose}>
            My calendar
          </button>
        ) : (
          <button type="button" className="text-button palette-button" onClick={() => setSettingsOpen(true)}>
            {current ? (
              `${home.palette} palette`
            ) : (
              // In All, this is the mode that new events go to.
              <>
                <span className="home-name">{home.name}</span> · {home.palette}
              </>
            )}
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M2 5h6m4 0h2M2 11h2m4 0h6" />
              <circle cx="10" cy="5" r="2" />
              <circle cx="6" cy="11" r="2" />
            </svg>
          </button>
        )}
      </footer>

      {editor && (
        <EventEditor
          key={editor.draft.id}
          draft={editor.draft}
          isNew={!editor.original}
          readOnly={!!editor.original && !canEditEvent(editor.original, modeById(editor.original.mode))}
          savedIn={editor.original?.mode ?? current?.id ?? null}
          modes={visit ? data.modes.filter((m) => m === current) : data.modes}
          colors={paletteColors(modeById(editor.draft.mode))}
          onDraft={(draft) => setEditor({ ...editor, draft })}
          onSave={saveEditor}
          onCancel={() => setEditor(null)}
          onDelete={deleteEvent}
        />
      )}
      {modesOpen && (
        <ModeMenu
          modes={data.modes}
          events={data.events}
          current={current?.id ?? ALL}
          template={home}
          colors={colors}
          onSelect={selectMode}
          onSave={saveMode}
          onDelete={deleteMode}
          onLeave={leave}
          onLink={(token) => onLink?.(token)}
          onClose={() => setModesOpen(false)}
        />
      )}
      {shareOpen && current && (
        <ShareMenu
          mode={current}
          status={status}
          unsent={current.sync?.link ? changes(data, current).length : 0}
          suggested={{ first: firstOfMonth(month), last: firstOfMonth(month + 1) - 1 }}
          onLeave={() => leave(current)}
          onClose={() => setShareOpen(false)}
        />
      )}
      {cloudOpen && (
        <CloudMenu
          account={account}
          status={cloud}
          unsent={unsent()}
          onSignOut={leaveAccount}
          onClose={() => setCloudOpen(false)}
        />
      )}
      {settingsOpen && (
        <Settings
          settings={home}
          fixed={!isMine(home)}
          onPalette={(palette) => updateMode({ palette })}
          onCustomColors={(customColors) => updateMode({ customColors })}
          onImport={importFile}
          onExport={exportFile}
          onSync={
            canSignIn && !cloud
              ? () => {
                  setSettingsOpen(false)
                  setCloudOpen(true)
                }
              : undefined
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </main>
  )
}
