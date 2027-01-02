# VoyageIQ web UI

React, TypeScript, Tailwind CSS and MapLibre GL, in three parts: the landing page (`#/`), the public route planner
(`#/plan`) and the signed-in operations workspace (`#/ops`, in `src/ops`, loaded on demand with its own dark theme).

- `npm run dev`: development server on port 3000. `/api/platform` goes to the platform backend
  (`VITE_PLATFORM_PROXY_TARGET`, default `http://localhost:8081`), all other `/api` calls to the route engine
  (`VITE_PROXY_TARGET`, default `http://localhost:8000`). See `.env.example`.
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- The Docker image serves the build with nginx; `BACKEND_URL` and `PLATFORM_URL` name the two upstreams. The platform
  may be absent: the rest of the site still works.

The workspace follows `docs/API_CONTRACTS.md`, section 1. The access token is kept in memory only.
