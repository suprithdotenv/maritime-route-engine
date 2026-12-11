import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // The backend serves /api/v1/* (and the legacy routes under /api/*), so requests are forwarded
  // unchanged — no path rewrite. Override the target with VITE_PROXY_TARGET if :8000 is taken.
  const target = env.VITE_PROXY_TARGET || 'http://localhost:8000'
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 3000,
      proxy: {
        '/api': { target, changeOrigin: true },
        // OpenAPI docs served by the backend (linked from the navbar)
        '/docs': { target, changeOrigin: true },
        '/openapi.json': { target, changeOrigin: true },
      },
    },
  }
})
