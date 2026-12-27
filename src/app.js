const express = require("express");
const AppError = require("./utils/AppError");
const evalRoutes = require("./modules/eval/eval.routes");
const orderRoutes = require("./modules/orders/order.routes");
const paymentWebhook = require("./modules/payments/webhook");
const {
    authenticate,
    authorize
} = require("./middleware/auth");


const app = express();

app.disable("x-powered-by");
if (process.env.TRUST_PROXY_HOPS === "1") app.set("trust proxy",1);

// Parse JSON request bodies
app.use(
    express.json({
        limit: "100kb",
        verify: (req, res, buffer) => {
            if (req.path === "/api/payments/webhook") {
                req.rawBody = buffer;
            }
        }
    })
);
app.use("/api/orders", orderRoutes);
app.use("/api/riders", require("./modules/riders/rider.routes"));
app.post("/api/payments/webhook", paymentWebhook);
const {rateLimit} = require("express-rate-limit");
const {ask} = require("./modules/support/ask");
const swagger = require("swagger-ui-express");
const spec = require("./openapi");
app.get("/openapi.json", (req,res) => res.json(spec));
app.use("/docs", swagger.serve, swagger.setup(spec));

const limit = (max, byUser = false) => rateLimit({
    windowMs: 60000, limit: max, standardHeaders: true, legacyHeaders: false,
    ...(byUser && {keyGenerator: req => req.user.id}),
    message: {success:false, error:{code:"RATE_LIMITED",message:"Retry in a minute"}}
});
app.post("/api/support/ask",authenticate,authorize("customer","admin"),limit(30,true),ask);

// Root endpoint
app.get("/tracker", (req,res) => res.sendFile(__dirname + "/tracker.html"));
app.get("/", (req, res) => {
    if (req.accepts(["json", "html"]) === "html") return res.sendFile(__dirname + "/tracker.html");
    res.status(200).json({
        name: "Tomato Live",
        description: "Order dispatch and live tracking backend",
        version: "1.0.0", docs: "/docs",
        status: "running"
    });
});

// Health check endpoint
app.get("/health", (req, res) => {
    res.status(200).json({
        success: true,
        status: "healthy",
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
    });
});

// Evaluation routes
app.use("/api/eval", limit(120), evalRoutes);

// Verify authenticated user
app.get("/api/auth/me", authenticate, (req, res) => {
    res.status(200).json({
        success: true,
        user: req.user
    });
});

// Verify admin authorization
app.get(
    "/api/admin/check",
    authenticate,
    authorize("admin"),
    (req, res) => {
        res.status(200).json({
            success: true,
            message: "Admin access granted"
        });
    }
);

// Handle unknown endpoints
app.use((req, res) => {
    res.status(404).json({
        success: false,
        error: {
            code: "ROUTE_NOT_FOUND",
            message: "Requested endpoint does not exist"
        }
    });
});

// Centralized error handling
app.use((err, req, res, next) => {

    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            success: false,
            error: {
                code: err.code,
                message: err.message
            }
        });
    }

    if (err.type === "entity.parse.failed") {
        return res.status(400).json({
            success: false,
            error: {
                code: "INVALID_JSON",
                message: "Invalid JSON request body"
            }
        });
    }

    if (err.type === "entity.too.large") {
        return res.status(413).json({
            success: false,
            error: {
                code: "PAYLOAD_TOO_LARGE",
                message: "Request body exceeds the allowed size"
            }
        });
    }

    console.error(err.message);

    res.status(500).json({
        success: false,
        error: {
            code: "INTERNAL_SERVER_ERROR",
            message: "Something went wrong"
        }
    });
});

module.exports = app;