const { pool } = require("../../config/database");
const AppError = require("../../utils/AppError");
const { orderIdSchema } = require("../orders/order.validation");

// One snapshot for each distinct order. Every subscriber is authorized before joining.
async function snapshots(ids) {
    const { rows } = await pool.query(`
        SELECT o.id AS order_id, o.customer_id, o.status, o.payment_status, o.rider_id,
               o.created_at, o.updated_at, o.ready_at, o.assigned_at, o.picked_up_at,
               l.updated_at AS last_ping,
               l.updated_at > clock_timestamp()-interval '60 seconds' AS fresh,
               ST_Y(l.location::geometry) AS lat, ST_X(l.location::geometry) AS lng,
               CASE WHEN o.status='PICKED_UP' THEN ST_Distance(l.location,o.delivery_location)
                    WHEN o.status='READY' THEN ST_Distance(l.location,s.location)
                         + ST_Distance(s.location,o.delivery_location) END AS metres
          FROM orders o JOIN restaurants s ON s.id=o.restaurant_id
          LEFT JOIN rider_locations l ON l.rider_id=o.rider_id
         WHERE o.id=ANY($1::uuid[])`, [ids]);
    return rows;
}

async function ownedOrder(id, user) {
    if (!orderIdSchema.safeParse(id).success) throw new AppError(400,"INVALID_ORDER_ID","Invalid order ID");
    const [row] = await snapshots([id]);
    if (!row) throw new AppError(404,"ORDER_NOT_FOUND","Order does not exist");
    if (user.role !== "admin" && user.id !== row.customer_id) {
        throw new AppError(403,"FORBIDDEN","This order belongs to another customer");
    }
    return row;
}

function view(row) {
    const visible = row.fresh && ["READY","PICKED_UP"].includes(row.status) && row.rider_id;
    // 20 km/h with a 1.25 route multiplier. Include a two-minute stop before pickup.
    const eta = Math.max(1, Math.ceil(row.metres * 1.25 * 60 / 20000)) + (row.status==="READY" ? 2 : 0);
    return {
        order_id:row.order_id, status:row.status, payment_status:row.payment_status,
        rider_id:row.rider_id, updated_at:row.updated_at,
        rider_location:visible ? {lat:row.lat,lng:row.lng,updated_at:row.last_ping} : null,
        eta_minutes:row.status==="DELIVERED" ? 0 : visible ? eta : null
    };
}

const streams = new Set();
function send(stream,row) {
    const data = JSON.stringify(view(row));
    if (data === stream.previous || stream.res.destroyed) return;
    if (stream.res.writableNeedDrain) return stream.res.end();
    stream.previous=data;
    stream.res.write("data: "+data+"\n\n");
    if (["DELIVERED","CANCELLED"].includes(row.status)) stream.res.end();
}

let busy=false;
async function refresh() {
    if (busy || !streams.size) return;
    busy=true;
    try {
        const active=[...streams];
        const rows=await snapshots([...new Set(active.map(s=>s.id))]);
        const byId=new Map(rows.map(r=>[r.order_id,r]));
        for (const s of active) {
            if (!streams.has(s)) continue;
            const row=byId.get(s.id);
            if (!row || row.customer_id!==s.owner || Date.now()>=s.expires) s.res.end();
            else send(s,row);
        }
    } catch (err) { console.error("Tracking refresh failed",err.code); }
    finally { busy=false; }
}
setInterval(refresh,750).unref();
setInterval(()=>{
    for(const s of streams) if (!s.res.writableNeedDrain) s.res.write(": heartbeat\n\n");
},15000).unref();

async function track(req,res) {
    const row=await ownedOrder(req.params.id,req.user);
    if (res.destroyed) return;
    res.set({"Content-Type":"text/event-stream","Cache-Control":"no-cache, no-transform",
        "X-Accel-Buffering":"no"});
    res.flushHeaders();
    const stream={res,id:row.order_id,owner:row.customer_id,expires:req.user.expires};
    streams.add(stream);
    res.on("close",()=>streams.delete(stream));
    send(stream,row);
}
function closeStreams(){ for (const stream of streams) stream.res.end(); }
module.exports={track,ownedOrder,view,closeStreams};
