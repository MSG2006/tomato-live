// Run against the local development API only. Creates isolated evaluation records.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {call,base,meal,pay,status,ready,sleep,ping,offers,accept}=require("../scripts/client");

async function actors(lat,capacity=1) {
    const near={lat,lng:60+Math.random()};
    const {riders,restaurants,customers}=await call("/eval/actors",null,{
        riders:2,restaurants:1,customers:2,near,rider_capacity:capacity
    });
    return {near,r:riders[0],r2:riders[1],shop:restaurants[0],c:customers[0],other:customers[1]};
}
async function waitOffer(r,id) {
    for(let i=0;i<50;i++){
        const found=(await offers(r)).find(o=>o.order_id===id);
        if (found) return found;
        await sleep(200);
    }
    throw Error("Expected offer missing");
}
async function stream(id,c) {
    const response=await fetch(base+"/orders/"+id+"/track",{
        headers:{Authorization:"Bearer "+c.token},signal:AbortSignal.timeout(25000)
    });
    assert.match(response.headers.get("content-type"),/text\/event-stream/);
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer="";
    return async predicate=>{
        for(;;) {
            const split=buffer.indexOf("\n\n");
            if(split>=0){
                const block=buffer.slice(0,split);
                buffer=buffer.slice(split+2);
                if(block.startsWith("data: ")){
                    const data=JSON.parse(block.slice(6));
                    if(predicate(data)) return data;
                }
            } else {
                const {done,value}=await reader.read();
                assert(!done,"Stream closed before expected event");
                buffer+=value;
            }
        }
    };
}
test("docs, auth and malformed requests",async()=>{
    assert.equal((await fetch(base+"/../docs/")).status,200);
    const spec=await (await fetch(base+"/../openapi.json")).json();
    assert(spec.paths["/api/payments/webhook"]);
    await call("/auth/me",null,undefined,{},401);
    await call("/eval/actors",null,{riders:-2},{},400);
});

test("12 concurrent retries, body conflict, owner isolation, payment gate and cancellation",async()=>{
    const {c,other,shop,near}=await actors(25);
    const body=meal(shop,near), headers={"Idempotency-Key":randomUUID()};
    const list=await Promise.all(Array.from({length:12},()=>call("/orders",c,body,headers)));
    assert.equal(new Set(list.map(o=>o.id)).size,1);
    const {id}=list[0];
    const path="/orders/"+id;
    await call("/orders",c,{...body,delivery_location:{lat:0,lng:0}},headers,409);
    await call(path,other,undefined,{},403);
    await call(path+"/track",other,undefined,{},403);
    await call(path+"/status",shop,{status:"ACCEPTED"},{},409);
    await call(path+"/status",shop,{status:"READY"},{},409);
    await call("/support/ask",other,{order_id:id,question:"where is my order?"},{},403);
    await status(id,c,"CANCELLED");
    await call(path+"/status",shop,{status:"ACCEPTED"},{},409);
});

test("SSE movement and ETA, protected offers, grounded support, end of delivery",async()=>{
    const {c,shop,r,r2,near}=await actors(27);
    await ping(r,near);
    await ping(r2,{...near,lat:near.lat+0.1});
    await call("/riders/"+r.id+"/location",r2,near,{},403);
    const order=await ready(c,shop,near);
    const next=await stream(order.id,c);
    await next(d=>d.status==="READY");
    const offer=await waitOffer(r,order.id);
    await accept(r2,offer,404);
    await accept(r,offer,200);
    await next(d=>d.rider_id===r.id);
    await status(order.id,r,"PICKED_UP");
    await ping(r,{...near,lat:near.lat+0.018});
    const far=await next(d=>d.status==="PICKED_UP"&&d.eta_minutes>=5);
    await ping(r,near);
    const close=await next(d=>d.eta_minutes===1);
    assert(far.rider_location.lat>close.rider_location.lat);
    for (const [question,tool] of [["Where is my order?","get_order_status"],["Why is it late?","get_delay_reason"]]) {
        const answer=await call("/support/ask",c,{order_id:order.id,question});
        assert.equal(answer.status,"PICKED_UP");
        assert.equal(answer.tool_calls[0],tool);
        assert.equal(answer.delay_reason,"IN_TRANSIT");
    }
    await status(order.id,r,"DELIVERED");
    const end=await next(d=>d.status==="DELIVERED");
    assert.equal(end.rider_location,null);
    assert.equal(end.eta_minutes,0);
});

test("support rate limit applies per customer",async()=>{
    const {c,other}=await actors(29);
    for(let i=0;i<30;i++) await call("/support/ask",c,{},{},400);
    await call("/support/ask",c,{},{},429);
    await call("/support/ask",other,{},{},400);
});

test("60 seconds of silence excludes the nearest rider and late offers do not consume capacity",async()=>{
    const {pool}=require("../src/config/database");
    try {
        const {c,r,r2,near,shop}=await actors(32);
        await ping(r,near);
        await ping(r2,{...near,lat:near.lat+0.01});
        await pool.query("UPDATE rider_locations SET updated_at=now()-interval '61 seconds' WHERE rider_id=$1",[r.id]);
        const order=await ready(c,shop,near);
        const offer=await waitOffer(r2,order.id);
        assert.deepEqual(await offers(r),[]);
        await pool.query("UPDATE rider_offers SET created_at=now()-interval '40 seconds', expires_at=now()-interval '10 seconds' WHERE id=$1",[offer.offer_id]);
        await accept(r2,offer,409);
        const result=await pool.query("SELECT active_orders FROM riders WHERE id=$1",[r2.id]);
        assert.equal(result.rows[0].active_orders,0);
        await pool.query("UPDATE dispatch_jobs SET run_at=now() WHERE order_id=$1",[order.id]);
        await ping(r,near);
        await accept(r,await waitOffer(r,order.id),200);
        await status(order.id,r,"PICKED_UP");
        await status(order.id,r,"DELIVERED");
    } finally { await pool.end(); }
});
