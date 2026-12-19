const Notification = require("../models/Notification");
const { PRINT_TYPES } = require("./pricingService");
const { sendPush } = require("./pushService");

const label = (order) => `#${order._id.toString().slice(-6).toUpperCase()}`;

const hasPrinting = (order) =>
  order.items.some((item) => [...PRINT_TYPES, "record"].includes(item.itemType));

const MESSAGES = {
  placed: (order) => [
    "Order Placed",
    `Your order ${label(order)} for ₹${order.total} is placed. Complete the payment to confirm it.`
  ],
  paid: (order) => [
    "Payment Successful",
    order.status === "cancelled"
      ? `We received ₹${order.total} for order ${label(order)}, which was already cancelled. Please contact the shop about your refund.`
      : `We received ₹${order.total} for order ${label(order)}.`
  ],
  confirmed: (order) => [
    "Order Accepted",
    `The shop accepted your order ${label(order)}.`
  ],
  preparing: (order) =>
    hasPrinting(order)
      ? ["Printing Started", `Your order ${label(order)} is being printed.`]
      : ["Preparing Your Order", `Your order ${label(order)} is being packed.`],
  ready: (order) => [
    "Your SmartPrint Order is Ready!",
    `Your order ${label(order)} is ready. Please visit the shop and collect it.`
  ],
  picked_up: (order) => [
    "Order Collected",
    `You collected order ${label(order)}. Thank you for using SmartPrint!`
  ],
  cancelled: (order) => [
    "Order Cancelled",
    order.paymentStatus === "paid"
      ? `Your order ${label(order)} was cancelled. Please contact the shop about your refund.`
      : `Your order ${label(order)} was cancelled.`
  ]
};

// The admin can move an order back and forward again. Every real change is a
// new update; everything else happens only once per order.
const REPEATABLE = ["confirmed", "preparing", "ready"];

// Save the update for the order's own customer and send it to their phones.
// Call it only after the order was changed. A problem here is logged and
// never stops the order or the payment.
async function notifyOrder(order, type) {
  try {
    const [title, body] = MESSAGES[type](order);
    const user = order.customer?._id ?? order.customer;
    const eventKey = [
      order._id,
      type,
      ...(REPEATABLE.includes(type) ? [order.updatedAt.getTime()] : [])
    ].join(":");

    const notification = await Notification.create({
      user,
      order: order._id,
      type,
      title,
      body,
      eventKey
    });

    // Not awaited: the shop does not wait for Expo's answer
    sendPush(user, {
      title,
      body,
      data: {
        orderId: order._id.toString(),
        notificationId: notification._id.toString()
      }
    }).catch((error) =>
      console.error("Push notification not sent:", error.message)
    );
  } catch (error) {
    // 11000: this update was already sent
    if (error.code !== 11000) {
      console.error("Notification not saved:", error.message);
    }
  }
}

module.exports = { notifyOrder };
