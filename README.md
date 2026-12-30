# RouteSphere

A delivery app. It plans trips, follows vehicles on a map and keeps proof of every delivery.

## Start it

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```
cp .env.example .env
docker compose up --build
```

On Windows Command Prompt use `copy .env.example .env`. Then open **http://localhost:4000**.

Tables and sample data are added on the first start. All sample people use the password `Demo@1234`:

| Email | Role | Can do |
| --- | --- | --- |
| dispatcher@demo.test | Dispatcher | Plan trips, see all vehicles |
| driver@demo.test | Driver | Start a trip, deliver parcels |
| warehouse@demo.test | Warehouse | Receive parcels |
| customer@demo.test | Customer | Send and track own parcels |
| admin@demo.test | Fleet admin | Vehicles, drivers, maintenance |

Stop with `docker compose down`. Add `-v` to delete the data too.

## Five-minute demo

1. **Dispatcher:** Trips → Plan a trip → Choose all → pick a vehicle and Ravi Kumar → Find best route → Create trip.
2. **Driver** (use a private window): Start trip → Demo: move vehicle → fill in the name and signature → Mark as delivered.
3. **Customer:** open a shipment to see the arrival time and the vehicle.
4. **Dispatcher:** open the delivered shipment to see the proof.

## Parts

| Folder | What it is |
| --- | --- |
| `apps/web` | Screens: Next.js, React, TypeScript, Tailwind, TanStack Query |
| `apps/api` | Main API: Express, TypeScript. Sign-in, rules, trips, messages |
| `services/tracking` | Python FastAPI: best route, GPS checks, arrival times, answers |
| `apps/api/migrations` | PostgreSQL tables |
| `e2e` | Tests in a real browser |

More: [how it works](docs/architecture.md), [running and fixing it](docs/operations.md), [question box and trip helper](docs/assistant.md). API pages are at `/docs` while it runs. For Postman, import `docs/postman_collection.json`.

## Work on it without Docker

You need Node 22, Python 3.13 and PostgreSQL 16 with a database named `routesphere`
(user `postgres`, password `postgres`, or set `DATABASE_URL`).

```
npm install
python3 -m venv .venv && .venv/bin/pip install -r services/tracking/requirements-dev.txt
npm run migrate && npm run seed

# three terminals
cd services/tracking && ../../.venv/bin/uvicorn app.main:app --port 8001
npm run dev -w apps/api
npm run dev -w apps/web        # open http://localhost:3000
```

## Tests

Create a database named `routesphere_test` first.

```
cd services/tracking && ../../.venv/bin/pytest        # Python
PYTHON=$PWD/.venv/bin/python npm test                 # API and screens, from the main folder
npm run build && npx playwright install chromium
PYTHON=$PWD/.venv/bin/python npm run e2e              # real browser
```

GitHub runs all of these on every push (`.github/workflows/ci.yml`).

## Put it online

1. Push this folder to GitHub.
2. In Render choose **New → Blueprint** and pick the repository. It reads `render.yaml`.
3. Paste a PostgreSQL address into `DATABASE_URL`. An existing database is fine, because all tables stay in their own `routesphere` schema. Use the direct address, not a "pooled" one.

The free plan sleeps when unused, so the first page can take about a minute. The online copy uses sample passwords: do not put real data in it.

## What is only a sample

- Address search is a fixed list of Bangalore areas.
- SMS/email sending and shipping labels are pretend. Messages show inside the app only.
- "Demo: move vehicle" makes pretend GPS points, saved as `simulator`. "Share my location" sends real ones.
- Distances are estimates (straight line × 1.3, 25 km/h). There is no live traffic.
- Redis is only a short-term cache. Waiting messages are kept in PostgreSQL.
- It is built for one company. Each customer sees only their own shipments.
