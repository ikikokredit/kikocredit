import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { requestsMode } from './src/requests.js'

// `__REQUESTS_MODE__` — дали формуларот „Аплицирај“ се прикажува ('live' / 'test' / 'off').
// Се пресметува од околината при build (src/requests.js → requestsMode), исто како на серверот.
export default defineConfig({
  plugins: [react()],
  define: { __REQUESTS_MODE__: JSON.stringify(requestsMode(process.env)) },
})
