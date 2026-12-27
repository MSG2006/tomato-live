// Usage: npm run simulate -- 300. Use a local test database with no unrelated jobs nearby.
const {call,ready,status,sleep,ping,offers,accept}=require("./client");
const assert=require("node:assert/strict");
const count=Number(process.argv[2] || 200);
const near={lat:16+Math.random(),lng:78+Math.random()};
const ids=new Set();
const start=Date.now();
const elapsed=()=>Date.now()-start;
async function mapLimit(items,n,fn) {
    let cursor=0;
    await Promise.all(Array.from({length:n},async()=>{
        while(cursor<items.length) {const i=cursor++;await fn(items[i],i);}
    }));
}
async function main() {
    assert(Number.isInteger(count)&&count>0&&count<=1000);
    const {riders,restaurants,customers}=await call("/eval/actors",null,
        {riders:100,restaurants:5,customers:count,near,rider_capacity:2});
    let pings=0,peak=0;
    async function move() {
        const t=elapsed()/60000;
        await mapLimit(riders,15,async(r,i)=>{
            await ping(r,{lat:near.lat+0.003*Math.sin(t+i),lng:near.lng+0.003*Math.cos(t+i)});
            pings++;
        });
    }
    await move();
    let lastMove=elapsed();
    const created=new Set();
    const producer=mapLimit(customers,16,async(c,i)=>{
        const order=await ready(c,restaurants[i%5],near);
        created.add(order.id);
    });
    async function deliver(r) {
        const batch=await offers(r);
        assert(batch.length<=r.capacity,"too many live offers");
        peak=Math.max(peak,batch.length);
        const mine=await Promise.all(batch.map(async o=>{
            await accept(r,o,200);
            assert(!ids.has(o.order_id),"duplicate assignment");
            ids.add(o.order_id);
            return o.order_id;
        }));
        await Promise.all(mine.map(id=>status(id,r,"PICKED_UP")));
        await sleep(150);
        await Promise.all(mine.map(id=>status(id,r,"DELIVERED")));
    }
    const consumer=async()=>{
        while(ids.size<count && elapsed()<120000) {
            if(elapsed()-lastMove>=4800) { lastMove=elapsed(); await move(); }
            await mapLimit(riders,15,deliver);
            await sleep(500);
        }
    };
    await Promise.all([producer,consumer()]);
    assert.deepEqual(ids,created);
    assert.equal(ids.size,count);
    console.log(JSON.stringify({orders:count,riders:riders.length,pings,peakOffersPerRider:peak,
        deliveries:ids.size,duplicateAssignments:0,elapsedMs:elapsed()}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
