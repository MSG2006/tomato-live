require("dotenv").config();

const app = require("./app");

const {
    pool,
    testDatabaseConnection
} = require("./config/database");

const PORT = Number(process.env.PORT) || 5000;

let server;
let stopDispatch;

async function startServer() {
    try {
        await require("./config/setup")();
        await testDatabaseConnection();
        stopDispatch = require("./workers/dispatch").startDispatch();

        server = app.listen(PORT, "0.0.0.0", () => {
            console.log("--------------------------------");
            console.log("Tomato Live Backend");
            console.log(`Server running on port ${PORT}`);
            console.log(`Environment: ${process.env.NODE_ENV}`);
            console.log("--------------------------------");
        });
    } catch (error) {
        console.error(
            "Database connection failed:",
            error.code || error.name
        );

        await pool.end();
        process.exit(1);
    }
}

function shutdown(signal) {
    stopDispatch?.();
    require("./modules/tracking/live").closeStreams();
    console.log(`${signal} received. Closing server...`);

    if (!server) {
        process.exit(0);
    }

    server.close(async () => {
        await pool.end();

        console.log("Database connections closed");
        console.log("Server closed successfully");

        process.exit(0);
    });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

startServer();