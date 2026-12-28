import { isMine, mergePicks, newId, type CalendarData, type CalendarEvent, type PickOp, type Picks, type Selection } from './data'
import { parseHex } from './colors'

/**
 * Selections on the server work like modes there (see merge.ts), with two versions of which
 * the difference is still to be sent. But they hold no events, only which ones are chosen.
 */

/** Each says how things should be, so sending one twice does no harm. */
export type SelectionOp = { op: 'set'; name?: string; color?: string } | PickOp

/** The server's answer to sync_selection. */
export interface SelectionState extends Picks {
  shared: boolean
}

/** The chosen events, in display order. Only our own can be: others' are theirs to share. */
export function pickedEvents(data: CalendarData, picks: Iterable<string>): CalendarEvent[] {
  const ids = new Set(picks)
  const own = new Set(data.modes.filter(isMine).map((m) => m.id))
  return data.events.filter((e) => ids.has(e.id) && own.has(e.mode))
}

/** Finds what became of an event that was moved here, which the server does not know yet. */
function currentIds(data: CalendarData): (id: string) => string {
  const moved = new Map(data.events.flatMap((e) => e.from?.past.map(({ id }) => [id, e.id] as const) ?? []))
  return (id) => moved.get(id) ?? id
}

/** `mergePicks` for what the server answers, which can have an event under an id it had before. */
export function mergeAnswer(data: CalendarData, mine: string[], sent: string[], theirs: string[]): string[] {
  return [...new Set(mergePicks(mine, sent, theirs).map(currentIds(data)))]
}

/** What it takes to get from the events that were in a mode or selection before to those in it now. */
export function pickChanges(
  data: CalendarData,
  account: string,
  before: string[],
  picks: string[],
  calendar?: string,
): PickOp[] {
  // When an event is moved, the server sees to it that it stays wherever else it was.
  const current = currentIds(data)
  const now = new Set(picks.map(current))
  const ops: PickOp[] = before.filter((id) => !now.has(current(id))).map((id) => ({ op: 'unpick', id }))
  const known = new Set(before.map(current))
  const added = picks.filter((id) => !known.has(current(id)))
  if (!added.length) return ops
  const calendars = new Map(data.modes.flatMap((m) => (m.sync?.account === account ? [[m.id, m.sync.id]] : [])))
  // An event that is not here, or not on the server, cannot be sent. It may be some day.
  for (const { id, mode, from } of pickedEvents(data, added)) {
    const home = calendars.get(mode)
    // As long as it belongs to this calendar on the server, it cannot be put into it as well.
    const isLeaving = calendar && from?.past.some((p) => p.calendar === calendar)
    if (home && !isLeaving) ops.push({ op: 'pick', id, calendar: home })
  }
  return ops
}

/** Which events are in it once these changes have arrived. */
export function withPicks(before: string[], ops: { op: string; id?: string }[]): string[] {
  const picks = new Set(before)
  for (const { op, id } of ops) {
    if (op === 'pick') picks.add(id!)
    else if (op === 'unpick') picks.delete(id!)
  }
  return [...picks]
}

/** Everything that was changed here and has not reached the server. */
export function selectionChanges(data: CalendarData, { name, color, picks, sync }: Selection): SelectionOp[] {
  const { account, base } = sync!
  const ops: SelectionOp[] = []
  if (name !== base.name || color !== base.color) {
    ops.push({ op: 'set', ...(name !== base.name && { name }), ...(color !== base.color && { color }) })
  }
  return [...ops, ...pickChanges(data, account, base.picks, picks)]
}

/** What the base becomes if these changes arrive and nobody else changes anything. */
function withOps(base: Picks, ops: SelectionOp[]): Picks {
  let { name, color } = base
  for (const op of ops) if (op.op === 'set') ({ name = name, color = color } = op)
  return { ...base, name, color, picks: withPicks(base.picks, ops) }
}

const patch = (data: CalendarData, id: string, change: (selection: Selection) => Selection): CalendarData => ({
  ...data,
  selections: data.selections.map((s) => (s.sync?.id === id ? change(s) : s)),
})

const readState = (state: SelectionState): Picks => ({
  rev: state.rev,
  name: state.name,
  color: parseHex(state.color) ?? '',
  picks: state.picks,
})

/** Takes in the server's answer. What was changed here since `ops` were sent stays. */
export function integrateSelection(data: CalendarData, id: string, ops: SelectionOp[], state: SelectionState) {
  const base = readState(state)
  return patch(data, id, (s) => {
    // Overtaken by a later answer, which had all of this in it.
    if (base.rev < s.sync!.base.rev) return s
    const sent = withOps(s.sync!.base, ops)
    return {
      ...s,
      name: s.name === sent.name ? base.name : s.name,
      color: s.color === sent.color ? base.color : s.color,
      picks: mergeAnswer(data, s.picks, sent.picks, base.picks),
      sync: { ...s.sync!, base, shared: state.shared },
    }
  })
}

/** Takes over a selection from the server that this device does not know, or not as connected. */
export function connectSelection(data: CalendarData, account: string, id: string, key: string, state: SelectionState) {
  // Another window, or another turn of this one, was faster.
  if (data.selections.some((s) => s.sync?.id === id) || data.removals[id] !== undefined) return data
  const base = readState(state)
  const { name, color, picks } = base
  const local = data.selections.find((s) => s.id === key)
  const sync = { id, account, shared: state.shared, base }
  if (local && !local.sync) {
    // The same one, from before this device was connected.
    const both = { ...local, name, color, picks: [...new Set([...picks, ...local.picks])], sync }
    return { ...data, selections: data.selections.map((s) => (s === local ? both : s)) }
  }
  return { ...data, selections: [...data.selections, { id: local ? newId() : key, name, color, picks, sync }] }
}

/** What it takes to put a selection on the server, and to connect it once that has worked. */
export function uploadSelection(data: CalendarData, { id: key, name, color, picks }: Selection, account: string, id: string) {
  const base: Picks = { rev: 1, name, color, picks: [] }
  const ops = selectionChanges(data, { id: key, name, color, picks, sync: { id, account, base } })
  return {
    ops,
    done: (data: CalendarData, rev: number): CalendarData => ({
      ...data,
      selections: data.selections.map((s) =>
        s.id === key && !s.sync ? { ...s, sync: { id, account, base: { ...withOps(base, ops), rev } } } : s,
      ),
    }),
  }
}

/** Deletes a selection from the server and all devices too. Its events stay where they are. */
export function deleteSelection(data: CalendarData, id: string): CalendarData {
  const sync = data.selections.find((s) => s.id === id)?.sync
  return {
    ...data,
    selections: data.selections.filter((s) => s.id !== id),
    ...(sync && { removals: { ...data.removals, [sync.id]: true } }),
  }
}

