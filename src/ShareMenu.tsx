import { useCallback, useEffect, useRef, useState } from 'react'
import { Pick } from './Pick'
import { Popover } from './Popover'
import type { Days, Joined, Role } from './data'
import { formatDay, parseDay, rangeLabel } from './dates'
import {
  createLink,
  deleteLink,
  linkFor,
  listLinks,
  resetLink,
  updateLink,
  type Link,
  type LinkOptions,
} from './server'
import type { Status } from './sync'

const LABELS = { viewer: 'Can view', editor: 'Can edit' }
const UNREACHABLE = 'Couldn’t reach the server. Try again.'

interface Props {
  /** A mode or a selection. */
  mode: { name: string; sync?: { id: string; role?: Role; link?: Joined } }
  /** Its events are chosen ones, so its links can only be used to look at them. */
  isSelection: boolean
  /** Why it cannot be shared at the moment. */
  obstacle?: string
  /** Why others do not see everything that is in it. */
  warning?: string
  /** Not signed in: leads to where that can be done. */
  onSignIn?: () => void
  status: Status | undefined
  /** Changes that have not reached the server. */
  unsent: number
  /** Suggested when somebody wants to share only some days. */
  suggested: Days
  onLeave: () => void
  onClose: () => void
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<string | null>(null)
  return (
    <button
      type="button"
      className="text-button strong"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone('Copied')
        } catch {
          setDone('Couldn’t copy')
        }
      }}
    >
      {done ?? label}
    </button>
  )
}

const rights = ({ role, notes }: LinkOptions) => LABELS[role] + (notes ? ' · with notes' : '')
const dates = ({ days }: LinkOptions) => (days ? rangeLabel(days.first, days.last) : 'All dates')

/** What a link allows, for a new one or one that is there already. */
function LinkForm(props: {
  initial: LinkOptions
  suggested: Days
  busy: boolean
  viewOnly: boolean
  /** Whether something was changed that can be saved. */
  onChange: (link: LinkOptions | null) => void
}) {
  const { initial, suggested, busy, viewOnly, onChange } = props
  const [role, setRole] = useState(initial.role)
  const [custom, setCustom] = useState(!!initial.days)
  const [from, setFrom] = useState(formatDay((initial.days ?? suggested).first))
  const [to, setTo] = useState(formatDay((initial.days ?? suggested).last))
  const [notes, setNotes] = useState(initial.notes)

  const first = parseDay(from)
  const last = parseDay(to)
  const valid = !custom || (first !== null && last !== null && first <= last)
  const latest = useRef(onChange)
  latest.current = onChange
  useEffect(() => {
    latest.current(valid ? { role, days: custom ? { first: first!, last: last! } : null, notes } : null)
  }, [valid, role, custom, first, last, notes])

  return (
    <fieldset className="rows" disabled={busy}>
      {!viewOnly && (
        <label className="row">
          <span>Permission</span>
          <Pick
            label="Permission"
            value={role}
            options={[
              { value: 'viewer', label: LABELS.viewer },
              { value: 'editor', label: LABELS.editor },
            ]}
            onChange={(value) => setRole(value as Link['role'])}
          />
        </label>
      )}
      <label className="row">
        <span>Date range</span>
        <Pick
          label="Date range"
          value={custom ? 'custom' : 'all'}
          options={[
            { value: 'all', label: 'All dates' },
            { value: 'custom', label: 'Custom date range' },
          ]}
          onChange={(value) => setCustom(value === 'custom')}
        />
      </label>
      {custom && (
        <>
          <label className="row">
            <span>From</span>
            <input type="date" value={from} max="9999-12-31" onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="row">
            <span>To</span>
            <input
              type="date"
              value={to}
              min={from}
              max="9999-12-31"
              aria-invalid={!valid}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </>
      )}
      <label className="row">
        <span>Include event notes</span>
        <input type="checkbox" className="switch" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
      </label>
    </fieldset>
  )
}

export function ShareMenu(props: Props) {
  const { mode, isSelection, obstacle, warning, status, unsent, suggested, onSignIn, onLeave, onClose } = props
  /** The link on screen, 'new' for one that is not made yet, or null for the list. */
  const [page, setPage] = useState<Link | 'new' | null>(null)
  const [draft, setDraft] = useState<LinkOptions | null>(null)
  const [links, setLinks] = useState<Link[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const joined = mode.sync?.link
  const calendar = joined ? undefined : mode.sync?.id

  const requests = useRef(0)
  const refresh = useCallback(async (calendar: string) => {
    const request = ++requests.current
    const links = await listLinks(calendar)
    // An older answer can come in last.
    if (request === requests.current) setLinks(links)
  }, [])

  useEffect(() => {
    if (calendar) refresh(calendar).catch(() => setError(UNREACHABLE))
  }, [calendar, refresh])

  /** Runs one request at a time, shows what went wrong, and returns to the list if nothing did. */
  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await task()
      await refresh(calendar!)
      setPage(null)
    } catch (e) {
      const known = e instanceof Error && (/^Too many/.test(e.message) || ('offline' in e && !e.offline))
      setError(known ? e.message : UNREACHABLE)
    }
    setBusy(false)
  }

  function statusText() {
    if (status?.state === 'problem') return `${status.message}. Some changes are only on this device.`
    if (status?.state === 'offline') {
      return unsent
        ? `Offline. ${unsent === 1 ? '1 change' : `${unsent} changes`} will be sent later.`
        : 'Offline. What you see may be out of date.'
    }
    return ''
  }

  function renderPage() {
    if (joined) {
      return (
        <div>
          <h2>{mode.name}</h2>
          <p>
            Shared with you. You can {mode.sync!.role === 'editor' ? 'view and edit' : 'view'} its events
            {joined.days && ` from ${rangeLabel(joined.days.first, joined.days.last)}`}
            {!joined.notes && ', without their notes'}.
          </p>
          {statusText() && <p>{statusText()}</p>}
          <div className="actions">
            <button type="button" className="text-button" onClick={onLeave}>
              Leave
            </button>
            <button type="button" className="text-button strong" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      )
    }

    if (page === 'new') {
      return (
        <div>
          <h2>New link</h2>
          <LinkForm
            initial={{ role: 'viewer', days: null, notes: false }}
            suggested={suggested}
            busy={busy}
            viewOnly={isSelection}
            onChange={setDraft}
          />
          <div className="actions">
            <button type="button" className="text-button" onClick={() => setPage(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="text-button strong"
              disabled={busy || !draft}
              onClick={() => run(() => createLink(calendar!, draft!))}
            >
              Create link
            </button>
          </div>
        </div>
      )
    }

    if (page) {
      return (
        <div>
          <h2>Link</h2>
          <LinkForm
            key={page.id}
            initial={page}
            suggested={suggested}
            busy={busy}
            viewOnly={isSelection}
            onChange={setDraft}
          />
          <p className="lined">
            {page.people === 0
              ? 'Nobody has opened this link yet.'
              : `Opened in ${page.people === 1 ? '1 browser' : `${page.people} browsers`}.`}{' '}
            Changes apply to everyone who has it. Turning it off or resetting it ends their access.
          </p>
          <div className="actions">
            <button type="button" className="text-button" disabled={busy} onClick={() => run(() => deleteLink(page.id))}>
              Turn off
            </button>
            <button type="button" className="text-button" disabled={busy} onClick={() => run(() => resetLink(page.id))}>
              Reset link
            </button>
            <button
              type="button"
              className="text-button strong"
              disabled={busy || !draft}
              onClick={() => run(() => updateLink(page.id, draft!))}
            >
              Done
            </button>
          </div>
        </div>
      )
    }

    if (onSignIn) {
      return (
        <div>
          <h2>Share {mode.name}</h2>
          <p>Links need cloud sync. Only you have to sign in, not the people you share with.</p>
          <div className="actions">
            <button type="button" className="text-button" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="text-button strong" onClick={onSignIn}>
              Cloud sync
            </button>
          </div>
        </div>
      )
    }

    return (
      <div>
        <h2>Share {mode.name}</h2>
        <p>
          {!calendar
            ? obstacle
              ? `${obstacle}.`
              : 'This mode has to be synced before it can be shared. That usually takes a moment.'
            : links?.length
              ? 'Links work until you turn them off, whatever dates they show.'
              : links
                ? isSelection
                  ? 'Only you can see this mode. Whoever gets a link sees the events in it and no others, without signing in.'
                  : 'Only you can see this mode. Whoever gets a link sees what you choose, without signing in.'
                : 'Loading…'}
        </p>
        {calendar && warning && <p>{warning}.</p>}
        {!!links?.length && (
          <div className="rows">
            {links.map((link) => (
              <div key={link.id} className="row link-row">
                <span>
                  {rights(link)}
                  <small>{dates(link)}</small>
                </span>
                <CopyButton key={link.token} text={linkFor(link.token)} label="Copy" />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Change this link: ${rights(link)}, ${dates(link)}`}
                  onClick={() => setPage(link)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden>
                    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="actions">
          <button type="button" className="text-button" disabled={!links} onClick={() => setPage('new')}>
            + New link
          </button>
        </div>
      </div>
    )
  }

  const back = () => {
    setError('')
    if (page) setPage(null)
    else onClose()
  }
  return (
    <Popover label="Share" anchor=".share-button" align="end" onEscape={back} onDismiss={onClose}>
      <div className="share" aria-busy={busy}>
        {renderPage()}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Popover>
  )
}
