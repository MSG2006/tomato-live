const { z } = require("zod");

const locationSchema = z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180)
});

const itemSchema = z.object({
    name: z.string().trim().min(1).max(150),
    quantity: z.number().int().min(1).max(100),
    price: z.number().positive().max(1000000)
        .refine(
            value => Math.abs(
                value * 100 - Math.round(value * 100)
            ) < 0.000001,
            "Maximum two decimal places allowed"
        )
});

const createOrderSchema = z.object({
    restaurant_id: z.string().uuid(),

    items: z.array(itemSchema).min(1).max(100),

    delivery_location: locationSchema
});

const updateStatusSchema = z.object({
    status: z.enum([
        "ACCEPTED",
        "READY",
        "PICKED_UP",
        "DELIVERED",
        "CANCELLED"
    ])
});

const orderIdSchema = z.string().uuid();

module.exports = {
    createOrderSchema,
    updateStatusSchema,
    orderIdSchema
};