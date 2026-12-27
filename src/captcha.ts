/** How long the check may take when it needs nothing from the person. */
const PATIENCE = 30_000

export interface Asking {
  /** Ends the check when nobody is waiting for it any more. */
  signal?: AbortSignal
  /** The person has to click something, which is rare. */
  onAsk?: () => void
}

/**
 * Gets a token which tells the server that this is a person. It works once, for five minutes.
 *
 * The check runs in a page of its own, see public/captcha.html: its script reports the address of
 * the page that it is in, and ours can hold a share link.
 */
export function confirmHuman(siteKey: string, { signal, onAsk }: Asking = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    const end = (token?: string) => {
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      signal?.removeEventListener('abort', onAbort)
      frame.remove()
      if (token) resolve(token)
      else reject(new Error('Not confirmed'))
    }
    const onAbort = () => end()
    const onMessage = ({ source, origin, data }: MessageEvent) => {
      if (source !== frame.contentWindow || origin !== location.origin) return
      if (data.asking) {
        clearTimeout(timer) // people take the time they need
        frame.dataset.asking = ''
        onAsk?.()
      } else end(data.token)
    }
    const timer = setTimeout(() => end(), PATIENCE)
    if (signal?.aborted) return end()
    signal?.addEventListener('abort', onAbort)
    window.addEventListener('message', onMessage)

    frame.className = 'captcha'
    frame.title = 'Confirm that you are human'
    frame.src = `captcha.html#${siteKey}`
    // Without a connection there is an error page in it, which says nothing.
    frame.onload = () => frame.contentDocument?.getElementById('widget') || end()
    document.body.append(frame)
  })
}
