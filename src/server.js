require("dotenv").config();

const app = require("./app");

const PORT = Number(process.env.PORT) || 5000;

const server = app.listen(PORT, "0.0.0.0", () => {
    console.log("--------------------------------");
    console.log("Tomato Live Backend");
    console.log(`Server running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV}`);
    console.log("--------------------------------");
});

function shutdown(signal) {
    console.log(`${signal} received. Closing server...`);

    server.close(() => {
        console.log("Server closed successfully");
        process.exit(0);
    });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));