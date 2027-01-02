import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // The backend serves /api/v1/* (and the legacy routes under /api/*), so requests are forwarded
  // unchanged — no path rewrite. Override the target with VITE_PROXY_TARGET if :8000 is taken.
  const target = env.VITE_PROXY_TARGET || 'http://localhost:8000'
  // The operations workspace calls the platform backend under /api/platform (must precede the /api rule).
  const platform = env.VITE_PLATFORM_PROXY_TARGET || 'http://localhost:8081'
  return {
    plugins: [react(), tailwindcss()],
    build: {
      // MapLibre GL is ~1 MB minified (270 kB gzipped). It is only loaded lazily, by the globe and the planner.
      chunkSizeWarningLimit: 1100,
    },
    server: {
      port: 3000,
      proxy: {
        '/api/platform': { target: platform, changeOrigin: true },
        '/api': { target, changeOrigin: true },
        // OpenAPI docs served by the backend (linked from the navbar)
        '/docs': { target, changeOrigin: true },
        '/openapi.json': { target, changeOrigin: true },
      },
    },
  }
})
