const express = require("express");
const { z } = require("zod");

const { createActors } = require("./eval.service");

const router = express.Router();

const actorSchema = z.object({
    riders: z.number().int().min(0).max(1000),

    restaurants: z.number().int().min(0).max(1000),

    customers: z.number().int().min(0).max(1000),

    near: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180)
    }),

    rider_capacity: z.number()
        .int()
        .min(1)
        .max(100)
        .default(2)
}).refine(
    data => (
        data.riders +
        data.restaurants +
        data.customers
    ) > 0,
    {
        message: "At least one actor is required"
    }
);

router.post("/actors", async (req, res, next) => {
    try {
        if (process.env.ENABLE_EVAL !== "true") {
            return res.status(404).json({
                success: false,
                error: {
                    code: "ROUTE_NOT_FOUND",
                    message: "Evaluation endpoint disabled"
                }
            });
        }

        const validation = actorSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                success: false,
                error: {
                    code: "VALIDATION_ERROR",
                    message: "Invalid actor details",
                    details: validation.error.issues
                }
            });
        }

        const actors = await createActors(validation.data);

        return res.status(201).json(actors);

    } catch (error) {
        next(error);
    }
});

module.exports = router;