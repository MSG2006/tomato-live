// Shared shapes keep Swagger UI and the evaluation contract in sync.
const str = {type:"string"}, id={...str,format:"uuid"}, num={type:"number"};
const integer = {type:"integer",minimum:0};
const array=items=>({type:"array",items});
const obj=(properties,required=Object.keys(properties))=>({type:"object",properties,required});
const point=obj({lat:{...num,minimum:-90,maximum:90},lng:{...num,minimum:-180,maximum:180}});
const actor=obj({id,token:str});
const order=obj({id,status:str,total:num,payment_status:str,rider_id:{...id,nullable:true}});
const tracking=obj({order_id:id,status:str,payment_status:str,rider_id:{...id,nullable:true},
    rider_location:{...point,nullable:true},eta_minutes:{...integer,nullable:true}});
const paths={};
const content=(schema,type="application/json")=>({[type]:{schema}});
function add(method,path,summary,response,body,options={}) {
    const params=[...path.matchAll(/\{(\w+)\}/g)].map(([,name])=>({name,in:"path",required:true,schema:id}));
    if(options.header)params.push({name:options.header,in:"header",required:true,schema:str});
    paths[path]??={};
    paths[path][method]={summary,description:options.help||"",parameters:params,
        security:options.open?[]:[{bearer:[]}],
        ...(body && {requestBody:{required:true,content:content(body)}}),
        responses:{
            [options.code||200]:{description:"Success",content:content(response,options.type)},
            ...(options.replay && {200:{description:"Replayed order",content:content(order)}}),
            default:{description:"Validation, access, conflict or service error",
                content:content(obj({success:{type:"boolean"},error:obj({code:str,message:str})}))}
        }};
}
add("get","/health","Process health",obj({status:str}),null,{open:true});
add("post","/api/eval/actors","Create test users when ENABLE_EVAL is true",
    obj({riders:array(obj({id,token:str,capacity:integer})),restaurants:array(actor),customers:array(actor)}),
    {...obj({riders:integer,restaurants:integer,customers:integer,near:point,rider_capacity:{...integer,minimum:1,default:2}},
        ["riders","restaurants","customers","near"]),example:{riders:2,restaurants:1,customers:1,near:{lat:26.1862,lng:91.6916},rider_capacity:2}},
    {open:true,code:201});
add("get","/api/auth/me","Inspect your token",obj({user:obj({id,role:str})}));
add("get","/api/admin/check","Check admin privileges",obj({message:str}));
add("post","/api/orders","Customer creates an order",order,obj({restaurant_id:id,
    items:array(obj({name:str,quantity:{...integer,minimum:1},price:{...num,example:250}})),delivery_location:point}),
    {code:201,header:"Idempotency-Key",replay:true,help:"Use a fresh key per order. Prices are INR. Reuse the same key and body for a retry."});
add("get","/api/orders/{id}","Read an order you own or serve",order);
add("post","/api/orders/{id}/status","Change order status",order,
    obj({status:{...str,enum:["ACCEPTED","READY","PICKED_UP","DELIVERED","CANCELLED"]}}),
    {help:"Restaurant accepts after payment and marks ready. Assigned rider picks up and delivers. Customer or restaurant can cancel through ACCEPTED."});
add("post","/api/payments/webhook","Verify mock payment",obj({order_id:id,payment_status:str}),
    obj({id:str,type:{...str,enum:["payment.succeeded"]},data:obj({order_id:id,amount:num})}),
    {open:true,header:"X-Signature",help:"t=unixSeconds,v1=hex HMAC-SHA256 over timestamp, period, exact JSON bytes. Five-minute window. Use scripts/check-payment.js."});
add("post","/api/riders/{id}/location","Rider location every five seconds",obj({rider_id:id,lat:num,lng:num}),point);
add("get","/api/riders/{id}/offers","Rider's live offers",obj({offers:array(obj({offer_id:id,order_id:id}))}));
add("post","/api/riders/{id}/offers/{offerId}/accept","Accept within 30 seconds",obj({order_id:id,rider_id:id,status:str}));
add("get","/api/orders/{id}/track","Customer tracking stream",tracking,null,
    {type:"text/event-stream",help:"Use curl -N with Authorization: Bearer TOKEN. Each data frame contains a JSON snapshot. Ends on delivery or cancellation."});
add("post","/api/support/ask","Customer order and delay support",
    obj({...tracking.properties,answer:str,delay_reason:str,tool_calls:array(str)}),
    obj({order_id:id,question:{...str,example:"Why is it late?"}}));
module.exports={openapi:"3.0.3",info:{title:"Tomato Live",version:"1.0.0",
    description:"Create evaluation actors, copy a token into Authorize, then try the matching role. Use a customer token for support and tracking."},
    components:{securitySchemes:{bearer:{type:"http",scheme:"bearer",bearerFormat:"JWT"}}},paths};
