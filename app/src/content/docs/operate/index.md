---
title: Self-hosting
---

dnotes runs as one Docker image with a managed PostgreSQL database. Sign-in comes from a SENTRA instance.

## Deploy

| Step | Do |
|---|---|
| 1 | Create a PostgreSQL database and copy its connection URL |
| 2 | Build the image from the repository: Dockerfile in `app`, port `3000`, health check `/api/health` |
| 3 | Set the environment variables below. `APP_URL` is the public HTTPS URL |
| 4 | Mount a persistent volume at `/app/storage` for attachments |
| 5 | Run `npm run sentra:setup` once with the production values, so SENTRA knows the service and its redirect URIs |
| 6 | Schedule `npm run maintenance` daily |

Database migrations run when the container starts.

## SENTRA service

| Item | Value |
|---|---|
| Callback (redirect) URI | `<APP_URL>/auth/callback` |
| Post sign-out URI | `<APP_URL>/` |
| Client type | Public with PKCE (no secret). If the service has a secret, set `SENTRA_CLIENT_SECRET` |

`APP_URL` must be the public URL exactly. dnotes builds every sign-in redirect from it, never from the address the container listens on.

## Environment

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection | Required |
| `APP_URL` | Public base URL | Required |
| `SENTRA_URL` | SENTRA base URL | Required |
| `SENTRA_API_KEY` | SENTRA admin token (`snt_…`): setup and member lookup by email | Required |
| `SENTRA_CLIENT_ID` | SENTRA service id | `dnotes` |
| `SENTRA_CLIENT_SECRET` | Client secret, only when the SENTRA service has one | Empty |
| `SESSION_HOURS` | Session length after sign-in | `12` |
| `STORAGE_DIR` | Attachment folder | `./storage` |
| `MAX_UPLOAD_BYTES` | Upload limit | 25 MB |
| `RATE_LIMIT_READ_PER_MIN` | API reads per minute per token or IP (`0` turns it off) | `600` |
| `RATE_LIMIT_WRITE_PER_MIN` | API writes per minute per token or IP | `120` |

## Maintenance job

`npm run maintenance` does the routine cleanup:

- Purges attachments that no live page links, 7 days after upload.
- Purges workspaces deleted more than 30 days ago.
- `--dry-run` lists what it would remove.

## Limits to know

| Item | Detail |
|---|---|
| Rate limits | Counted per process. With several instances, each keeps its own count |
| File scanning | The malware scan hook is a placeholder. Scan uploads upstream if you need it |
