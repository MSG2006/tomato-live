BEGIN;

CREATE EXTENSION IF NOT EXISTS postgis;

-- 1. Users
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    name VARCHAR(100) NOT NULL,

    email VARCHAR(255) UNIQUE,

    password_hash TEXT,

    role VARCHAR(20) NOT NULL
        CHECK (role IN (
            'customer',
            'restaurant',
            'rider',
            'admin'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Restaurants
CREATE TABLE restaurants (
    id UUID PRIMARY KEY REFERENCES users(id),

    name VARCHAR(150) NOT NULL,

    location GEOGRAPHY(POINT, 4326) NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Riders
CREATE TABLE riders (
    id UUID PRIMARY KEY REFERENCES users(id),

    capacity INTEGER NOT NULL DEFAULT 2
        CHECK (capacity > 0),

    active_orders INTEGER NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        active_orders >= 0
        AND active_orders <= capacity
    )
);

-- 4. Rider locations
CREATE TABLE rider_locations (
    rider_id UUID PRIMARY KEY REFERENCES riders(id),

    location GEOGRAPHY(POINT, 4326) NOT NULL,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Orders
CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    customer_id UUID NOT NULL REFERENCES users(id),

    restaurant_id UUID NOT NULL REFERENCES restaurants(id),

    rider_id UUID REFERENCES riders(id),

    status VARCHAR(20) NOT NULL DEFAULT 'PLACED'
        CHECK (status IN (
            'PLACED',
            'ACCEPTED',
            'READY',
            'PICKED_UP',
            'DELIVERED',
            'CANCELLED'
        )),

    total NUMERIC(12, 2) NOT NULL
        CHECK (total > 0),

    items JSONB NOT NULL DEFAULT '[]'::jsonb,

    delivery_location GEOGRAPHY(POINT, 4326) NOT NULL,

    payment_status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (payment_status IN (
            'PENDING',
            'PAID'
        )),

    idempotency_key VARCHAR(255) NOT NULL,

    request_hash TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    ready_at TIMESTAMPTZ,

    assigned_at TIMESTAMPTZ,

    picked_up_at TIMESTAMPTZ,

    delivered_at TIMESTAMPTZ,

    UNIQUE (customer_id, idempotency_key),

    CHECK (
        status IN ('PLACED', 'CANCELLED')
        OR payment_status = 'PAID'
    ),

    CHECK (
        status NOT IN ('PICKED_UP', 'DELIVERED')
        OR rider_id IS NOT NULL
    )
);

-- 6. Order status history
CREATE TABLE order_status_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    order_id UUID NOT NULL REFERENCES orders(id),

    old_status VARCHAR(20),

    new_status VARCHAR(20) NOT NULL,

    changed_by UUID REFERENCES users(id),

    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Rider offers
CREATE TABLE rider_offers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    order_id UUID NOT NULL REFERENCES orders(id),

    rider_id UUID NOT NULL REFERENCES riders(id),

    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN (
            'PENDING',
            'ACCEPTED',
            'EXPIRED',
            'REJECTED',
            'CANCELLED'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    expires_at TIMESTAMPTZ NOT NULL
        DEFAULT (NOW() + INTERVAL '30 seconds'),

    responded_at TIMESTAMPTZ,

    CHECK (expires_at > created_at)
);

-- 8. Background dispatch queue
CREATE TABLE dispatch_jobs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    order_id UUID NOT NULL UNIQUE REFERENCES orders(id),

    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN (
            'PENDING',
            'PROCESSING',
            'COMPLETED',
            'FAILED'
        )),

    attempts INTEGER NOT NULL DEFAULT 0
        CHECK (attempts >= 0),

    run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    locked_at TIMESTAMPTZ,

    last_error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Payment events
CREATE TABLE payment_events (
    event_id VARCHAR(255) PRIMARY KEY,

    order_id UUID NOT NULL REFERENCES orders(id),

    event_type VARCHAR(100) NOT NULL,

    amount NUMERIC(12, 2) NOT NULL
        CHECK (amount > 0),

    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Spatial index for nearest rider search
CREATE INDEX idx_rider_location_geo
ON rider_locations
USING GIST (location);

-- Spatial index for restaurant locations
CREATE INDEX idx_restaurant_location_geo
ON restaurants
USING GIST (location);

-- Rider activity
CREATE INDEX idx_rider_location_updated
ON rider_locations (updated_at);

-- Order lookup indexes
CREATE INDEX idx_orders_customer
ON orders (customer_id);

CREATE INDEX idx_orders_restaurant
ON orders (restaurant_id);

CREATE INDEX idx_orders_rider
ON orders (rider_id);

CREATE INDEX idx_orders_status
ON orders (status);

-- Order history
CREATE INDEX idx_order_history
ON order_status_history (order_id, changed_at);

-- Rider offer lookup
CREATE INDEX idx_rider_pending_offers
ON rider_offers (rider_id, expires_at)
WHERE status = 'PENDING';

-- Prevent multiple pending offers for one order
CREATE UNIQUE INDEX unique_pending_order_offer
ON rider_offers (order_id)
WHERE status = 'PENDING';

-- Prevent multiple accepted offers for one order
CREATE UNIQUE INDEX unique_accepted_order_offer
ON rider_offers (order_id)
WHERE status = 'ACCEPTED';

-- Prevent multiple successful payments for one order
CREATE UNIQUE INDEX unique_successful_payment
ON payment_events (order_id)
WHERE event_type = 'payment.succeeded';

-- Efficient background job retrieval
CREATE INDEX idx_pending_dispatch_jobs
ON dispatch_jobs (run_at, id)
WHERE status = 'PENDING';

COMMIT;