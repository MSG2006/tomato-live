const fs = require('node:fs');
const path = require('node:path');
const {pool} = require('./database');

async function setup() {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(800243817)");
        const read = file => fs.readFileSync(path.join(__dirname,'../../database',file),'utf8')
            .replace(/^\s*BEGIN;/im,'').replace(/COMMIT;\s*$/i,'');
        const {rows} = await client.query("SELECT to_regclass('public.orders') AS orders");
        if (!rows[0].orders) await client.query(read('schema.sql'));
        await client.query(read('dispatch.sql'));
        await client.query("COMMIT");
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally { client.release(); }
}
module.exports = setup;
