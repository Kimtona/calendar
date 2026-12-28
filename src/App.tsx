import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarGrid, type GridHandle } from './CalendarGrid'
import { CloudIcon, CloudMenu, LABELS } from './CloudMenu'
import { EventEditor } from './EventEditor'
import { ModeMenu, ShareIcon } from './ModeMenu'
import { NewSelection } from './NewSelection'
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
  mapEvents,
  mergeContent,
  mergeFile,
  mergePicks,
  modesOf,
  moveToMode,
  newId,
  paletteColors,
  resolveColor,
  revert,
  sameContent,
  serialize,
  setPicks,
  settle,
  takesAll,
  type CalendarData,
  type CalendarEvent,
  type Mode,
  type Selection,
} from './data'
import { firstOfMonth, formatDay, monthLabel, monthOf, rangeLabel, today as getToday, type Day } from './dates'
import { insertEvent } from './layout'
import { changes, deleteMode as withoutMode, leaveMode, removeMode } from './merge'
import { deleteSelection as withoutSelection, pickedEvents, selectionChanges } from './selections'
import { canSignIn, finishSignIn, getAccount, hasServer, leaveLink, signOut, watchAccount } from './server'
import { keepBeforeSync, loadEventSize, loadView, saveEventSize, saveView, visited, type Store } from './storage'
import { ACCOUNT, SELECTIONS, SEVERAL, startSync, type Status } from './sync'

interface Notice {
  text: string
  action?: { label: string; run: () => void }
}

type Change = (data: CalendarData) => CalendarData

interface Editing {
  /** Stays the same if the event gets another id. */
  key: string
  draft: CalendarEvent
  /** Null for a new event. */
  original: CalendarEvent | null
  /** Ids of the modes it was in at the start, and of those chosen now. */
  before: string[]
  chosen: string[]
}

/** Events being chosen on the calendar. */
interface Picking {
  picks: ReadonlySet<string>
  /** The selection they are for, as it was at the start. Null for a new one. */
  selection: Selection | null
}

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
  const [editor, setEditor] = useState<Editing | null>(null)
  const [modesOpen, setModesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [eventSize, setEventSize] = useState(loadEventSize)
  const [shareOpen, setShareOpen] = useState(false)
  const [cloudOpen, setCloudOpen] = useState(false)
  const [picking, setPicking] = useState<Picking | null>(null)
  const [naming, setNaming] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [account, setAccount] = useState(visit || !canSignIn ? null : getAccount)
  const [statuses, setStatuses] = useState<Record<string, Status>>({})

  const grid = useRef<GridHandle>(null)

  // The mode of a view can be gone, deleted here or in another window: fall back to Me.
  const modeById = (id: string) =>
    data.modes.find((m) => m.id === id) ?? data.modes.find((m) => m.id === ME)!
  /** The selection on screen, if it is one. */
  const selection = data.selections.find((s) => s.id === view.current) ?? null
  /** The mode on screen, or null for All or a selection. */
  const current = view.current === ALL || selection ? null : modeById(view.current)
  const shown = current ?? selection
  /** Where new events go, and whose palette the footer shows. */
  const last = modeById(view.last)
  const home = current ?? (takesAll(last) ? last : modeById(ME))
  const colors = paletteColors(home)
  const accent = colors[home.activeSlot]!
  const status = current?.sync?.link && statuses[current.sync.id]

  // Our own modes on the server. Signed out, they are only kept here.
  const synced = data.modes.filter((m) => m.sync?.account)
  const unsent = () =>
    synced.reduce((sum, m) => sum + changes(data, m).length, 0) +
    data.selections.reduce((sum, s) => sum + (s.sync ? selectionChanges(data, s).length : 0), 0)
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
  const shownMode = shown?.id
  const shownPicks = useMemo(
    () => new Set(shown && pickedEvents(data, shown.picks).map((e) => e.id)),
    [data, shown],
  )
  const editedId = editor?.draft.id
  const inView = useCallback(
    (e: CalendarEvent) =>
      e.id === editedId || !shownMode || e.mode === shownMode || shownPicks.has(e.id),
    [shownMode, shownPicks, editedId],
  )
  const pickedCount = picking && pickedEvents(data, picking.picks).length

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
        onMoved: (ids) => {
          const now = (id: string) => ids.get(id) ?? id
          setEditor(
            (editor) =>
              editor && {
                ...editor,
                draft: { ...editor.draft, id: now(editor.draft.id) },
                original: editor.original && { ...editor.original, id: now(editor.original.id) },
              },
          )
          setPicking(
            (picking) =>
              picking && {
                picks: new Set([...picking.picks].map(now)),
                selection: picking.selection && {
                  ...picking.selection,
                  picks: picking.selection.picks.map(now),
                },
              },
          )
        },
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

  const isPicking = !!picking
  useEffect(() => {
    if (!isPicking) return
    const onKey = (e: KeyboardEvent) => {
      // One that closes a popover is not meant for this.
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) stopPicking.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isPicking])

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
    const mode = id === ALL || data.selections.some((s) => s.id === id) ? null : modeById(id)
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
      (data) => withoutMode(data, mode.id, moveTo),
      () => setView(view),
    )
    // Follow the events to where they went, unless something else is on screen.
    const next = moveTo ?? ME
    if (home.id === mode.id) setView({ current: current ? next : view.current, last: next })
  }

  /** Removes a mode that came with a link. */
  function leave(mode: Mode) {
    setModesOpen(false)
    setShareOpen(false)
    // If this does not get through, the calendar is gone from this device all the same.
    leaveLink(mode.sync!.id).catch(() => {})
    updateWithUndo(
      `${mode.name} removed`,
      (data) => removeMode(data, mode.id),
      () => setView(view), // the link it was joined with lets us in again
    )
  }

  // ---- Choosing events ----

  /** Starts choosing: for a new selection, or to change the one on screen. */
  function startPicking(selection: Selection | null) {
    setPicking({ picks: new Set(selection?.picks), selection })
    setNotice(null)
    // What is not in it yet has to be in sight.
    if (selection) setView({ ...view, current: ALL })
  }

  const stopPicking = useRef(() => {})
  stopPicking.current = () => {
    setPicking(null)
    setNaming(false)
    if (picking?.selection) setView({ ...view, current: picking.selection.id })
  }

  function togglePick(event: CalendarEvent) {
    if (!picking) return
    if (!isMine(modeById(event.mode))) return setNotice({ text: 'Only your own events can be chosen' })
    const picks = new Set(picking.picks)
    if (!picks.delete(event.id)) picks.add(event.id)
    setPicking({ ...picking, picks })
    setNotice(null)
  }

  const patchSelection = (id: string, patch: (selection: Selection) => Partial<Selection>): Change => (data) => ({
    ...data,
    selections: data.selections.map((s) => (s.id === id ? { ...s, ...patch(s) } : s)),
  })

  function addSelection(name: string) {
    if (!picking) return
    const { picks } = picking
    const used = new Set([...data.modes, ...data.selections].map((m) => m.color))
    const color = colors.find((c) => !used.has(c)) ?? colors[data.selections.length % colors.length]!
    const id = newId()
    setPicking(null)
    setNaming(false)
    updateWithUndo(
      `${name} added`,
      (data) => ({
        ...data,
        selections: [...data.selections, { id, name, color, picks: pickedEvents(data, picks).map((e) => e.id) }],
      }),
      () => setView(view),
    )
    setView({ ...view, current: id })
  }

  function savePicks() {
    if (!picking?.selection) return
    const { id, name, picks: before } = picking.selection
    const picks = [...picking.picks]
    stopPicking.current()
    if (picks.length === before.length && before.every((id) => picking.picks.has(id))) return
    // Only what was changed here: it may have been changed on another device too.
    updateWithUndo(`${name} changed`, patchSelection(id, (s) => ({ picks: mergePicks(picks, before, s.picks) })))
  }

  function deleteSelection({ id, name }: Selection) {
    setModesOpen(false)
    updateWithUndo(`${name} deleted`, (data) => withoutSelection(data, id), () => setView(view))
    if (view.current === id) setView({ ...view, current: ALL })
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

  const editNew = (draft: CalendarEvent) =>
    setEditor({ key: draft.id, draft, original: null, before: [], chosen: [draft.mode] })
  function editEvent(event: CalendarEvent) {
    const modes = modesOf(data.modes, event).map((m) => m.id)
    setEditor({ key: event.id, draft: event, original: event, before: modes, chosen: modes })
  }

  function addEvent() {
    const day = clampDay(monthOf(today) === month ? today : firstOfMonth(month), daysOf(home))
    grid.current!.reveal(day, day)
    editNew(draftFor(day, day))
  }

  /** Puts the event being edited into these modes. It belongs to the same one as long as that is among them. */
  function chooseModes(chosen: string[]) {
    if (!editor) return
    const { draft, original } = editor
    const id = [original?.mode, draft.mode].find((id) => id !== undefined && chosen.includes(id)) ?? chosen[0]!
    const moved = id === draft.mode ? draft : moveToMode(draft, modeById(draft.mode), modeById(id))
    setEditor({ ...editor, chosen, draft: moved })
  }

  function saveEditor() {
    if (!editor) return
    const { original, before, chosen } = editor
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
    const others = (ids: string[], home?: string) => ids.filter((id) => id !== home)
    const change: Change = (data) => {
      const placed = setPicks(data, event.id, others(before, original?.mode), others(chosen, mode.id))
      if (!original) return { ...placed, events: insertEvent(data.events, event, inView) }
      return mapEvents(placed, (e) => {
        if (e.id !== event.id) return e
        // Only what was changed in the editor: the rest may have been changed by others, and
        // so may the mode it belongs to.
        const now = modeById(e.mode)
        const to = mode.id === original.mode ? now : mode
        const [mine, before] = [moveToMode(event, mode, to), moveToMode(original, modeById(original.mode), to)]
        return settle(mergeContent(mine, before, moveToMode(e, now, to)), now, to)
      })
    }
    // In a selection it stays, unless it becomes somebody else's.
    if (selection ? isMine(mode) : !current || chosen.includes(current.id)) {
      update(change)
      grid.current!.reveal(event.start, event.end, true)
    } else {
      // It just left the screen, so say where it went.
      const added = chosen.filter((id) => !before.includes(id)).map((id) => modeById(id).name)
      const what = !added.length ? `Removed from ${current!.name}` : `${original ? 'Moved' : 'Added'} to ${added.join(', ')}`
      updateWithUndo(what, change)
    }
  }

  /** Takes the event being edited out of the mode or selection on screen, and nothing else. */
  function removeEvent() {
    if (!editor || !shown) return
    const { id } = editor.draft
    setEditor(null)
    updateWithUndo(
      `Removed from ${shown.name}`,
      selection
        ? patchSelection(selection.id, ({ picks }) => ({ picks: picks.filter((p) => p !== id) }))
        : (data) => leaveMode(data, id, shown.id),
    )
  }

  function deleteEvent() {
    if (!editor) return
    const { id } = editor.draft
    const count = editor.before.length
    setEditor(null)
    updateWithUndo(count > 1 ? `Event deleted from ${count} modes` : 'Event deleted', (data) => ({
      ...data,
      events: data.events.filter((e) => e.id !== id),
    }))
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
          if (shown && merged.events.some((e) => !before.has(e) && e.mode !== shown.id)) {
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

  function pickingHint() {
    if (!picking) return
    const events = pickedCount === 1 ? '1 event' : `${pickedCount} events`
    if (picking.selection) return `${picking.selection.name}: ${events}`
    return pickedCount ? `${events} chosen` : 'Choose the events to share'
  }

  function problemWith(id: string) {
    const status = statuses[id]
    return status?.state === 'problem' ? status.message : undefined
  }

  // While editing, the grid shows the draft in place of the saved event.
  const events = !editor
    ? data.events
    : !editor.original
      ? insertEvent(data.events, editor.draft, inView)
      : data.events.map((e) => (e.id === editor.draft.id ? editor.draft : e))

  return (
    <main className="calendar" data-event-size={eventSize}>
      <header>
        <h1 aria-live="polite">{monthLabel(month)}</h1>
        {visit ? (
          <div className="modes">
            <div className="text-button mode-button">
              <i className="dot" style={{ background: current?.color }} />
              <span>{current?.name}</span>
            </div>
          </div>
        ) : (
          <div className="modes">
            {canSignIn && (
              <button
                type="button"
                className="text-button shared-button"
                aria-pressed={isPicking}
                title="Choose events for a new shared mode"
                onClick={() => (picking ? stopPicking.current() : startPicking(null))}
              >
                Shared
              </button>
            )}
            <button
              type="button"
              className="text-button mode-button"
              aria-label={`Mode: ${shown?.name ?? 'All'}`}
              aria-haspopup="dialog"
              onClick={() => setModesOpen(true)}
            >
              <i className="dot" style={{ background: shown?.color }} />
              <span>{shown?.name ?? 'All'}</span>
              <Chevron />
            </button>
          </div>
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
        {!visit && (account || current?.sync?.link || (selection && canSignIn)) && (
          <button
            type="button"
            className="icon-button share-button"
            aria-label="Share"
            aria-haspopup="dialog"
            title={shown ? undefined : 'Choose one mode to share it'}
            disabled={!shown || isPicking}
            data-shared={(current ? isShared(current) : selection?.sync?.shared) || undefined}
            data-behind={(status && status.state !== 'ok') || undefined}
            onClick={() => setShareOpen(true)}
          >
            <ShareIcon />
          </button>
        )}
        {picking ? (
          <button
            type="button"
            className="add-button"
            data-picking
            style={{ background: accent, color: inkFor(accent) }}
            disabled={!picking.selection && !pickedCount}
            onClick={() => (picking.selection ? savePicks() : setNaming(true))}
          >
            {picking.selection ? 'Done' : 'Add'}
          </button>
        ) : selection ? (
          <button
            type="button"
            className="add-button"
            aria-label="± Event"
            title="Add or remove events"
            style={{ background: accent, color: inkFor(accent) }}
            onClick={() => startPicking(selection)}
          >
            ±<span> Event</span>
          </button>
        ) : current && !canEdit(current) ? (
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
        canEdit={(event) => !picking && (event ? canEditEvent(event, modeById(event.mode)) : !selection && canEdit(home))}
        days={current && daysOf(current)}
        limits={(event) => daysOf(event ? modeById(event.mode) : home)}
        draftFor={draftFor}
        onMonth={setMonth}
        onCreate={editNew}
        onChange={(change) => update((data) => ({ ...data, events: change(data.events) }))}
        onOpen={(event) => (picking ? togglePick(event) : editEvent(event))}
        picked={picking ? (event) => (isMine(modeById(event.mode)) ? picking.picks.has(event.id) : null) : undefined}
      />

      <footer>
        <div
          className="swatches"
          role="group"
          aria-label="Color for new events"
          hidden={!!selection || isPicking || !canEdit(home)}
        >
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
          {notice?.text ?? (visit && current ? hintFor(visit, current) : pickingHint())}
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
          {picking && !notice?.action && (
            <button type="button" className="text-button strong" onClick={() => stopPicking.current()}>
              Cancel
            </button>
          )}
        </div>
        {cloud && !picking && (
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
        ) : picking ? null : (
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
          key={editor.key}
          draft={editor.draft}
          isNew={!editor.original}
          readOnly={!!editor.original && !canEditEvent(editor.original, modeById(editor.original.mode))}
          chosen={editor.chosen}
          expected={editor.original || !current ? editor.before : [current.id]}
          modes={visit ? data.modes.filter((m) => m === current) : data.modes}
          colors={paletteColors(modeById(editor.draft.mode))}
          removeFrom={selection || (current && editor.before.length > 1) ? shown?.name : undefined}
          canDelete={!selection}
          onModes={chooseModes}
          onDraft={(draft) => setEditor({ ...editor, draft })}
          onSave={saveEditor}
          onCancel={() => setEditor(null)}
          onRemove={removeEvent}
          onDelete={deleteEvent}
        />
      )}
      {modesOpen && (
        <ModeMenu
          modes={data.modes}
          events={data.events}
          selections={data.selections}
          current={shown?.id ?? ALL}
          lookOnly={isPicking}
          template={home}
          colors={colors}
          onSelect={selectMode}
          onSave={saveMode}
          onDelete={deleteMode}
          onLeave={leave}
          onSaveSelection={({ id, name, color }) => update(patchSelection(id, () => ({ name, color })))}
          onDeleteSelection={deleteSelection}
          onLink={(token) => onLink?.(token)}
          onClose={() => setModesOpen(false)}
        />
      )}
      {naming && picking && <NewSelection onAdd={addSelection} onClose={() => setNaming(false)} />}
      {shareOpen && shown && (
        <ShareMenu
          mode={shown}
          isSelection={!!selection}
          obstacle={problemWith(selection && !selection.sync ? SELECTIONS : ACCOUNT)}
          warning={current?.picks.length ? problemWith(SEVERAL) : undefined}
          status={status}
          unsent={current?.sync?.link ? changes(data, current).length : 0}
          suggested={{ first: firstOfMonth(month), last: firstOfMonth(month + 1) - 1 }}
          onSignIn={
            account || current
              ? undefined
              : () => {
                  setShareOpen(false)
                  setCloudOpen(true)
                }
          }
          onLeave={() => current && leave(current)}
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
          eventSize={eventSize}
          onEventSize={(size) => {
            setEventSize(size)
            saveEventSize(size)
          }}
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
