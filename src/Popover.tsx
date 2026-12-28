import { useLayoutEffect, useRef, type ReactNode } from 'react'

const GAP = 8
const MARGIN = 12

interface Props {
  label: string
  /** CSS selector of the element to sit next to. */
  anchor: string
  align?: 'start' | 'end'
  onDismiss: () => void
  onEscape: () => void
  children: ReactNode
}

/** An event can have a bar in many weeks, some scrolled out of sight: take the first visible one. */
function findAnchor(selector: string) {
  for (const element of document.querySelectorAll(selector)) {
    const rect = element.getBoundingClientRect()
    const view = element.closest('.grid')?.getBoundingClientRect()
    if (!view || (rect.bottom > view.top && rect.top < view.bottom)) return rect
  }
}

/** A native modal dialog placed beside its anchor. The backdrop is the "outside". */
export function Popover({ label, anchor, align = 'start', onDismiss, onEscape, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()

    // The anchor can move while the form changes, so measure it once and stay put.
    const target = findAnchor(anchor)
    let side: 'below' | 'above' | undefined
    const place = () => {
      const { width, height } = dialog.getBoundingClientRect()
      const clamp = (v: number, max: number) => Math.max(MARGIN, Math.min(v, max - MARGIN))
      const x = target ? (align === 'end' ? target.right - width : target.left) : 0
      const below = (target?.bottom ?? 0) + GAP
      const above = (target?.top ?? 0) - GAP - height
      // Chosen once: growing while someone types must not flip it to the other side.
      side ??= below + height + MARGIN <= innerHeight || above < MARGIN ? 'below' : 'above'
      const y = side === 'below' ? below : above
      dialog.style.left = `${clamp(x, innerWidth - width)}px`
      dialog.style.top = `${clamp(y, innerHeight - height)}px`
    }
    const observer = new ResizeObserver(place)
    observer.observe(dialog)
    window.addEventListener('resize', place)
    place()
    return () => {
      window.removeEventListener('resize', place)
      observer.disconnect()
      dialog.close()
    }
  }, [anchor, align])

  return (
    <dialog
      ref={ref}
      className="popover"
      aria-label={label}
      onPointerDown={(e) => e.target === e.currentTarget && onDismiss()}
      onCancel={(e) => {
        // In React this also arrives from a popover opened inside this one.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        onEscape()
      }}
    >
      {children}
    </dialog>
  )
}
