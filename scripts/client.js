require("dotenv").config({quiet:true});
const {randomUUID,createHmac}=require("node:crypto");
const {setTimeout:sleep}=require("node:timers/promises");
const base="http://127.0.0.1:"+(process.env.PORT||5000)+"/api";
function signed(body) {
    const t=Math.floor(Date.now()/1000);
    const sig=createHmac("sha256",process.env.WEBHOOK_SECRET).update(t+"."+JSON.stringify(body)).digest("hex");
    return {"X-Signature":"t="+t+",v1="+sig};
}
async function call(path,user,data,headers={},expected) {
    const res=await fetch(base+path,{
        method:data===undefined?"GET":"POST",signal:AbortSignal.timeout(20000),
        headers:{"Content-Type":"application/json",...(user&&{Authorization:"Bearer "+user.token}),...headers},
        body:JSON.stringify(data)
    });
    const result=await res.json();
    if(expected ? res.status!==expected : !res.ok)
        throw Error(path+" "+res.status+" "+(result.error?.code||"unexpected success"));
    return result;
}
const status=(order,user,value)=>call("/orders/"+order+"/status",user,{status:value});
const pay=async order=>{
    const event={id:randomUUID(),type:"payment.succeeded",data:{order_id:order.id,amount:order.total}};
    return call("/payments/webhook",null,event,signed(event));
};
const meal=(shop,near)=>({restaurant_id:shop.id,items:[{name:"Rice",price:75,quantity:2}],delivery_location:near});
async function ready(customer,shop,near) {
    const order=await call("/orders",customer,meal(shop,near),{"Idempotency-Key":randomUUID()});
    await pay(order);
    await status(order.id,shop,"ACCEPTED");
    return status(order.id,shop,"READY");
}
const ping=(rider,point)=>call("/riders/"+rider.id+"/location",rider,point);
const offers=async rider=>(await call("/riders/"+rider.id+"/offers",rider)).offers;
const accept=(rider,offer,expected)=>call("/riders/"+rider.id+"/offers/"+offer.offer_id+"/accept",rider,{}, {},expected);
module.exports={call,base,meal,pay,status,ready,sleep,ping,offers,accept};
