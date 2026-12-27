const {z} = require("zod");
const {ownedOrder,view} = require("../tracking/live");
const AppError = require("../../utils/AppError");

// Tiny offline multinomial naive Bayes model. It chooses a tool, never a status.
const samples = {
    get_order_status: [
        "where is my order", "what is the status of my delivery", "track my food",
        "where is the rider", "how long until it arrives", "what is my eta",
        "when will my order arrive", "show location", "has it been picked up"
    ],
    get_delay_reason: [
        "why is it late", "why is my order late", "what caused the delay",
        "my food is delayed", "what is taking so long", "why still waiting",
        "where is my late delivery", "why is my rider stuck", "why hasn't it arrived"
    ]
};
const tokens = text => text.toLowerCase().match(/[a-z]+/g) || [];
const vocabulary = new Set(tokens(Object.values(samples).flat().join(" ")));
const model = Object.entries(samples).map(([tool,examples])=>{
    const words=tokens(examples.join(" "));
    const counts=new Map();
    for (const word of words) counts.set(word,(counts.get(word)||0)+1);
    return {tool,counts,total:words.length};
});
function classify(question) {
    const words=tokens(question).filter(word=>vocabulary.has(word));
    const score = m => words.reduce((s,w)=>s+Math.log(((m.counts.get(w)||0)+1)/
        (m.total+vocabulary.size)),0);
    return score(model[1])>score(model[0]) ? model[1].tool : model[0].tool;
}

function delayReason(row) {
    if (["CANCELLED","DELIVERED"].includes(row.status)) return "CLOSED";
    if(row.payment_status!=="PAID") return "PAYMENT_PENDING";
    if(row.status==="PLACED") return "AWAITING_RESTAURANT";
    if(row.status==="ACCEPTED") return "PREPARATION";
    if(!row.rider_id) return "AWAITING_RIDER";
    if(!row.fresh) return "STALE_LOCATION";
    if(row.status==="READY") return "AWAITING_PICKUP";
    return "IN_TRANSIT";
}
const details = {
    PAYMENT_PENDING:"Payment has not been confirmed.",
    AWAITING_RESTAURANT:"Payment is confirmed. The restaurant has yet to accept.",
    PREPARATION:"The restaurant accepted the order and has not marked it ready.",
    AWAITING_RIDER:"Food is ready. No rider has accepted yet.",
    STALE_LOCATION:"The assigned rider has no fresh location update.",
    AWAITING_PICKUP:"A rider is assigned. Pickup has not been recorded.",
    IN_TRANSIT:"The rider picked up the order.",
    CLOSED:"This order is closed."
};
const tools={
    get_order_status:async(id,user)=>({row:await ownedOrder(id,user)}),
    get_delay_reason:async(id,user)=>{
        const row=await ownedOrder(id,user);
        const since=row.picked_up_at || row.assigned_at || row.ready_at || row.updated_at;
        return {row,stage_minutes:Math.max(0,Math.floor((Date.now()-since.getTime())/60000))};
    }
};
const input=z.object({order_id:z.string().uuid(),question:z.string().trim().min(1).max(500)});
async function ask(req,res) {
    const parsed=input.safeParse({...req.body,question:req.body?.question ?? req.body?.message});
    if(!parsed.success) throw new AppError(400,"INVALID_QUESTION","Provide order_id and question");
    const {order_id,question}=parsed.data;
    const tool=classify(question);
    const {row,stage_minutes}=await tools[tool](order_id,req.user);
    const snapshot=view(row);
    const reason=delayReason(row);
    const answer=["Order status: "+row.status+".",details[reason]];
    if(snapshot.eta_minutes>0) answer.push("Estimated arrival in "+snapshot.eta_minutes+" min.");
    if(tool==="get_delay_reason" && reason!=="CLOSED") {
        answer.push("Current stage: "+stage_minutes+" min. No promised arrival time is recorded to confirm a delay.");
    }
    res.json({...snapshot,answer:answer.join(" "),delay_reason:reason,stage_minutes,tool_calls:[tool]});
}
module.exports={ask,classify,delayReason};
