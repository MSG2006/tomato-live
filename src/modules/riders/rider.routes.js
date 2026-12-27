const router = require("express").Router();
const { z } = require("zod");
const { pool } = require("../../config/database");
const { authenticate, authorize } = require("../../middleware/auth");
const AppError = require("../../utils/AppError");

const point = z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180)
});
const uuid = z.string().uuid();
router.use(authenticate, authorize("rider"));
router.param("id", (req, res, next, id) => {
    if (req.user.id !== id) {
        return next(new AppError(403, "FORBIDDEN", "Use your own rider ID"));
    }
    next();
});

router.post("/:id/location", async (req, res) => {
    const parsed = point.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, "INVALID_LOCATION", "Check lat and lng");
    const { lat, lng } = parsed.data;
    const result = await pool.query(
        `INSERT INTO rider_locations (rider_id, location, updated_at)
         VALUES ($1, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography, clock_timestamp())
         ON CONFLICT (rider_id) DO UPDATE
         SET location=EXCLUDED.location, updated_at=clock_timestamp()
         RETURNING rider_id, updated_at`, [req.user.id, lng, lat]
    );
    res.json({ ...result.rows[0], lat, lng });
});

router.get("/:id/offers", async (req, res) => {
    const { rows } = await pool.query(
        `SELECT p.id AS offer_id, p.order_id
           FROM rider_offers p JOIN orders o ON o.id=p.order_id
           JOIN rider_locations l ON l.rider_id=p.rider_id
          WHERE p.rider_id=$1 AND p.status='PENDING' AND p.expires_at>clock_timestamp()
            AND o.status='READY' AND o.rider_id IS NULL
            AND l.updated_at>clock_timestamp()-interval '60 seconds'
          ORDER BY p.expires_at`, [req.user.id]
    );
    res.json({ offers: rows });
});

router.post("/:id/offers/:offerId/accept", async (req, res) => {
    const rider = req.user.id;
    const offer = req.params.offerId;
    if (!uuid.safeParse(offer).success) throw new AppError(400, "INVALID_OFFER", "Invalid offer ID");
    const client = await pool.connect();
    let discard;
    try {
        await client.query("BEGIN");
        // All changes for this order serialize on the order row, including delivery.
        const result = await client.query(
            `SELECT o.id, o.status, o.rider_id FROM orders o
             JOIN rider_offers p ON p.order_id=o.id
             WHERE p.id=$1 AND p.rider_id=$2 FOR UPDATE OF o`, [offer, rider]
        );
        const order = result.rows[0];
        if (!order) throw new AppError(404, "OFFER_NOT_FOUND", "Offer not found");
        if (order.status !== "READY" || order.rider_id) {
            throw new AppError(409, "ORDER_UNAVAILABLE", "Order is no longer available");
        }

        // Separate orders for the same rider compete for this atomic capacity update.
        const slot = await client.query(
            `UPDATE riders SET active_orders=active_orders+1
              WHERE id=$1 AND active_orders<capacity RETURNING id`, [rider]
        );
        if (!slot.rowCount) throw new AppError(409, "RIDER_FULL", "Rider at capacity");

        // Check real wall time after any lock waits. Failure rolls the slot back.
        const accepted = await client.query(
            `UPDATE rider_offers SET status='ACCEPTED', responded_at=clock_timestamp()
              WHERE id=$1 AND status='PENDING' AND expires_at>clock_timestamp()
                AND EXISTS (SELECT 1 FROM rider_locations WHERE rider_id=$2
                    AND updated_at>clock_timestamp()-interval '60 seconds')
              RETURNING id`, [offer, rider]
        );
        if (!accepted.rowCount) {
            throw new AppError(409, "OFFER_UNAVAILABLE", "Offer expired, closed or rider offline");
        }
        await client.query(
            `UPDATE orders SET rider_id=$1, assigned_at=clock_timestamp(), updated_at=clock_timestamp()
              WHERE id=$2`, [rider, order.id]
        );
        await client.query(
            "UPDATE dispatch_jobs SET status='COMPLETED', updated_at=clock_timestamp() WHERE order_id=$1",
            [order.id]
        );
        await client.query("COMMIT");
        res.json({ order_id: order.id, rider_id: rider, offer_id: offer, status: "ACCEPTED" });
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch (e) { discard = e; }
        throw error;
    } finally {
        client.release(discard);
    }
});

module.exports = router;
