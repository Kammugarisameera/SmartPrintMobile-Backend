const Order = require("../models/Order");
const Product = require("../models/Product");
const { notifyOrder } = require("./notificationService");

async function reduceStock(order) {
  const changes = { stockDeducted: true, stockShortage: false };

  for (const [index, item] of order.items.entries()) {
    if (item.itemType !== "product") continue;

    let taken = item.quantity;
    const reduced = await Product.updateOne(
      { _id: item.product, stock: { $gte: item.quantity } },
      { $inc: { stock: -item.quantity } }
    );

    // Already paid, so use up whatever stock is left and tell the admin
    if (reduced.modifiedCount === 0) {
      const before = await Product.findOneAndUpdate(
        { _id: item.product },
        { stock: 0 },
        { returnDocument: "before" }
      );

      taken = before?.stock || 0;
      changes.stockShortage = true;
    }

    changes[`items.${index}.stockTaken`] = taken;
  }

  await Order.updateOne({ _id: order._id }, { $set: changes });
}

// Mark as paid and reduce stock. Runs only once per order,
// even if the same payment is confirmed more than once.
// Call this only after Razorpay's signature or API confirmed the payment.
async function markOrderPaid(orderId, payment) {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, paymentStatus: { $nin: ["paid", "refunded"] } },
    {
      paymentStatus: "paid",
      paymentId: payment.id,
      paymentMethod: payment.method || "",
      paymentError: "",
      paidAt: new Date()
    },
    { returnDocument: "after" }
  );

  if (!order) return false;

  // Paid just after it was cancelled: keep the stock, the admin refunds it
  if (order.status !== "cancelled") await reduceStock(order);

  await notifyOrder(order, "paid");

  return true;
}

// Put products back when a paid order is cancelled. Runs only once.
async function restoreStock(orderId) {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, stockDeducted: true },
    { stockDeducted: false }
  );

  if (!order) return;

  for (const item of order.items) {
    if (item.itemType !== "product") continue;

    // Older orders have no stockTaken: their full quantity was taken
    await Product.updateOne(
      { _id: item.product },
      { $inc: { stock: item.stockTaken ?? item.quantity } }
    );
  }
}

module.exports = { markOrderPaid, restoreStock };
