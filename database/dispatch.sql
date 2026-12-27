-- Apply after database/schema.sql. Existing data stays intact.
BEGIN;
CREATE INDEX IF NOT EXISTS idx_offer_history
    ON rider_offers(order_id, rider_id, created_at DESC);

-- One transaction per batch. Multiple worker processes can share this queue.
CREATE OR REPLACE FUNCTION tomato_dispatch_batch(radius_m integer, batch_size integer)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
    task record;
    chosen uuid;
    deadline timestamptz;
    processed integer := 0;
BEGIN
    IF radius_m IS NULL OR radius_m < 1 OR batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Invalid dispatch parameters';
    END IF;

    FOR task IN
        SELECT j.id AS job_id, o.id AS oid, o.status AS state, o.rider_id AS assigned,
               s.location AS pickup
        FROM dispatch_jobs j
        JOIN orders o ON o.id = j.order_id
        JOIN restaurants s ON s.id = o.restaurant_id
        WHERE j.status = 'PENDING' AND j.run_at <= clock_timestamp()
        ORDER BY j.run_at, j.id
        LIMIT batch_size
        FOR UPDATE OF j, o SKIP LOCKED
    LOOP
        processed := processed + 1;
        IF task.state <> 'READY' OR task.assigned IS NOT NULL THEN
            UPDATE dispatch_jobs SET status='COMPLETED', updated_at=clock_timestamp()
             WHERE id=task.job_id;
            CONTINUE;
        END IF;

        UPDATE rider_offers SET status='EXPIRED', responded_at=clock_timestamp()
         WHERE order_id=task.oid AND status='PENDING' AND expires_at <= clock_timestamp();

        SELECT expires_at INTO deadline FROM rider_offers
         WHERE order_id=task.oid AND status='PENDING';

        IF deadline IS NULL THEN
            -- Prefer untried riders by pickup distance. Then rotate oldest attempts first.
            -- A live offer reserves one slot until timeout. Skip busy rider rows.
            SELECT r.id INTO chosen
              FROM rider_locations l JOIN riders r ON r.id=l.rider_id
             WHERE l.updated_at > clock_timestamp() - interval '60 seconds'
               AND ST_DWithin(l.location, task.pickup, radius_m)
               AND r.active_orders + (
                   SELECT count(*) FROM rider_offers p
                    WHERE p.rider_id=r.id AND p.status='PENDING'
                      AND p.expires_at > clock_timestamp()
               ) < r.capacity
             ORDER BY (SELECT max(h.created_at) FROM rider_offers h
                        WHERE h.order_id=task.oid AND h.rider_id=r.id) ASC NULLS FIRST,
                      ST_Distance(l.location,task.pickup), r.id
             LIMIT 1 FOR UPDATE OF r SKIP LOCKED;

            IF chosen IS NOT NULL THEN
                INSERT INTO rider_offers(order_id, rider_id, created_at, expires_at)
                VALUES(task.oid, chosen, clock_timestamp(), clock_timestamp()+interval '30 seconds')
                RETURNING expires_at INTO deadline;
            END IF;
        END IF;

        -- No rider available? Retry soon. Otherwise wake at the offer deadline.
        UPDATE dispatch_jobs
           SET attempts=attempts+1, updated_at=clock_timestamp(),
               run_at=coalesce(deadline, clock_timestamp()+interval '2 seconds')
         WHERE id=task.job_id;
    END LOOP;
    RETURN processed;
END;
$$;
COMMIT;
