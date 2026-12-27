# Tomato Live architecture

## Order to delivery

```mermaid
flowchart TD
    C[Customer] -->|Create, track, ask| A[Express and role checks]
    R[Restaurant and rider] -->|Status and location| A
    P[Mock provider] -->|Signed payment| A
    A -->|Order and READY job in one transaction| D[(PostgreSQL and PostGIS)]
    W[Async worker] -->|Claim due jobs and write offers| D
    D -->|Authorized snapshots| S[SSE gateway]
    S --> C
    A --> T[Intent classifier and tools]
    T -->|Read owned order| D
```

The process runs an HTTP API, a queue consumer and an SSE gateway. The READY request commits a job without choosing a rider. A timer calls a PostgreSQL function every 750 ms, backed off on failure and accelerated when a batch fills. Each call claims up to 25 jobs using FOR UPDATE SKIP LOCKED. A crash rolls the batch back. The queue needs no external broker. A repeatedly failing job could delay its batch and there is no dead-letter system.

## Data model

| Table | Key and responsibility |
|---|---|
| users | UUID and role. JWT subject is this UUID. |
| restaurants | User ID and pickup geography |
| riders | User ID, capacity and active_orders bounded by a CHECK |
| rider_locations | Rider ID, latest geography and server timestamp. GiST index for ST_DWithin. |
| orders | UUID, customer, restaurant, optional assigned rider, items, total, destination, status, payment and timestamps |
| order_status_history | Append-only transition records joined by order_id |
| dispatch_jobs | Unique order_id, attempts, next due time and completion state |
| rider_offers | Offer UUID, order, rider, state and deadline. Partial unique indexes allow at most one pending and one accepted row per order. |
| payment_events | Unique event ID and one payment.succeeded event per order |

## Correctness decisions

- A unique customer and key pair arbitrates concurrent inserts. The request hash covers validated input. A different body with a reused key is rejected.
- Verify the raw signed bytes, reject timestamps beyond five minutes and compare the exact amount to the stored total. Lock the order and commit the event and PAID flag together. Acceptance is a separate restaurant action.
- Dispatch filters recent riders inside the configured radius, counts pending reservations, prefers untried candidates and orders them by pickup distance. Busy locked candidates can be skipped. Once all candidates were tried, rotate the oldest previous attempt first.
- A rider has 30 seconds. Queries hide expired offers even if the worker has not run yet. The acceptance transaction locks the order, conditionally increments the rider counter and checks the deadline using clock_timestamp() after lock waits. If the offer is invalid the transaction rolls back. A second accept sees an assigned order. Different orders compete for the same guarded rider update. Delivery locks the order and releases one slot atomically.
- One row per rider is updated by UPSERT every five seconds. No location history is retained. At 100 riders this averages 20 pings per second. At 60 seconds of silence exclude the rider and hide the stale point. Existing in-flight orders are not automatically reassigned. Expired offers rotate on the next poll.

## Tracking and support

An owner check precedes subscription. One query per tick reads all distinct watched orders. Snapshots change on status, payment, rider assignment, movement or loss of freshness. Heartbeats keep idle connections open. Reconnection returns current state. Fast intermediate transitions may be coalesced and there is no durable stream replay.

PostGIS measures metres. Before pickup, route through the restaurant and allow two minutes for pickup. After pickup, use distance to the destination. Multiply straight-line distance by 1.25 and estimate at 20 km/h. No traffic or map provider is involved.

A local multinomial naive Bayes classifier selects get_order_status or get_delay_reason. Only the authenticated backend chooses the user ID. Tools read PostgreSQL, and templates render facts rather than free-form model output. The reported category is a workflow stage or stale GPS signal. No route congestion or lateness is inferred without evidence. The model is small and English-only.

## Limits and operating cost

This is an evaluation deployment. The actor hook is intentionally public when enabled and mock prices are client-provided. Use synthetic data only. Disable the hook outside evaluation. Rate limits are in memory per instance. A sleeping web host pauses the worker, and polling consumes database compute while awake. A production design would separate workers, monitor queue age and backlogs, use a menu price authority, and publish change events for tracking.
