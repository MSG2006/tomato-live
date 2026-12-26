const express = require("express");

const app = express();

app.disable("x-powered-by");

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

// Root endpoint
app.get("/", (req, res) => {
    res.status(200).json({
        name: "Tomato Live",
        description: "Order dispatch and live tracking backend",
        version: "1.0.0",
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