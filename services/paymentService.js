
const Razorpay = require("razorpay");
const crypto = require("crypto");

function getRazorpay() {
  if (!process.env.RAZORPAY_KEY_ID ||
      !process.env.RAZORPAY_KEY_SECRET) {
    throw new Error("Razorpay keys are not configured");
  }

  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
  });
}

async function createPaymentOrder(amount, receipt) {
  const razorpay = getRazorpay();

  return razorpay.orders.create({
    amount: Math.round(amount * 100),
    currency: "INR",
    receipt
  });
}

function verifyPaymentSignature(orderId, paymentId, signature) {
  const body = `${orderId}|${paymentId}`;

  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(body)
    .digest("hex");

  const a = Buffer.from(expected);
  const b = Buffer.from(signature || "");

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

module.exports = {
  createPaymentOrder,
  verifyPaymentSignature
};
