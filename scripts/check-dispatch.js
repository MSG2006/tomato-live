// Local integration test. Creates disposable actors and three paid mock orders.
// Use --timeout to also wait for offer rotation. Requires the API and worker.
require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { createHmac, randomUUID } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const origin = "http://127.0.0.1:" + (process.env.PORT || 5000) + "/api";
const near = { lat: 20 + Math.random(), lng: 76 + Math.random() };
let interval;
async function call(path, actor, data, headers = {}, allowConflict = false) {
    const response = await fetch(origin + path, {
        method: data === undefined ? "GET" : "POST",
        headers: {
            "Content-Type": "application/json",
            ...(actor && { Authorization: "Bearer " + actor.token }), ...headers
        },
        body: JSON.stringify(data), signal: AbortSignal.timeout(15000)
    });
    const result = await response.json();
    if (allowConflict && [200,409].includes(response.status)) return response.status;
    if (!response.ok) throw new Error(path + " " + response.status + " " + result.error?.code);
    return result;
}
async function main() {
    assert(process.env.WEBHOOK_SECRET, "Missing WEBHOOK_SECRET");
    const actors = await call("/eval/actors", null, {
        riders: 2, restaurants: 1, customers: 1, rider_capacity: 1, near
    });
    const [a,b] = actors.riders;
    const shop = actors.restaurants[0], customer = actors.customers[0];
    const path = r => "/riders/" + r.id;
    // The evaluation service places the restaurant within 200 m of near.
    const ping = () => Promise.all([
        call(path(a)+"/location",a,near),
        call(path(b)+"/location",b,{...near, lat: near.lat + 0.009})
    ]);
    await ping();
    interval = setInterval(() => ping().catch(e => console.error(e.message)), 5000);
    async function ready() {
        const order = await call("/orders",customer,{
            restaurant_id: shop.id, delivery_location: near,
            items: [{ name:"Test meal", price:50, quantity:1 }]
        },{"Idempotency-Key":randomUUID()});
        const event = { id:randomUUID(), type:"payment.succeeded",
            data:{ order_id:order.id, amount:order.total } };
        const t = Math.floor(Date.now()/1000);
        const sig = createHmac("sha256",process.env.WEBHOOK_SECRET)
            .update(t+"."+JSON.stringify(event)).digest("hex");
        await call("/payments/webhook",null,event,{"X-Signature":"t="+t+",v1="+sig});
        for (const status of ["ACCEPTED","READY"]) {
            await call("/orders/"+order.id+"/status",shop,{status});
        }
        return order.id;
    }
    const offers = async r => (await call(path(r)+"/offers",r)).offers;
    async function waitFor(r,id,ms=15000) {
        const end=Date.now()+ms;
        while(Date.now()<end) {
            const offer=(await offers(r)).find(p=>p.order_id===id);
            if(offer) return offer.offer_id;
            await sleep(500);
        }
        throw Error("Offer timeout for "+id+". Check the worker and SQL setup.");
    }
    const accept = (r,id) => call(path(r)+"/offers/"+id+"/accept",r,{}, {},true);
    const finish = async (r,id) => {
        for(const status of ["PICKED_UP","DELIVERED"]) {
            await call("/orders/"+id+"/status",r,{status});
        }
    };
    const first = await ready();
    let rider=a, other=b, offer=await waitFor(a,first);
    console.log("PASS nearest rider");
    if(process.argv.includes("--timeout")) {
        console.log("Waiting for the 30-second offer to expire...");
        const next=await waitFor(b,first,45000);
        assert.equal(await accept(a,offer),409);
        console.log("PASS reassignment and late rejection");
        rider=b; other=a; offer=next;
    }
    const results=await Promise.all([accept(rider,offer),accept(rider,offer)]);
    assert.deepEqual(results.sort(),[200,409]);
    assert.equal((await call("/orders/"+first,customer)).rider_id,rider.id);
    console.log("PASS same offer, two requests, one assignment");
    const second=await ready();
    assert.equal(await accept(other,await waitFor(other,second)),200);
    const third=await ready();
    await sleep(3000);
    assert.equal((await call("/orders/"+third,customer)).rider_id,null);
    for(const r of [a,b]) assert(!(await offers(r)).some(p=>p.order_id===third));
    console.log("PASS both riders full, third order waits");
    await finish(rider,first);
    assert.equal(await accept(rider,await waitFor(rider,third)),200);
    await finish(other,second);
    await finish(rider,third);
    console.log("PASS released capacity reused, three deliveries complete");
}
main().catch(e=>{console.error(e.message);process.exitCode=1;})
    .finally(()=>clearInterval(interval));
