// Run against one fresh, unpaid local test order. This marks the order PAID.
require("dotenv").config({ quiet: true });
const { createHmac, randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const [order_id, total] = process.argv.slice(2);
const amount = Number(total);
const secret = process.env.WEBHOOK_SECRET;
const url = "http://127.0.0.1:" + (process.env.PORT || 5000) + "/api/payments/webhook";

function signed(value, offset = 0) {
    const body = JSON.stringify({
        id: randomUUID(), type: "payment.succeeded", data: { order_id, amount: value }
    }, null, 2);
    const t = Math.floor(Date.now() / 1000) + offset;
    const mac = createHmac("sha256", secret).update(t + "." + body).digest("hex");
    return { body, signature: "t=" + t + ",v1=" + mac };
}

async function send({ body, signature }) {
    const res = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Signature": signature },
        body, signal: AbortSignal.timeout(20000)
    });
    const result = await res.json();
    return [res.status, result.error?.code || result.payment_status];
}

async function check(label, event, expected) {
    assert.deepEqual(await send(event), expected);
    console.log("PASS", label);
}

async function main() {
    assert(secret && order_id && Number.isFinite(amount) && amount > 0,
        "Check WEBHOOK_SECRET and supply an order ID and total");
    const valid = signed(amount);
    await check("changed raw body", { ...valid, body: valid.body + " " }, [401, "INVALID_SIGNATURE"]);
    await check("old timestamp", signed(amount, -600), [401, "STALE_TIMESTAMP"]);
    await check("wrong amount", signed(amount + 1), [409, "AMOUNT_MISMATCH"]);
    const pair = await Promise.all([send(valid), send(valid)]);
    pair.sort((a, b) => a[0] - b[0]);
    assert.deepEqual(pair, [[200, "PAID"], [409, "DUPLICATE_PAYMENT"]]);
    console.log("PASS simultaneous deliveries of one event, exactly one accepted");
    await check("replay", valid, [409, "DUPLICATE_PAYMENT"]);
    await check("new event for paid order", signed(amount), [409, "DUPLICATE_PAYMENT"]);
}
main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
