const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing");
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

pool.on("error", (error) => {
    console.error("Database error:", error.code);
});

async function testDatabaseConnection() {
    const result = await pool.query(`
        SELECT
            NOW() AS current_time,
            PostGIS_Version() AS postgis_version
    `);

    console.log("PostgreSQL connected successfully");
    console.log("Database time:", result.rows[0].current_time);
    console.log("PostGIS version:", result.rows[0].postgis_version);
}

module.exports = {
    pool,
    testDatabaseConnection
};