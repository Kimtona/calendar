import { useCallback, useEffect, useRef, useState } from 'react'
import { Pick } from './Pick'
import { Popover } from './Popover'
import type { Mode } from './data'
import {
  createLink,
  deleteLink,
  linkFor,
  listLinks,
  resetLink,
  resetRecovery,
  setLinkRole,
  type Link,
} from './server'
import type { Status } from './sync'

const LABELS = { viewer: 'Can view', editor: 'Can edit' }

interface Props {
  mode: Mode
  status: Status | undefined
  /** Changes that have not reached the server. */
  unsent: number
  /** Puts the mode on the server. Until this is called, nothing of it has been sent. */
  onStart: () => Promise<{ calendar: string; token: string }>
  onStop: () => Promise<void>
  onLeave: () => void
  onRecovery: (patch: { token?: string; saved: boolean }) => void
  onClose: () => void
}

type Page = 'main' | 'stop' | 'recovery' | { link: string }

function CopyButton({ text, label, onCopied }: { text: string; label: string; onCopied?: () => void }) {
  const [done, setDone] = useState<string | null>(null)
  return (
    <button
      type="button"
      className="text-button strong"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone('Copied')
          onCopied?.()
        } catch {
          setDone('Couldn’t copy')
        }
      }}
    >
      {done ?? label}
    </button>
  )
}

export function ShareMenu({ mode, status, unsent, onStart, onStop, onLeave, onRecovery, onClose }: Props) {
  const [page, setPage] = useState<Page>('main')
  const [links, setLinks] = useState<Link[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const { share } = mode
  const owns = share?.role === 'owner'
  const calendar = share?.id
  const token = share?.token

  /** Runs one request at a time and shows what went wrong. */
  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (e) {
      const offline = !(e instanceof Error) || !('offline' in e) || e.offline
      const known = e instanceof Error && /^Too many/.test(e.message)
      setError(offline && !known ? 'Couldn’t reach the server. Try again.' : (e as Error).message)
    }
    setBusy(false)
  }

  const requests = useRef(0)
  const refresh = useCallback(async (calendar: string, token: string) => {
    const request = ++requests.current
    const links = await listLinks(calendar, token)
    // An older answer can come in last.
    if (request === requests.current) setLinks(links)
  }, [])

  useEffect(() => {
    if (!owns || !calendar || !token) return
    refresh(calendar, token).catch(() => setError('Couldn’t reach the server. Try again.'))
  }, [owns, calendar, token, refresh])

  const create = (role: Link['role']) =>
    run(async () => {
      const at = share ? { calendar: share.id, token: share.token } : await onStart()
      await createLink(at.calendar, at.token, role)
      await refresh(at.calendar, at.token)
    })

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
    if (share && !owns) {
      return (
        <div>
          <h2>{mode.name}</h2>
          <p>
            Shared with you. {share.role === 'editor' ? 'You can edit its events.' : 'You can view its events.'}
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

    if (page === 'stop') {
      return (
        <div>
          <h2>Stop sharing {mode.name}?</h2>
          <p>Everyone else loses access and it is deleted from the server. Your events stay on this device.</p>
          <div className="actions">
            <button type="button" className="text-button" onClick={() => setPage('main')}>
              Cancel
            </button>
            <button type="button" className="text-button strong" disabled={busy} onClick={() => run(onStop)}>
              Stop sharing
            </button>
          </div>
        </div>
      )
    }

    if (page === 'recovery' && share) {
      return (
        <div>
          <h2>Recovery link</h2>
          <p>
            Opens {mode.name} as its owner, on another device or after this browser’s data is cleared. Keep it to
            yourself. Resetting it signs out your other devices.
          </p>
          <div className="actions">
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => run(async () => onRecovery({ token: await resetRecovery(share.id, share.token), saved: false }))}
            >
              Reset
            </button>
            <CopyButton
              key={share.token}
              text={linkFor(share.token)}
              label="Copy recovery link"
              onCopied={() => onRecovery({ saved: true })}
            />
          </div>
        </div>
      )
    }

    const link = typeof page === 'object' && links?.find((l) => l.id === page.link)
    if (link && share) {
      const change = (task: () => Promise<unknown>) =>
        run(async () => {
          await task()
          await refresh(share.id, share.token)
          setPage('main')
        })
      return (
        <div>
          <h2>{LABELS[link.role]} link</h2>
          <div className="rows">
            <label className="row">
              <span>Permission</span>
              <Pick
                label="Permission"
                value={link.role}
                options={[
                  { value: 'viewer', label: LABELS.viewer },
                  { value: 'editor', label: LABELS.editor },
                ]}
                onChange={(role) => change(() => setLinkRole(link.id, role as Link['role']))}
              />
            </label>
          </div>
          <p className="lined">Turning off or resetting this link removes everyone who joined with it.</p>
          <div className="actions">
            <button type="button" className="text-button" disabled={busy} onClick={() => change(() => deleteLink(link.id))}>
              Turn off
            </button>
            <button
              type="button"
              className="text-button strong"
              disabled={busy}
              onClick={() => change(() => resetLink(link.id, share.token))}
            >
              Reset link
            </button>
          </div>
        </div>
      )
    }

    const known = share ? links : []
    const rows = (['viewer', 'editor'] as const).flatMap((role): { role: Link['role']; link?: Link }[] => {
      const some = known?.filter((l) => l.role === role) ?? []
      return some.length ? some.map((link) => ({ role, link })) : [{ role }]
    })
    return (
      <div>
        <h2>Share {mode.name}</h2>
        <p>
          {statusText() ||
            (share && !share.saved
              ? 'Save the recovery link too. Without it, you can’t manage sharing once this browser’s data is gone.'
              : 'Anyone with a link can open this mode and its notes. Your other modes stay on this device.')}
        </p>
        <div className="rows" aria-busy={busy}>
          {rows.map(({ role, link }) =>
            link ? (
              <div key={link.id} className="row link-row">
                <span>{LABELS[role]}</span>
                <small>{link.people > 0 && `${link.people} joined`}</small>
                {link.token && <CopyButton key={link.token} text={linkFor(link.token)} label="Copy link" />}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Manage the ${LABELS[role]} link`}
                  onClick={() => setPage({ link: link.id })}
                >
                  <svg viewBox="0 0 16 16" aria-hidden>
                    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
                  </svg>
                </button>
              </div>
            ) : (
              <div key={role} className="row link-row">
                <span>{LABELS[role]}</span>
                <button
                  type="button"
                  className="text-button strong"
                  aria-label={`Create a ${LABELS[role]} link`}
                  disabled={busy || !known}
                  onClick={() => create(role)}
                >
                  Create link
                </button>
              </div>
            ),
          )}
        </div>
        {share && (
          <div className="actions">
            <button type="button" className="text-button" onClick={() => setPage('stop')}>
              Stop sharing
            </button>
            <button type="button" className="text-button" data-unsaved={!share.saved || undefined} onClick={() => setPage('recovery')}>
              Recovery link
            </button>
          </div>
        )}
      </div>
    )
  }

  const back = () => {
    setError('')
    if (page === 'main') onClose()
    else setPage('main')
  }
  return (
    <Popover label="Share" anchor=".share-button" align="end" onEscape={back} onDismiss={onClose}>
      <div className="share">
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
