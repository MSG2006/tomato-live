const crypto = require("crypto");

const { pool } = require("../../config/database");

const AppError = require("../../utils/AppError");

const transitions = {
    PLACED: ["ACCEPTED", "CANCELLED"],
    ACCEPTED: ["READY", "CANCELLED"],
    READY: ["PICKED_UP"],
    PICKED_UP: ["DELIVERED"],
    DELIVERED: [],
    CANCELLED: []
};

function calculateTotal(items) {
    const totalPaise = items.reduce((sum, item) => {
        return sum +
            Math.round(item.price * 100) * item.quantity;
    }, 0);

    if (totalPaise > 999999999999) {
        throw new AppError(
            400,
            "INVALID_TOTAL",
            "Order total exceeds the supported amount"
        );
    }

    return totalPaise / 100;
}

function hashRequest(data) {
    return crypto
        .createHash("sha256")
        .update(JSON.stringify(data))
        .digest("hex");
}

function formatOrder(order) {
    return {
        id: order.id,
        customer_id: order.customer_id,
        restaurant_id: order.restaurant_id,
        rider_id: order.rider_id,
        status: order.status,
        total: Number(order.total),
        items: order.items,
        payment_status: order.payment_status,
        created_at: order.created_at,
        updated_at: order.updated_at
    };
}

// Create an order
async function createOrder(customerId, data, key) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const requestHash = hashRequest(data);

        const total = calculateTotal(data.items);

        const restaurant = await client.query(
            `SELECT id
             FROM restaurants
             WHERE id = $1`,
            [data.restaurant_id]
        );

        if (!restaurant.rowCount) {
            throw new AppError(
                404,
                "RESTAURANT_NOT_FOUND",
                "Restaurant does not exist"
            );
        }

        const result = await client.query(
            `INSERT INTO orders (
                customer_id,
                restaurant_id,
                total,
                items,
                delivery_location,
                idempotency_key,
                request_hash
            )
            VALUES (
                $1,
                $2,
                $3,
                $4::jsonb,
                ST_SetSRID(
                    ST_MakePoint($5, $6),
                    4326
                )::geography,
                $7,
                $8
            )
            ON CONFLICT (
                customer_id,
                idempotency_key
            )
            DO NOTHING
            RETURNING *`,
            [
                customerId,
                data.restaurant_id,
                total,
                JSON.stringify(data.items),
                data.delivery_location.lng,
                data.delivery_location.lat,
                key,
                requestHash
            ]
        );

        if (!result.rowCount) {
            const existing = await client.query(
                `SELECT *
                 FROM orders
                 WHERE customer_id = $1
                 AND idempotency_key = $2`,
                [customerId, key]
            );

            const order = existing.rows[0];

            if (order.request_hash !== requestHash) {
                throw new AppError(
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    "This key was used with a different request"
                );
            }

            await client.query("COMMIT");

            return {
                order: formatOrder(order),
                replayed: true
            };
        }

        const order = result.rows[0];

        await client.query(
            `INSERT INTO order_status_history (
                order_id,
                old_status,
                new_status,
                changed_by
            )
            VALUES ($1, NULL, 'PLACED', $2)`,
            [order.id, customerId]
        );

        await client.query("COMMIT");

        return {
            order: formatOrder(order),
            replayed: false
        };

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

// Check order ownership
function canAccessOrder(order, user) {
    return (
        user.role === "admin" ||

        (user.role === "customer" &&
            order.customer_id === user.id) ||

        (user.role === "restaurant" &&
            order.restaurant_id === user.id) ||

        (user.role === "rider" &&
            order.rider_id === user.id)
    );
}

// Retrieve an order
async function getOrder(orderId, user) {
    const result = await pool.query(
        `SELECT *
         FROM orders
         WHERE id = $1`,
        [orderId]
    );

    if (!result.rowCount) {
        throw new AppError(
            404,
            "ORDER_NOT_FOUND",
            "Order does not exist"
        );
    }

    const order = result.rows[0];

    if (!canAccessOrder(order, user)) {
        throw new AppError(
            403,
            "FORBIDDEN",
            "You cannot access this order"
        );
    }

    return formatOrder(order);
}

// Check permission for a status transition
function validatePermission(order, user, status) {
    if (user.role === "admin") {
        return;
    }

    if (!canAccessOrder(order, user)) {
        throw new AppError(
            403,
            "FORBIDDEN",
            "You cannot modify this order"
        );
    }

    const permissions = {
        ACCEPTED: ["restaurant"],
        READY: ["restaurant"],
        PICKED_UP: ["rider"],
        DELIVERED: ["rider"],
        CANCELLED: ["customer", "restaurant"]
    };

    if (!permissions[status].includes(user.role)) {
        throw new AppError(
            403,
            "FORBIDDEN",
            "You cannot perform this operation"
        );
    }
}

// Update order status
async function updateOrderStatus(orderId, status, user) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const result = await client.query(
            `SELECT *
             FROM orders
             WHERE id = $1
             FOR UPDATE`,
            [orderId]
        );

        if (!result.rowCount) {
            throw new AppError(
                404,
                "ORDER_NOT_FOUND",
                "Order does not exist"
            );
        }

        const order = result.rows[0];

        validatePermission(order, user, status);

        if (!transitions[order.status].includes(status)) {
            throw new AppError(
                409,
                "INVALID_TRANSITION",
                `Cannot move from ${order.status} to ${status}`
            );
        }

        if (
            status === "ACCEPTED" &&
            order.payment_status !== "PAID"
        ) {
            throw new AppError(
                409,
                "PAYMENT_REQUIRED",
                "Payment must succeed before acceptance"
            );
        }

        if (status === "PICKED_UP" && !order.rider_id) {
            throw new AppError(
                409,
                "RIDER_NOT_ASSIGNED",
                "No rider has been assigned"
            );
        }

        const updated = await client.query(
            `UPDATE orders
             SET status = $1,
                 updated_at = NOW(),

                 ready_at = CASE
                    WHEN $1 = 'READY'
                    THEN NOW()
                    ELSE ready_at
                 END,

                 picked_up_at = CASE
                    WHEN $1 = 'PICKED_UP'
                    THEN NOW()
                    ELSE picked_up_at
                 END,

                 delivered_at = CASE
                    WHEN $1 = 'DELIVERED'
                    THEN NOW()
                    ELSE delivered_at
                 END

             WHERE id = $2
             RETURNING *`,
            [status, orderId]
        );

        await client.query(
            `INSERT INTO order_status_history (
                order_id,
                old_status,
                new_status,
                changed_by
            )
            VALUES ($1, $2, $3, $4)`,
            [
                orderId,
                order.status,
                status,
                user.id
            ]
        );

        // Queue dispatch asynchronously
        if (status === "READY") {
            await client.query(
                `INSERT INTO dispatch_jobs (order_id)
                 VALUES ($1)
                 ON CONFLICT (order_id)
                 DO NOTHING`,
                [orderId]
            );
        }

        // Release rider capacity after delivery
        if (status === "DELIVERED") {
            const released = await client.query(
                `UPDATE riders
                 SET active_orders = active_orders - 1
                 WHERE id = $1
                 AND active_orders > 0
                 RETURNING id`,
                [order.rider_id]
            );

            if (!released.rowCount) {
                throw new AppError(
                    409,
                    "CAPACITY_INCONSISTENCY",
                    "Rider capacity could not be released"
                );
            }
        }

        await client.query("COMMIT");

        return formatOrder(updated.rows[0]);

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    createOrder,
    getOrder,
    updateOrderStatus,
    canAccessOrder
};