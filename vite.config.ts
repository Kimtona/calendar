import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// The build is one self-contained dist/index.html that opens without a server.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
})
