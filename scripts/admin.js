// Run only in a trusted server terminal. No public admin registration.
require("dotenv").config({quiet:true});
const {pool}=require("../src/config/database");
const {generateToken}=require("../src/utils/jwt");
pool.query("INSERT INTO users(name,role) VALUES ('Local operator','admin') RETURNING id,role")
    .then(({rows})=>console.log(generateToken(rows[0])))
    .catch(err=>{console.error(err.code);process.exitCode=1;})
    .finally(()=>pool.end());
