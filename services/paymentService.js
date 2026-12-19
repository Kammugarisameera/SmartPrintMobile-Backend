const Razorpay = require("razorpay");
const crypto = require("crypto");
const HttpError = require("../utils/httpError");

function getRazorpay() {
  if (!process.env.RAZORPAY_KEY_ID ||
      !process.env.RAZORPAY_KEY_SECRET) {
    throw new HttpError(503, "Razorpay keys are not configured");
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
    receipt,
    payment_capture: true
  });
}

// Every payment attempt made for a Razorpay order
async function fetchPayments(paymentOrderId) {
  const payments = await getRazorpay().orders.fetchPayments(paymentOrderId);
  return payments.items;
}

// Find a payment that already succeeded for this Razorpay order
async function findSuccessfulPayment(paymentOrderId) {
  const payments = await fetchPayments(paymentOrderId);

  return payments.find((payment) =>
    ["authorized", "captured"].includes(payment.status)
  );
}

// Razorpay API errors are plain objects, not Error instances
function getPaymentErrorMessage(error) {
  if (error.error && error.error.description) {
    return `Razorpay: ${error.error.description}`;
  }

  if (error instanceof HttpError) return error.message;

  return "Unable to reach Razorpay. Please try again.";
}

function matchesHmac(body, signature, secret) {
  const expected = crypto
    .createHmac("sha256", secret)
    .update(body)
    .digest("hex");

  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ""));

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

const verifyPaymentSignature = (orderId, paymentId, signature) =>
  matchesHmac(
    `${orderId}|${paymentId}`,
    signature,
    process.env.RAZORPAY_KEY_SECRET
  );

const verifyWebhookSignature = (rawBody, signature) =>
  Boolean(process.env.RAZORPAY_WEBHOOK_SECRET) &&
  matchesHmac(rawBody, signature, process.env.RAZORPAY_WEBHOOK_SECRET);

module.exports = {
  createPaymentOrder,
  fetchPayments,
  findSuccessfulPayment,
  getPaymentErrorMessage,
  verifyPaymentSignature,
  verifyWebhookSignature
};
