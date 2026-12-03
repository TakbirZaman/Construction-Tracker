# Construction Tracker — Security and Commercial Release Audit

Reviewed: 2026-12-03. Scope: README, backend/frontend manifests, backend environment example, and backend server entry point. No tests or runtime deployment were executed.

## Confirmed release blockers

### Critical: permissive production CORS
The backend sets `origin: true` when `NODE_ENV === 'production'`. This reflects arbitrary request origins rather than enforcing the configured origin allowlist. The server already constructs `corsOrigins` from localhost plus `CORS_ORIGIN` and `RENDER_EXTERNAL_URL`, but does not use that list in production.

**Required:** use an exact allowlist in all environments, reject unknown origins, and add tests for allowed and disallowed origins. Verify credentialed requests only work from explicitly approved origins.

### High: production JWT secret is a placeholder in the example
`backend/.env.example` includes a placeholder JWT secret and correctly labels it as needing replacement. Add startup validation that refuses production startup when the secret is missing, weak, or still a placeholder. Never use the example value in a deployed environment.

### High: WebSocket authentication and authorization need verification
The WebSocket server accepts connections without visible authentication in the inspected server entry point. It supports connection/ping/pong but no authorization is visible here. If future project/task broadcasts are added, enforce workspace membership and per-message authorization before sending tenant data.

## Product and packaging observations

- README identifies React, Express, PostgreSQL/Drizzle, and a Render deployment. It documents a simple local two-terminal setup, but a buyer-ready package needs complete database provisioning, migrations, seed/demo-data behavior, and production deployment instructions.
- Backend package includes destructive-looking `db:full-reset` and `reset-passwords` scripts. Clearly label these as development-only, require explicit confirmation, and ensure they cannot run against production.
- The backend uses Node.js 18+; choose and document a supported LTS baseline, then validate the dependency tree and lockfiles.
- The repository advertises project/task tracking, budget-versus-expense tracking, team assignments and dashboard. Verify these flows against a clean database before listing them as supported features.

## Release checklist

- [ ] Replace production CORS reflection with exact origin allowlist and automated tests.
- [ ] Add strict production startup validation for JWT_SECRET and DATABASE_URL.
- [ ] Verify JWT expiration, refresh/revocation behavior, password reset and account recovery.
- [ ] Review project/task/budget authorization for tenant isolation.
- [ ] Verify WebSocket behavior and add authentication before broadcasting private workspace events.
- [ ] Guard destructive seed/reset scripts against production environments.
- [ ] Run frontend production build and backend tests against a disposable PostgreSQL database.
- [ ] Verify migrations, clean setup, demo data, backup/restore and Render deployment instructions.
- [ ] Add installation, admin, user, troubleshooting and known-limitations documentation.

## Status

**NOT READY FOR COMMERCIAL RELEASE** until production CORS, auth configuration, tenant authorization, and database lifecycle safeguards are verified. No application code was modified; this is an audit-only commit.


## Remediation update — 2026-12-03

The release-readiness branch now includes a code change that replaces production CORS origin reflection with an explicit `CORS_ORIGIN` allowlist. Production startup also fails fast if `DATABASE_URL`, `JWT_SECRET`, or `CORS_ORIGIN` is missing, and rejects the example JWT placeholder. Development localhost origins remain available only outside production. The environment example now documents these production requirements.

**Verification pending:** automated tests and a production-like browser/API smoke test have not been run in this environment. Review the configured `CORS_ORIGIN` value before deployment. This change does not resolve project-level authorization or WebSocket authentication questions identified above.
