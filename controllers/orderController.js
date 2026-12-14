
const Order = require("../models/Order");
const Product = require("../models/Product");

const {
  createPaymentOrder,
  findSuccessfulPayment,
  getPaymentErrorMessage,
  verifyPaymentSignature
} = require("../services/paymentService");

const BW_PRICE = Number(process.env.XEROX_BW_PRICE || 2);
const COLOR_PRICE = Number(process.env.XEROX_COLOR_PRICE || 10);

// Mark as paid and reduce stock. Runs only once per order,
// even if the same payment is confirmed more than once.
async function markOrderPaid(order, paymentId) {
  const result = await Order.updateOne(
    { _id: order._id, paymentStatus: { $ne: "paid" } },
    { paymentStatus: "paid", paymentId }
  );

  if (result.modifiedCount === 0) return;

  for (const item of order.items) {
    if (item.itemType !== "product") continue;

    const reduced = await Product.updateOne(
      { _id: item.product, stock: { $gte: item.quantity } },
      { $inc: { stock: -item.quantity } }
    );

    // Already paid, so use up whatever stock is left
    if (reduced.modifiedCount === 0) {
      await Product.updateOne({ _id: item.product }, { stock: 0 });
    }
  }
}

// Create pickup order
exports.createOrder = async (req, res) => {
  try {
    const { items } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        message: "Add at least one item"
      });
    }

    const orderItems = [];
    let subtotal = 0;

    for (const item of items) {
      const quantity = Number(item.quantity);

      if (!Number.isInteger(quantity) || quantity < 1) {
        return res.status(400).json({
          message: "Invalid item quantity"
        });
      }

      if (item.itemType === "product") {
        const product = await Product.findOne({
          _id: item.product,
          isActive: true
        });

        if (!product || product.stock < quantity) {
          return res.status(400).json({
            message: "Product unavailable or insufficient stock"
          });
        }

        orderItems.push({
          product: product._id,
          itemType: "product",
          name: product.name,
          quantity,
          unitPrice: product.price
        });

        subtotal += product.price * quantity;

      } else if (item.itemType === "xerox") {
        const pages = Number(item.pages);
        const copies = Number(item.copies || 1);
        const color =
          item.color === "color" ? "color" : "black_white";
        const sides =
          item.sides === "double" ? "double" : "single";

        if (
          !item.fileUrl ||
          !Number.isInteger(pages) ||
          pages < 1 ||
          pages > 500 ||
          !Number.isInteger(copies) ||
          copies < 1 ||
          copies > 20
        ) {
          return res.status(400).json({
            message: "Valid Xerox file, pages and copies are required"
          });
        }

        const rate =
          color === "color" ? COLOR_PRICE : BW_PRICE;

        const billablePages =
          sides === "double" ? Math.ceil(pages / 2) : pages;

        const unitPrice = rate * billablePages;

        orderItems.push({
          itemType: "xerox",
          name: "Xerox / Printing",
          quantity: copies,
          unitPrice,
          fileUrl: item.fileUrl,
          printOptions: {
            pages,
            copies,
            color,
            sides
          }
        });

        subtotal += unitPrice * copies;

      } else {
        return res.status(400).json({
          message: "Invalid item type"
        });
      }
    }

    const order = await Order.create({
      customer: req.user._id,
      items: orderItems,
      subtotal,
      total: subtotal
    });

    res.status(201).json({
      message: "Order created. Complete payment to confirm it.",
      order
    });

  } catch (error) {
    res.status(400).json({
      message: error.message
    });
  }
};

// Create Razorpay payment order
exports.createPayment = async (req, res) => {
  try {
    const order = await Order.findOne({
      _id: req.params.id,
      customer: req.user._id
    });

    if (!order) {
      return res.status(404).json({
        message: "Order not found"
      });
    }

    if (order.status === "cancelled") {
      return res.status(400).json({
        message: "Cancelled order cannot be paid"
      });
    }

    if (order.paymentStatus === "paid") {
      return res.status(400).json({
        message: "Order is already paid"
      });
    }

    let paymentOrder;

    if (order.paymentOrderId) {
      // An earlier attempt may have been paid without being confirmed
      const payment = await findSuccessfulPayment(order.paymentOrderId);

      if (payment) {
        await markOrderPaid(order, payment.id);

        return res.json({
          message: "Payment already completed",
          paymentStatus: "paid"
        });
      }

      // Reuse it, so one order can never be paid twice
      paymentOrder = {
        id: order.paymentOrderId,
        amount: Math.round(order.total * 100),
        currency: "INR"
      };
    } else {
      paymentOrder = await createPaymentOrder(
        order.total,
        order._id.toString()
      );

      order.paymentProvider = "razorpay";
      order.paymentOrderId = paymentOrder.id;

      await order.save();
    }

    res.json({
      key: process.env.RAZORPAY_KEY_ID,
      paymentOrder,
      customer: {
        name: req.user.username,
        contact: req.user.mobile
      }
    });

  } catch (error) {
    res.status(500).json({
      message: getPaymentErrorMessage(error)
    });
  }
};

// Verify Razorpay payment
exports.verifyPayment = async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    } = req.body;

    const order = await Order.findOne({
      _id: req.params.id,
      customer: req.user._id
    });

    if (!order) {
      return res.status(404).json({
        message: "Order not found"
      });
    }

    if (
      !order.paymentOrderId ||
      order.paymentOrderId !== razorpay_order_id
    ) {
      return res.status(400).json({
        message: "Payment order mismatch"
      });
    }

    const valid = verifyPaymentSignature(
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    );

    if (!valid) {
      await Order.updateOne(
        { _id: order._id, paymentStatus: { $ne: "paid" } },
        { paymentStatus: "failed" }
      );

      return res.status(400).json({
        message: "Payment verification failed"
      });
    }

    await markOrderPaid(order, razorpay_payment_id);

    res.json({
      message: "Payment verified successfully",
      orderId: order._id,
      paymentStatus: "paid"
    });

  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

// Get customer's orders
exports.myOrders = async (req, res) => {
  try {
    const orders = await Order.find({
      customer: req.user._id
    }).sort({ createdAt: -1 });

    res.json(orders);

  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

// Get one customer's order
exports.getMyOrder = async (req, res) => {
  try {
    const order = await Order.findOne({
      _id: req.params.id,
      customer: req.user._id
    });

    if (!order) {
      return res.status(404).json({
        message: "Order not found"
      });
    }

    res.json(order);

  } catch (error) {
    res.status(400).json({
      message: "Invalid order ID"
    });
  }
};
