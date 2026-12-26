const { createHmac, timingSafeEqual } = require("node:crypto");
const { z } = require("zod");
const { pool } = require("../../config/database");
const AppError = require("../../utils/AppError");

const eventSchema = z.object({
    id: z.string().min(1).max(255).regex(/\S/),
    type: z.literal("payment.succeeded"),
    data: z.object({
        order_id: z.string().uuid(),
        amount: z.number().positive().max(9999999999.99)
            .refine(n => /^\d+(\.\d{1,2})?$/.test(String(n)))
    })
});

function verifySignature(header, raw, secret) {
    const match = /^t=(\d{10}),\s*v1=([a-f0-9]{64})$/i.exec(header || "");
    if (!match || !Buffer.isBuffer(raw)) {
        throw new AppError(401, "INVALID_SIGNATURE", "Missing or malformed signature");
    }
    const [, timestamp, hex] = match;
    const expected = createHmac("sha256", secret)
        .update(timestamp + ".")
        .update(raw)
        .digest();

    if (!timingSafeEqual(expected, Buffer.from(hex, "hex"))) {
        throw new AppError(401, "INVALID_SIGNATURE", "Invalid webhook signature");
    }
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
        throw new AppError(401, "STALE_TIMESTAMP", "Timestamp outside five-minute window");
    }
}

async function recordPayment(event) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const { order_id, amount } = event.data;

        // Serialize payment, cancellation and restaurant acceptance for this order.
        const { rows } = await client.query(
            `SELECT status, payment_status, total = $2::numeric AS amount_matches
             FROM orders WHERE id = $1 FOR UPDATE`, [order_id, amount]
        );
        const order = rows[0];
        if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Unknown order");
        if (!order.amount_matches) {
            throw new AppError(409, "AMOUNT_MISMATCH", "Payment must equal order total");
        }

        // The schema has unique constraints on event ID and successful payment per order.
        const inserted = await client.query(
            `INSERT INTO payment_events (event_id, order_id, event_type, amount)
             VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING event_id`,
            [event.id, order_id, event.type, amount]
        );
        if (!inserted.rowCount || order.payment_status === "PAID") {
            throw new AppError(409, "DUPLICATE_PAYMENT", "Event or payment already recorded");
        }
        if (order.status !== "PLACED" || order.payment_status !== "PENDING") {
            throw new AppError(409, "ORDER_NOT_PAYABLE", "Order cannot receive payment");
        }

        // Acceptance is a separate action by the restaurant.
        await client.query(
            "UPDATE orders SET payment_status = 'PAID', updated_at = NOW() WHERE id = $1",
            [order_id]
        );
        await client.query("COMMIT");
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackError) {
            client.release(rollbackError);
            throw error;
        }
        client.release();
        throw error;
    }
    client.release();
}

async function webhook(req, res, next) {
    try {
        const secret = process.env.WEBHOOK_SECRET;
        if (!secret) throw new AppError(503, "PAYMENTS_DISABLED", "Missing webhook configuration");
        verifySignature(req.get("X-Signature"), req.rawBody, secret);
        const parsed = eventSchema.safeParse(req.body);
        if (!parsed.success) throw new AppError(400, "INVALID_EVENT", "Invalid payment event");
        await recordPayment(parsed.data);
        return res.status(200).json({
            success: true, order_id: parsed.data.data.order_id, payment_status: "PAID"
        });
    } catch (error) {
        next(error);
    }
}

module.exports = webhook;
