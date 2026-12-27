import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// All of this is public: it ends up in the page. Without it the app has no sync and no sharing.
const { env } = process
const { url, publishableKey, turnstileSiteKey }: Record<string, string> = env.CALENDAR_SERVER_URL
  ? {
      url: env.CALENDAR_SERVER_URL,
      publishableKey: env.CALENDAR_SERVER_KEY ?? '',
      turnstileSiteKey: env.CALENDAR_SITE_KEY ?? '',
    }
  : JSON.parse(readFileSync(new URL('./server.json', import.meta.url), 'utf8'))
// Anything else could be a secret key, which must not get into the page.
if (publishableKey && !publishableKey.startsWith('sb_publishable_')) {
  throw new Error('server.json must hold the publishable key (sb_publishable_…) and no other key')
}
if (turnstileSiteKey && turnstileSiteKey.length !== 24) {
  throw new Error('server.json must hold the site key of Turnstile (24 characters), not the secret key')
}

/** The page may connect to this server and to nothing else. Turnstile gets a page of its own. */
const allowServer: Plugin = {
  name: 'allow-server',
  transformIndexHtml: (html) =>
    url
      ? html.replace(
          "connect-src 'self'",
          `connect-src 'self' ${url} ${url.replace(/^http/, 'ws')}${turnstileSiteKey ? "; frame-src 'self'" : ''}`,
        )
      : html,
}

// The build is one self-contained dist/index.html that opens without a server.
export default defineConfig({
  plugins: [react(), allowServer, viteSingleFile()],
  define: { __SERVER__: JSON.stringify({ url, key: publishableKey, siteKey: turnstileSiteKey ?? '' }) },
})
