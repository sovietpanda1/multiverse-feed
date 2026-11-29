import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';

// Cross-origin isolation is REQUIRED for SharedArrayBuffer / shared WASM memory.
// Without it the app still runs, in "local bus" mode (worker → main copy on prefetch).
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const proxy = {
  // Local LLM backends (Z-axis compiler). Same-origin proxy keeps COEP happy.
  '/llm/ollama': {
    target: process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/llm\/ollama/, ''),
  },
  '/llm/llamacpp': {
    target: process.env.LLAMACPP_URL ?? 'http://127.0.0.1:8080',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/llm\/llamacpp/, ''),
  },
  // Central Multiverse State Ledger (server/ledger-server.mjs)
  '/api': { target: process.env.LEDGER_URL ?? 'http://127.0.0.1:8787', changeOrigin: true },
  // live multiplayer rooms (WebSocket)
  '/ws': { target: (process.env.LEDGER_URL ?? 'http://127.0.0.1:8787').replace(/^http/, 'ws'), ws: true },
};

// `npm run mobile` → HTTPS on the LAN. A phone only gets `crossOriginIsolated`
// (→ SharedArrayBuffer) in a secure context; plain http://192.168.x.x would fall
// back to the local-bus mode. Gemma/Ollama keep running on the computer and are
// reached through this same-origin proxy.
export default defineConfig(({ mode }) => ({
  plugins: mode === 'mobile' ? [basicSsl()] : [],
  server: { host: true, headers: isolation, proxy },
  preview: { host: true, headers: isolation, proxy },
  worker: { format: 'es' },
  build: { target: 'es2022', rollupOptions: { input: { main: 'index.html', lab: 'lab.html' } } },
}));
