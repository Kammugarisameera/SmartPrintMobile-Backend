const Order = require("../models/Order");
const Product = require("../models/Product");
const HttpError = require("../utils/httpError");
const payments = require("../services/paymentService");
const { markOrderPaid } = require("../services/orderService");

const sendPaymentError = (res, error) =>
  res.status(error instanceof HttpError ? error.statusCode : 502).json({
    message: payments.getPaymentErrorMessage(error)
  });

const findMyOrder = async (req) => {
  const order = await Order.findOne({
    _id: String(req.params.id),
    customer: req.user._id
  });

  if (!order) throw new HttpError(404, "Order not found");

  return order;
};

// Do not take money for products that sold out after ordering
async function checkStock(order) {
  for (const item of order.items) {
    if (item.itemType !== "product") continue;

    const available = await Product.exists({
      _id: item.product,
      isActive: true,
      stock: { $gte: item.quantity }
    });

    if (!available) {
      throw new HttpError(
        400,
        `${item.name} is no longer available in this quantity. Please cancel this order and order again.`
      );
    }
  }
}

// Returns a Razorpay session, or paid when an earlier attempt succeeded
async function startPayment(order) {
  if (order.paymentStatus === "paid") return { paid: true };

  if (order.paymentStatus === "refunded") {
    throw new HttpError(400, "This order was refunded");
  }

  if (order.paymentOrderId) {
    // An earlier attempt may have been paid without being confirmed
    const payment = await payments.findSuccessfulPayment(
      order.paymentOrderId
    );

    if (payment) {
      await markOrderPaid(order._id, payment);
      return { paid: true };
    }
  }

  if (order.status === "cancelled") {
    throw new HttpError(400, "Cancelled order cannot be paid");
  }

  await checkStock(order);

  // Reuse it, so one order can never be paid twice
  let paymentOrderId = order.paymentOrderId;

  if (!paymentOrderId) {
    const created = await payments.createPaymentOrder(
      order.total,
      order._id.toString()
    );

    // Two requests at once must end up with the same payment order
    const saved = await Order.findOneAndUpdate(
      { _id: order._id, paymentOrderId: "" },
      { paymentOrderId: created.id, paymentProvider: "razorpay" }
    );

    paymentOrderId = saved
      ? created.id
      : (await Order.findById(order._id)).paymentOrderId;
  }

  return {
    paid: false,
    paymentOrder: {
      id: paymentOrderId,
      amount: Math.round(order.total * 100),
      currency: "INR"
    }
  };
}

// Mark as paid only when Razorpay's signature is correct
async function confirmPayment(order, body) {
  const {
    razorpay_order_id: paymentOrderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature
  } = body || {};

  if (!order.paymentOrderId || order.paymentOrderId !== paymentOrderId) {
    throw new HttpError(400, "Payment order mismatch");
  }

  if (
    !payments.verifyPaymentSignature(paymentOrderId, paymentId, signature)
  ) {
    await Order.updateOne(
      { _id: order._id, paymentStatus: "pending" },
      { paymentStatus: "failed", paymentError: "Verification failed" }
    );

    throw new HttpError(400, "Payment verification failed");
  }

  await markOrderPaid(order._id, { id: String(paymentId) });
}

// Create Razorpay payment order
exports.createPayment = async (req, res) => {
  const order = await findMyOrder(req);

  try {
    const session = await startPayment(order);

    if (session.paid) {
      return res.json({
        message: "Payment already completed",
        paymentStatus: "paid"
      });
    }

    res.json({
      key: process.env.RAZORPAY_KEY_ID,
      paymentOrder: session.paymentOrder,
      customer: {
        name: req.user.username,
        email: req.user.email || "",
        contact: req.user.mobile || ""
      }
    });
  } catch (error) {
    sendPaymentError(res, error);
  }
};

// Verify Razorpay payment
exports.verifyPayment = async (req, res) => {
  const order = await findMyOrder(req);

  await confirmPayment(order, req.body);

  res.json({
    message: "Payment verified successfully",
    orderId: order._id,
    paymentStatus: "paid"
  });
};

// Ask Razorpay whether this order was paid.
// Used after a lost connection or when the browser checkout closes.
exports.checkPayment = async (req, res) => {
  const order = await findMyOrder(req);

  try {
    if (order.paymentStatus !== "paid" && order.paymentOrderId) {
      const payment = await payments.findSuccessfulPayment(
        order.paymentOrderId
      );

      if (payment) await markOrderPaid(order._id, payment);
    }
  } catch (error) {
    return sendPaymentError(res, error);
  }

  res.json(await Order.findById(order._id));
};

// Remember why an attempt failed. This can never change a paid order.
exports.reportFailure = async (req, res) => {
  const order = await findMyOrder(req);
  const reason = String(req.body?.reason || "Payment failed").slice(0, 200);

  await Order.updateOne(
    { _id: order._id, paymentStatus: { $in: ["pending", "failed"] } },
    {
      paymentError: reason,
      ...(req.body?.cancelled ? {} : { paymentStatus: "failed" })
    }
  );

  res.json(await Order.findById(order._id));
};

// Admin: compare one order with Razorpay. Finds lost payments, and refunds
// made in the Razorpay dashboard.
exports.syncPayment = async (req, res) => {
  const order = await Order.findById(req.params.id);

  if (!order) throw new HttpError(404, "Order not found");

  if (!order.paymentOrderId) {
    throw new HttpError(400, "No Razorpay payment was started for this order");
  }

  try {
    const attempts = await payments.fetchPayments(order.paymentOrderId);
    const refunded = attempts.find(
      (payment) =>
        payment.status === "refunded" ||
        (payment.amount_refunded || 0) >= Math.round(order.total * 100)
    );
    const paid = attempts.find((payment) =>
      ["authorized", "captured"].includes(payment.status)
    );

    if (refunded) {
      await Order.updateOne(
        { _id: order._id },
        { paymentStatus: "refunded", paymentId: refunded.id }
      );
    } else if (paid) {
      await markOrderPaid(order._id, paid);
    }
  } catch (error) {
    return sendPaymentError(res, error);
  }

  res.json(
    await Order.findById(order._id).populate("customer", "username mobile email")
  );
};

// Razorpay webhook. Optional: it needs a public server address
// and RAZORPAY_WEBHOOK_SECRET.
exports.webhook = async (req, res) => {
  if (
    !payments.verifyWebhookSignature(
      req.body,
      req.headers["x-razorpay-signature"]
    )
  ) {
    throw new HttpError(400, "Invalid webhook signature");
  }

  const event = JSON.parse(req.body.toString("utf8"));
  const payment = event.payload?.payment?.entity;

  if (event.event === "payment.captured" && payment?.order_id) {
    const order = await Order.findOne({ paymentOrderId: payment.order_id });

    if (order) await markOrderPaid(order._id, payment);
  }

  res.json({ received: true });
};

exports.findMyOrder = findMyOrder;
exports.startPayment = startPayment;
exports.confirmPayment = confirmPayment;
exports.sendPaymentError = sendPaymentError;
