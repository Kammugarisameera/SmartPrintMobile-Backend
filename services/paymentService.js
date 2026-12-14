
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
    receipt,
    payment_capture: true
  });
}

// Find a payment that already succeeded for this Razorpay order
async function findSuccessfulPayment(paymentOrderId) {
  const razorpay = getRazorpay();
  const payments = await razorpay.orders.fetchPayments(paymentOrderId);

  return payments.items.find((payment) =>
    ["authorized", "captured"].includes(payment.status)
  );
}

// Razorpay API errors are plain objects, not Error instances
function getPaymentErrorMessage(error) {
  if (error.error && error.error.description) {
    return `Razorpay: ${error.error.description}`;
  }

  if (error instanceof Error && !(error instanceof TypeError)) {
    return error.message;
  }

  return "Unable to reach Razorpay. Please try again.";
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
  findSuccessfulPayment,
  getPaymentErrorMessage,
  verifyPaymentSignature
};
