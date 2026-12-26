import { useEffect, useRef, useState } from 'react'
import { Popover } from './Popover'
import type { Role } from './data'
import { joinLink, peekLink, type Invitation } from './server'

interface Props {
  token: string
  /** The role we already have in a calendar, if any. */
  roleIn: (calendar: string) => Role | undefined
  onJoin: (invitation: Invitation) => void
  onClose: () => void
}

const RIGHTS = {
  viewer: 'You can view its events.',
  editor: 'You can view and edit its events.',
  owner: 'This is a recovery link. This device will be able to edit and to manage sharing.',
}

const RANKS: Role[] = ['viewer', 'editor', 'owner']

/** Shows what a link leads to before it is added. */
export function JoinMenu({ token, roleIn, onJoin, onClose }: Props) {
  const [found, setFound] = useState<Invitation | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // Nobody clicked anything to get here, so do not start with a button in focus.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current!.focus(), [])

  const explain = (e: unknown) =>
    setError(e instanceof Error && /^Too many/.test(e.message) ? e.message : 'Couldn’t reach the server. Try again later.')

  useEffect(() => {
    let gone = false
    peekLink(token).then(
      (invitation) => {
        if (gone) return
        if (invitation) setFound(invitation)
        else setError('This link no longer works.')
      },
      (e: unknown) => gone || explain(e),
    )
    return () => {
      gone = true
    }
  }, [token])

  const role = found && roleIn(found.calendar)
  /** The link gives nothing that we do not have already. */
  const known = !!found && !!role && RANKS.indexOf(role) >= RANKS.indexOf(found.role)

  async function join() {
    if (found && known) return onJoin(found)
    setBusy(true)
    try {
      const joined = await joinLink(token)
      if (joined) return onJoin(joined)
      setError('This link no longer works.')
    } catch (e) {
      explain(e)
    }
    setBusy(false)
  }

  return (
    <Popover label="Shared calendar" anchor=".mode-button" align="end" onEscape={onClose} onDismiss={onClose}>
      <h2 ref={heading} tabIndex={-1}>
        {found ? (known ? found.name : `Add ${found.name}?`) : 'Shared calendar'}
      </h2>
      <p role="status">{error || (known ? 'This is already in your modes.' : found ? RIGHTS[found.role] : 'Opening…')}</p>
      <div className="actions">
        <button type="button" className="text-button" onClick={onClose}>
          {error ? 'Close' : 'Cancel'}
        </button>
        {found && !error && (
          <button type="button" className="text-button strong" disabled={busy} onClick={join}>
            {known ? 'Open' : 'Add'}
          </button>
        )}
      </div>
    </Popover>
  )
}
