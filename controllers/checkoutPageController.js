const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const Order = require("../models/Order");
const HttpError = require("../utils/httpError");
const { getPaymentErrorMessage } = require("../services/paymentService");
const {
  confirmPayment,
  findMyOrder,
  sendPaymentError,
  startPayment
} = require("./paymentController");

// Browser checkout. The Razorpay native module is missing in Expo Go and on
// the web, so the app can open this page instead. The payment is verified by
// the same backend code as the native checkout.

const createPageToken = (order) =>
  jwt.sign(
    { purpose: "pay", orderId: order._id.toString() },
    process.env.JWT_SECRET,
    { expiresIn: "20m" }
  );

async function findOrderByPageToken(token) {
  let data;

  try {
    data = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    data = null;
  }

  if (!data || data.purpose !== "pay") {
    throw new HttpError(
      403,
      "This payment link has expired. Please go back to the app and try again."
    );
  }

  const order = await Order.findById(data.orderId).populate(
    "customer",
    "username mobile email"
  );

  if (!order) throw new HttpError(404, "Order not found");

  return order;
}

exports.createPaymentLink = async (req, res) => {
  const order = await findMyOrder(req);

  try {
    const session = await startPayment(order);

    if (session.paid) return res.json({ paymentStatus: "paid" });

    res.json({ url: `/api/payments/checkout/${createPageToken(order)}` });
  } catch (error) {
    sendPaymentError(res, error);
  }
};

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (character) => `&#${character.charCodeAt(0)};`
  );

const PAGE_SCRIPT = `
const data = JSON.parse(document.getElementById("data").textContent);
const title = document.getElementById("title");
const text = document.getElementById("text");
const button = document.getElementById("pay");
const show = (newTitle, newText, canPay) => {
  title.textContent = newTitle;
  text.textContent = newText;
  button.hidden = !canPay;
};
async function verify(payment) {
  show("Confirming payment", "Please wait and do not close this page.", false);
  try {
    const response = await fetch(data.verifyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payment)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    show("Payment successful", "You can close this page and return to SmartPrint.", false);
  } catch (error) {
    show(
      "Payment not confirmed",
      (error.message || "Connection problem") +
        ". Close this page and tap Check Payment in the app. You will not be charged twice.",
      false
    );
  }
}
function pay() {
  if (!window.Razorpay) {
    show("Unable to open Razorpay", "Check your internet connection and try again.", true);
    return;
  }
  new Razorpay({
    ...data.options,
    handler: verify,
    modal: {
      ondismiss: () => show("Payment not completed", "Your order is saved. You can try again.", true)
    }
  }).open();
}
button.addEventListener("click", pay);
pay();
`;

const PAGE_STYLE = `
body{font-family:system-ui,sans-serif;background:#F3F7FD;color:#0B1F4B;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center}
main{background:#fff;border-radius:18px;padding:32px 24px;margin:20px;max-width:360px;text-align:center}
h1{font-size:21px}p{color:#5B6B8C;line-height:1.5}b{color:#B3131B}
button{background:#0B1F4B;color:#fff;border:0;border-radius:12px;padding:15px 24px;font-size:16px;font-weight:700;width:100%}
button[hidden]{display:none}
`;

function sendPage(res, statusCode, { title, text, options, verifyUrl }) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const razorpay = "https://*.razorpay.com";

  res.set({
    "Content-Security-Policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}' ${razorpay}`,
      "style-src 'unsafe-inline'",
      `img-src data: ${razorpay}`,
      `connect-src 'self' ${razorpay}`,
      `frame-src ${razorpay}`,
      "base-uri 'none'"
    ].join("; "),
    // Bank pages open in a popup that reports back to this page
    "Cross-Origin-Opener-Policy": "unsafe-none",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cache-Control": "no-store"
  });

  // "<" is escaped so the JSON cannot close the script tag
  const scripts = options
    ? `<script type="application/json" id="data" nonce="${nonce}">${JSON.stringify(
        { options, verifyUrl }
      ).replace(/</g, "\\u003c")}</script>
<script src="https://checkout.razorpay.com/v1/checkout.js" nonce="${nonce}"></script>
<script nonce="${nonce}">${PAGE_SCRIPT}</script>`
    : "";

  res.status(statusCode).type("html").send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SmartPrint Payment</title><style>${PAGE_STYLE}</style></head>
<body><main>
<div><strong>Smart<b>Print</b></strong></div>
<h1 id="title">${escapeHtml(title)}</h1>
<p id="text">${escapeHtml(text)}</p>
<button id="pay" hidden>Pay now</button>
</main>${scripts}</body></html>`);
}

exports.showCheckoutPage = async (req, res) => {
  try {
    const order = await findOrderByPageToken(req.params.token);
    const session = await startPayment(order);

    if (session.paid) {
      return sendPage(res, 200, {
        title: "Payment successful",
        text: "You can close this page and return to SmartPrint."
      });
    }

    const label = `Order #${order._id.toString().slice(-6).toUpperCase()}`;

    sendPage(res, 200, {
      title: "Opening Razorpay",
      text: `${label} for ₹${order.total}`,
      verifyUrl: `/api/payments/checkout/${req.params.token}/verify`,
      options: {
        key: process.env.RAZORPAY_KEY_ID,
        order_id: session.paymentOrder.id,
        amount: session.paymentOrder.amount,
        currency: session.paymentOrder.currency,
        name: "SmartPrint",
        description: label,
        prefill: {
          name: order.customer?.username || "",
          email: order.customer?.email || "",
          contact: order.customer?.mobile || ""
        },
        theme: { color: "#0B1F4B" }
      }
    });
  } catch (error) {
    sendPage(res, error instanceof HttpError ? error.statusCode : 502, {
      title: "Unable to open payment",
      text: getPaymentErrorMessage(error)
    });
  }
};

exports.verifyCheckoutPage = async (req, res) => {
  const order = await findOrderByPageToken(req.params.token);

  await confirmPayment(order, req.body);

  res.json({ paymentStatus: "paid" });
};
