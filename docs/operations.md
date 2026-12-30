# Running and fixing it

| Address | Shows |
| --- | --- |
| `/health` | The API is running |
| `/ready` | Database and tracking service |
| `/metrics` | Requests, errors, waiting and failed messages |

Every reply has an `x-request-id`. Search for it in the logs of both services to follow one request.

## If something goes wrong

| Problem | Check | Fix |
| --- | --- | --- |
| Vehicle in the wrong place | `gps_events` for that trip: look at `result` | Bad points are already ignored. A new good point corrects the map |
| Vehicle not moving | "Last seen" on the trip; `/ready` | Restart tracking. Ask the driver to share location again |
| "The tracking service is not answering" | `docker compose logs tracking` | Restart it. Nothing half-made is saved |
| Messages waiting | `routesphere_messages_pending`; is the worker running? | `docker compose restart worker` |
| Messages failed | Messages page shows the reason | Fix the provider, then press **Send again** |
| Strange answers | `/api/v1/assistant/usage` | Set `ASSIST_ENABLED=false`, then fix |

## Practise an outage

1. Set `NOTIFY_FAIL=true` in `.env`, then `docker compose up -d`.
2. Receive a parcel as the warehouse. The message fails 5 times, then shows as failed.
3. Set it back to `false`, run `docker compose up -d` and press **Send again**.

For the tracking service: `docker compose stop tracking`. Shipments still open, planned times still show, and creating a trip gives a clear error.

Write down what happened, the cause, who was affected, the fix and how to prevent it.

## Backup and restore

```
docker compose exec -T db pg_dump -U postgres -n routesphere routesphere > backup.sql
docker compose exec -T db psql -U postgres -c "CREATE DATABASE restored"
docker compose exec -T db psql -U postgres -d restored < backup.sql
```

Restore into a new database first and count the rows before you replace anything.

## Working together on Git

Work on a branch, open a pull request and merge only when checks are green. Turn on branch protection for `main`. Tag releases, for example `git tag v1.0.0`. To go back online, redeploy an earlier commit in Render. Tables only move forward: fix them with a new migration file.
