require("dotenv").config({quiet:true});
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { pool } = require("../src/config/database");

async function install() {
    const sql = readFileSync(join(__dirname,"../database/dispatch.sql"),"utf8");
    await pool.query(sql);
    console.log("Dispatch SQL installed");
}
install().catch(e=>{ console.error(e.code,e.message); process.exitCode=1; })
    .finally(()=>pool.end());
