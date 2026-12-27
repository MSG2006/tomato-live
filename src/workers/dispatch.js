const { pool } = require("../config/database");

function startDispatch() {
    const radius = Math.round(Number(process.env.DISPATCH_RADIUS_KM || 5) * 1000);
    if (!Number.isSafeInteger(radius) || radius < 1 || radius > 20000000) {
        throw new Error("Invalid DISPATCH_RADIUS_KM");
    }
    let stopped = false;
    let timer;
    async function run() {
        let wait = 750;
        try {
            const result = await pool.query(
                "SELECT tomato_dispatch_batch($1::integer, 25) AS jobs", [radius]
            );
            if (result.rows[0].jobs === 25) wait = 10;
        } catch (err) {
            console.error("Dispatch worker:", err.code, err.message);
            wait = 3000;
        }
        if (!stopped) timer = setTimeout(run, wait);
    }
    run();
    return () => { stopped = true; clearTimeout(timer); };
}
module.exports = { startDispatch };
