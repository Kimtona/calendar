import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// Both values are public: they end up in the page. Without them the app has no sync and no sharing.
const file = JSON.parse(readFileSync(new URL('./server.json', import.meta.url), 'utf8'))
const url: string = process.env.CALENDAR_SERVER_URL ?? file.url
const key: string = process.env.CALENDAR_SERVER_KEY ?? file.publishableKey
if (key && !key.startsWith('sb_publishable_')) {
  // Anything else could be a secret key, which gives full access to the database.
  throw new Error('server.json must hold the publishable key (sb_publishable_…) and no other key')
}

/** The page may connect to this server and to nothing else. */
const allowServer: Plugin = {
  name: 'allow-server',
  transformIndexHtml: (html) =>
    url ? html.replace("connect-src 'self'", `connect-src 'self' ${url} ${url.replace(/^http/, 'ws')}`) : html,
}

// The build is one self-contained dist/index.html that opens without a server.
export default defineConfig({
  plugins: [react(), allowServer, viteSingleFile()],
  define: { __SERVER__: JSON.stringify({ url, key }) },
})
