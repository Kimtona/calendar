import { useState } from 'react'
import { Popover } from './Popover'
import { signIn, type Account } from './server'
import type { Status } from './sync'

/** A cloud that says how things stand: up to date, on its way, offline, or something is wrong. */
export const CloudIcon = ({ state }: { state: Status['state'] }) => (
  <svg className="cloud-icon" viewBox="0 0 16 16" data-state={state} aria-hidden>
    <path d="M4.4 12.75a2.9 2.9 0 0 1-.3-5.78 4 4 0 0 1 7.75-.6 3.2 3.2 0 0 1-.2 6.38z" />
    {state === 'ok' && <path d="m6.1 9.6 1.4 1.4 2.5-2.7" />}
    {state === 'offline' && <path d="m2.5 2.5 11 11" />}
  </svg>
)

export const LABELS: Record<Status['state'], string> = {
  ok: 'Up to date',
  busy: 'Syncing…',
  offline: 'Offline',
  problem: 'Not syncing',
}

interface Props {
  account: Account | null
  /** Null when this device has never been synced. */
  status: Status | null
  /** Changes that have not reached the server. */
  unsent: number
  onSignOut: () => void
  onClose: () => void
}

export function CloudMenu({ account, status, unsent, onSignOut, onClose }: Props) {
  const [error, setError] = useState('')
  const waiting = unsent === 1 ? '1 change' : `${unsent} changes`

  function explain() {
    if (!account) {
      return status
        ? 'You are signed out. What you change stays on this device until you sign in again.'
        : 'Keeps your modes the same on all devices where you sign in. They stay private until you share one. For now, only invited Google accounts can use it.'
    }
    if (status?.state === 'problem') return `${status.message}. Everything is still on this device.`
    if (status?.state === 'offline') {
      return unsent ? `Offline. ${waiting} will be sent later.` : 'Offline. Other devices may have something new.'
    }
    return status?.state === 'busy' ? 'Syncing…' : 'Everything is up to date.'
  }

  return (
    <Popover
      label="Cloud sync"
      anchor={status ? '.cloud-button' : '.palette-button'}
      align="end"
      onEscape={onClose}
      onDismiss={onClose}
    >
      <h2>Cloud sync</h2>
      <p role="status">{explain()}</p>
      {account && <p className="account">{account.email}</p>}
      <div className="actions">
        {account ? (
          <button type="button" className="text-button" onClick={onSignOut}>
            Sign out
          </button>
        ) : (
          <button type="button" className="text-button" onClick={onClose}>
            Cancel
          </button>
        )}
        {account ? (
          <button type="button" className="text-button strong" onClick={onClose}>
            Done
          </button>
        ) : (
          <button
            type="button"
            className="text-button strong"
            onClick={() => signIn().catch(() => setError('Couldn’t reach the server. Try again.'))}
          >
            Continue with Google
          </button>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </Popover>
  )
}
