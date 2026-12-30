# How it works

```mermaid
flowchart LR
  B[Browser] -->|HTTPS, one address| A[API and web pages: Express]
  A --> P[(PostgreSQL)]
  A -->|service key| T[Tracking: FastAPI]
  T --> P
  W[Worker] --> P
  W --> T
  A -.-> R[(Redis cache)]
```

**Who owns what.** The Python service writes `gps_events` and `latest_positions`. The API owns every other table. The browser never talks to Python directly.

## Shipment status

```mermaid
stateDiagram-v2
  [*] --> created
  created --> received: warehouse receives
  received --> assigned: trip created
  assigned --> in_transit: driver starts
  assigned --> received: trip cancelled
  in_transit --> delivered: name and signature
  in_transit --> failed: driver reports
  failed --> received: back in warehouse
  created --> cancelled
  received --> cancelled
  failed --> cancelled
```

`moveShipment` in `shipments.ts` is the only code that changes a status. It checks the move, writes history and queues the customer's message in one transaction.

## Main tables

```mermaid
erDiagram
  users ||--o| drivers : "is a"
  users ||--o{ shipments : sends
  warehouses ||--o{ shipments : holds
  drivers ||--o{ trips : drives
  vehicles ||--o{ trips : used_in
  trips ||--|{ trip_stops : has
  shipments ||--o{ trip_stops : planned_in
  shipments ||--o{ status_events : history
  shipments ||--o| proofs : proof
  trips ||--o{ gps_events : path
  vehicles ||--o| latest_positions : now_at
  vehicles ||--o{ maintenance : needs
  shipments ||--o{ notifications : causes
```

## One journey: creating a trip

1. The page sends the chosen shipments with an `Idempotency-Key`.
2. The API checks the role and the input, then asks Python for the best order.
3. In one transaction it locks the driver, vehicle and shipments, checks every rule again and saves the trip.
4. Two unique indexes make the database itself refuse a second open trip for the same driver or vehicle.
5. A repeated key returns the first trip, so a double click cannot book twice.

## Choices and reasons

| Choice | Reason |
| --- | --- |
| Plain SQL, no ORM | Row locks and partial indexes are central here, and easy to read in SQL |
| Messages wait in PostgreSQL | They are saved together with the change, so none is lost. `SKIP LOCKED` allows many workers |
| Web pages served by the API | One address, no CORS, and a safe same-site cookie |
| Short token in memory, refresh token in an HttpOnly cookie | Page scripts cannot read the long-lived token. Reusing an old one ends all sessions |
| "Not yours" returns 404 | Nobody can find out which shipments exist |
| Nearest stop first, then 2-opt | Fast and simple to explain. It gives a good route, not always the perfect one |

## GPS rules

| Event | Result |
| --- | --- |
| Same event id again | `duplicate`, ignored |
| Older than the last position | `out_of_order`, saved but the vehicle does not move |
| Faster than 160 km/h | `suspect`, saved but the vehicle does not move |
| Wrong coordinates, or a future time | Refused |

A customer sees the vehicle only while their parcel is on the road, and never its past path. Dispatchers and admins can see paths, and each viewing is recorded.
