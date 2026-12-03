# Construction Tracker

Built to track construction projects, tasks, budgets, materials and team assignments.

## Stack
React, Node/Express, PostgreSQL, Drizzle, WebSockets

## Local setup

```bash
# backend
cd backend
cp .env.example .env
# Set DATABASE_URL and generate JWT_SECRET with: openssl rand -hex 64
npm install
npm run dev

# frontend (another terminal)
cd ../frontend
npm install
npm run dev
```

The Vite development server proxies `/api` and `/ws) to the backend.

## Security and production notes

- WebSocket upgrades require an active user JWT and an exact allowed browser Origin.
- The browser sends the JWT through the `ct-token.*` WebSocket subprotocol; the server only negotiates `constructtrack.v1`.
- WebSocket broadcasts require an explicit user ID and are delivered only to that user's active connections.
- Production HTTP CORS and WebSocket Origin checks use the exact comma-separated `CORS_ORIGIN` allowlist. Wildcard origins are not accepted.
- Project detail and nested task/material/budget routes enforce project access. Workers only read and update their own assigned tasks; they cannot change task ownership or administrative fields.
- Material and budget endpoints are restricted to managers and admins.
- Self-registration always creates a worker account. Admin/manager roles must be provisioned by an administrator.
- Demo accounts and sample data are not created or password-reset automatically. Set `SEED_DEMO_DATA=true` only for a disposable non-production database.
- Rotate or deactivate any demo credentials that were created by earlier versions before deploying to production.
- Keep `JWT_SECRET` unique, random and at least 32 characters. Configure `CORS_ORIGIN` with the exact production frontend origin(s).
- Use HTTPS/WSS in production and keep PostgreSQL network access restricted.

## Deployment checklist

1. Configure `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGIN`, `NODE_ENV=production` and `PORT`.
2. Build the frontend and configure its API/WebSocket URL or serve it from the backend origin.
3. Verify the frontend origin is listed exactly in `CORS_ORIGIN`.
4. Confirm database migrations complete and the health endpoint returns HTTP 200.
5. Test unauthenticated WebSocket rejection, cross-user project access denial, worker task-field restrictions, and manager/admin financial access.
6. Confirm queue/database connectivity and monitor logs for migration or connection failures.

Live: https://construction-tracker-7cy9.onrender.com/
