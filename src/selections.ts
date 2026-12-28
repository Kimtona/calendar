import { mergePicks, newId, type CalendarData, type CalendarEvent, type Picks, type Selection } from './data'
import { parseHex } from './colors'

/**
 * Selections on the server work like modes there (see merge.ts), with two versions of which
 * the difference is still to be sent. But they hold no events, only which ones are chosen.
 */

/** Each says how things should be, so sending one twice does no harm. */
export type SelectionOp =
  | { op: 'set'; name?: string; color?: string }
  | { op: 'pick'; id: string; calendar: string }
  | { op: 'unpick'; id: string }

/** The server's answer to sync_selection. */
export interface SelectionState extends Picks {
  shared: boolean
}

/** The chosen events, in display order. Only our own can be: others' are theirs to share. */
export function pickedEvents(data: CalendarData, picks: Iterable<string>): CalendarEvent[] {
  const ids = new Set(picks)
  const own = new Set(data.modes.filter((m) => !m.sync?.link).map((m) => m.id))
  return data.events.filter((e) => ids.has(e.id) && own.has(e.mode))
}

/** Everything that was changed here and has not reached the server. */
export function selectionChanges(data: CalendarData, { name, color, picks, sync }: Selection): SelectionOp[] {
  const { account, base } = sync!
  const ops: SelectionOp[] = []
  if (name !== base.name || color !== base.color) {
    ops.push({ op: 'set', ...(name !== base.name && { name }), ...(color !== base.color && { color }) })
  }
  const now = new Set(picks)
  for (const id of base.picks) if (!now.has(id)) ops.push({ op: 'unpick', id })
  const before = new Set(base.picks)
  const added = picks.filter((id) => !before.has(id))
  if (!added.length) return ops
  const calendars = new Map(data.modes.flatMap((m) => (m.sync?.account === account ? [[m.id, m.sync.id]] : [])))
  // An event that is not here, or not on the server, cannot be sent. It may be some day.
  for (const { id, mode } of pickedEvents(data, added)) {
    const calendar = calendars.get(mode)
    if (calendar) ops.push({ op: 'pick', id, calendar })
  }
  return ops
}

/** What the base becomes if these changes arrive and nobody else changes anything. */
function withOps(base: Picks, ops: SelectionOp[]): Picks {
  let { name, color } = base
  const picks = new Set(base.picks)
  for (const op of ops) {
    if (op.op === 'pick') picks.add(op.id)
    else if (op.op === 'unpick') picks.delete(op.id)
    else ({ name = name, color = color } = op)
  }
  return { ...base, name, color, picks: [...picks] }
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
      picks: mergePicks(s.picks, sent.picks, base.picks),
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

