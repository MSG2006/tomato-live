const express = require("express");

const {
    authenticate,
    authorize
} = require("../../middleware/auth");

const {
    createOrderSchema,
    updateStatusSchema,
    orderIdSchema
} = require("./order.validation");

const {
    createOrder,
    getOrder,
    updateOrderStatus
} = require("./order.service");

const AppError = require("../../utils/AppError");

const router = express.Router();

router.use(authenticate);
router.get("/:id/track", authorize("customer","admin"), require("../tracking/live").track);

// Create order
router.post(
    "/",
    authorize("customer"),
    async (req, res, next) => {
        try {
            const key = req.get("Idempotency-Key")?.trim();

            if (!key || key.length > 255) {
                throw new AppError(
                    400,
                    "INVALID_IDEMPOTENCY_KEY",
                    "A valid Idempotency-Key is required"
                );
            }

            const validation = createOrderSchema.safeParse(
                req.body
            );

            if (!validation.success) {
                throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    validation.error.issues[0].message
                );
            }

            const result = await createOrder(
                req.user.id,
                validation.data,
                key
            );

            res.set(
                "Idempotency-Replayed",
                String(result.replayed)
            );

            return res
                .status(result.replayed ? 200 : 201)
                .json(result.order);

        } catch (error) {
            next(error);
        }
    }
);

// Get order
router.get("/:id", async (req, res, next) => {
    try {
        const validation = orderIdSchema.safeParse(
            req.params.id
        );

        if (!validation.success) {
            throw new AppError(
                400,
                "INVALID_ORDER_ID",
                "Invalid order ID"
            );
        }

        const order = await getOrder(
            req.params.id,
            req.user
        );

        return res.status(200).json(order);

    } catch (error) {
        next(error);
    }
});

// Update order status
router.post("/:id/status", async (req, res, next) => {
    try {
        const idValidation = orderIdSchema.safeParse(
            req.params.id
        );

        if (!idValidation.success) {
            throw new AppError(
                400,
                "INVALID_ORDER_ID",
                "Invalid order ID"
            );
        }

        const validation = updateStatusSchema.safeParse(
            req.body
        );

        if (!validation.success) {
            throw new AppError(
                400,
                "INVALID_STATUS",
                "Invalid order status"
            );
        }

        const order = await updateOrderStatus(
            req.params.id,
            validation.data.status,
            req.user
        );

        return res.status(200).json(order);

    } catch (error) {
        next(error);
    }
});

module.exports = router;