# Tomato Live

Food delivery backend for one city. Express serves the API and SSE streams. A background worker claims PostgreSQL jobs and uses PostGIS to find nearby riders. There is no external queue or paid AI dependency.

[Deploy the free Render blueprint](https://dashboard.render.com/blueprint/new?repo=https://github.com/MSG2006/tomato-live) · [Architecture](ARCHITECTURE.md)

## Run

Use Node.js 24 and a dedicated PostgreSQL database with PostGIS available, such as Neon. The database role must be able to create the extension, tables, indexes and functions. Use the provider's full TLS connection URI.

1. Run `npm ci`. Copy `.env.example` to `.env` and keep that file private.
2. Set DATABASE_URL. Generate JWT_SECRET with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`. Set WEBHOOK_SECRET to the mock provider value supplied in the evaluation brief. Set ENABLE_EVAL=true only on an isolated test system.
3. Run `npm start` or `npm run dev`. Startup takes a transaction advisory lock, initializes a fresh database from database/schema.sql, then applies database/dispatch.sql. It leaves existing tables in place. An existing database must match the project's schema.
4. Open [Swagger UI](http://localhost:5000/docs/) or [OpenAPI JSON](http://localhost:5000/openapi.json). GET /health reports process health. On the hosted service use the same paths.

For Render use the included render.yaml. Supply DATABASE_URL and WEBHOOK_SECRET privately when prompted. The blueprint generates JWT_SECRET. PORT comes from the host. Set TRUST_PROXY_HOPS=1 only behind a trusted single proxy. The free service sleeps when idle and may take time to wake. The worker resumes durable jobs on startup. Use a separate database for tests or stop the local worker before running the hosted copy. Never put credentials in commits.

## Test logins and quick start

There are no shared accounts. POST /api/eval/actors is unauthenticated only when explicitly enabled. In Swagger click Try it out and send

```json
{"riders":2,"restaurants":1,"customers":1,"near":{"lat":26.1862,"lng":91.6916},"rider_capacity":2}
```

Use the matching returned token in Authorize, or send `Authorization: Bearer TOKEN`. Tokens expire after 24h by default. GET /api/auth/me shows the identity. For a local administrator use `npm run admin` in a trusted terminal and protect its output. There is no public admin creation endpoint.

1. As customer, POST /api/orders with an Idempotency-Key header and the returned restaurant ID.

```json
{"restaurant_id":"REPLACE_WITH_UUID","items":[{"name":"Biryani","quantity":2,"price":250}],"delivery_location":{"lat":26.19,"lng":91.695}}
```

2. Inspect GET /api/orders/:id. A matching retry returns the existing order. A different body under that key returns 409. Totals use INR, with two decimal places. This mock trusts submitted menu prices.
3. Send a signed POST /api/payments/webhook with JSON `{"id":"unique-event-id","type":"payment.succeeded","data":{"order_id":"UUID","amount":500}}`. X-Signature is `t=UNIX_SECONDS,v1=HEX` where HEX is HMAC-SHA256 of timestamp, a period and the exact body bytes with WEBHOOK_SECRET. Local shortcut for one fresh order: `node scripts/check-payment.js ORDER_UUID 500`. This test actually marks it PAID. Replays return 409 and do not charge again.
4. As the restaurant, POST /api/orders/:id/status with `{"status":"ACCEPTED"}` then READY. Customers and restaurants may cancel PLACED or ACCEPTED orders using CANCELLED. Refund processing is out of scope.
5. Keep each rider online with POST /api/riders/:id/location every five seconds using `{"lat":26.1862,"lng":91.6916}`. Poll GET /api/riders/:id/offers. POST /api/riders/:id/offers/:offerId/accept within 30 seconds. The returned ACCEPTED describes the offer. The order stays READY until pickup.
6. As the assigned rider, send PICKED_UP then DELIVERED through the order status endpoint. Delivery releases one slot.
7. To track in another terminal use `curl.exe -N -H "Authorization: Bearer CUSTOMER_TOKEN" http://localhost:5000/api/orders/ORDER_UUID/track` on Windows. Use curl on Linux. SSE sends JSON snapshots in data frames, including status, rider_location and eta_minutes. Stale positions and unknown ETAs are null. Delivered ETA is zero.
8. POST /api/support/ask with `{"order_id":"UUID","question":"Why is it late?"}` or ask where the order is. The response includes the invoked tool and a stage-based delay_reason for operations. No promised delivery time or traffic feed is available.

## Checks and feature status

Run the server in a separate terminal with ENABLE_EVAL=true, default radius 5 km and a disposable test database. Tests create real test rows. Keep one worker active for the standard run.

| Command | Coverage |
|---|---|
| npm test | Swagger, auth, concurrent retries, payment gate, owner isolation, streaming, support and throttling |
| node scripts/check-dispatch.js --timeout | Nearest offer, 30-second rotation, late and duplicate acceptance, capacity release |
| npm run simulate | 200 paid orders, 100 moving riders |
| npm run simulate -- 300 | Larger run with duplicate and capacity checks |

M1–M7 are implemented in source. The bonus rate limiter permits 30 support requests per user and 120 evaluation calls per client IP each minute, per process. There is no route batching or surge pricing. The city model has no road network. The simulator uses an isolated random area and completes pickups quickly. Local results are not a hosted performance guarantee.

## AI usage log

ChatGPT helped plan the schema, draft application code, identify a potential PostgreSQL parameter typing issue, and write webhook tests. The local Windows run verified actor creation, auth, duplicate order requests, the unpaid acceptance gate, illegal state transitions, signed payments and restaurant acceptance. The cause of an earlier connection interruption was not established.

Codex integrated the dispatch worker, tracking, local support classifier, documentation, test client and simulator from the public repository snapshot. Codex ran local PostgreSQL/PostGIS tests in a separate environment. The developer should review these changes and record any additional manual checks before submission.
