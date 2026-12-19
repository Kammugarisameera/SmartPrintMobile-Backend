const Cart = require("../models/Cart");
const Order = require("../models/Order");
const Upload = require("../models/Upload");
const HttpError = require("../utils/httpError");
const { generateOtp, hashOtp } = require("../services/otpService");
const { cleanText, priceOrder } = require("../services/pricingService");
const { findSuccessfulPayment } = require("../services/paymentService");
const { notifyOrder } = require("../services/notificationService");
const { markOrderPaid } = require("../services/orderService");
const {
  getOriginalName,
  inspectUpload,
  removeFile,
  resolveFile
} = require("../services/fileService");
const { findMyOrder } = require("./paymentController");

const OTP_LIFETIME = 24 * 60 * 60 * 1000;

// Upload a document for Xerox or Fast Xerox
exports.uploadDocument = async (req, res) => {
  if (!req.file) {
    throw new HttpError(400, "Please select a PDF or image");
  }

  const pages = await inspectUpload(req.file);
  const upload = await Upload.create({
    owner: req.user._id,
    fileUrl: `/uploads/${req.file.filename}`,
    originalName: getOriginalName(req.file),
    mimeType: req.file.mimetype,
    size: req.file.size,
    pages
  });

  res.status(201).json({
    message: "File uploaded",
    fileUrl: upload.fileUrl,
    fileName: upload.originalName,
    size: upload.size,
    pages: upload.pages
  });
};

// Delete a document that was removed before ordering
exports.deleteUpload = async (req, res) => {
  const fileUrl = String(req.body?.fileUrl || "");
  const upload = await Upload.findOne({ fileUrl, owner: req.user._id });

  if (!upload) throw new HttpError(404, "File not found");

  const inUse =
    (await Order.exists({ "items.fileUrl": fileUrl })) ||
    (await Cart.exists({ "services.fileUrl": fileUrl }));

  if (!inUse) {
    await upload.deleteOne();
    await removeFile(resolveFile(fileUrl));
  }

  res.json({ message: "File removed" });
};

// Items come from the request, or from the saved cart
async function getRawItems(req) {
  const { fromCart, items } = req.body || {};

  if (!fromCart) return { rawItems: items, cart: null };

  const cart = await Cart.findOne({ user: req.user._id }).lean();

  if (!cart || (cart.items.length === 0 && !cart.services?.length)) {
    throw new HttpError(400, "Your cart is empty");
  }

  return {
    cart,
    rawItems: [
      ...cart.items.map((item) => ({
        itemType: "product",
        product: String(item.product),
        quantity: item.quantity
      })),
      ...(cart.services || [])
    ]
  };
}

// Final prices, calculated without placing an order
exports.quoteOrder = async (req, res) => {
  const { rawItems } = await getRawItems(req);

  res.json(await priceOrder(rawItems, req.user._id));
};

// Create pickup order
exports.createOrder = async (req, res) => {
  const { rawItems, cart } = await getRawItems(req);
  const priced = await priceOrder(rawItems, req.user._id);
  const { expectedTotal, instructions } = req.body;

  if (expectedTotal !== undefined && Number(expectedTotal) !== priced.total) {
    throw new HttpError(
      409,
      "Prices have changed. Please review your order and try again."
    );
  }

  if (cart) {
    // Emptying the cart first stops a double tap from ordering twice
    const emptied = await Cart.updateOne(
      { _id: cart._id, updatedAt: cart.updatedAt },
      { items: [], services: [] }
    );

    if (emptied.modifiedCount === 0) {
      throw new HttpError(409, "Your cart has changed. Please review it again.");
    }
  }

  let order;

  try {
    order = await Order.create({
      customer: req.user._id,
      items: priced.items,
      subtotal: priced.subtotal,
      urgentCharge: priced.urgentCharge,
      isUrgent: priced.isUrgent,
      total: priced.total,
      instructions: cleanText(instructions)
    });
  } catch (error) {
    if (cart) {
      await Cart.updateOne(
        { _id: cart._id },
        { items: cart.items, services: cart.services || [] }
      );
    }

    throw error;
  }

  await notifyOrder(order, "placed");

  res.status(201).json({
    message: "Order created. Complete payment to confirm it.",
    order
  });
};

// Get customer's orders
exports.myOrders = async (req, res) => {
  res.json(
    await Order.find({ customer: req.user._id }).sort({ createdAt: -1 })
  );
};

// Get one customer's order
exports.getMyOrder = async (req, res) => {
  res.json(await findMyOrder(req));
};

// Customers can cancel only before paying
exports.cancelMyOrder = async (req, res) => {
  const order = await findMyOrder(req);

  if (order.paymentOrderId && order.paymentStatus !== "paid") {
    let payment;

    try {
      payment = await findSuccessfulPayment(order.paymentOrderId);
    } catch {
      throw new HttpError(
        409,
        "Unable to check the payment status. Please try again."
      );
    }

    if (payment) await markOrderPaid(order._id, payment);
  }

  const cancelled = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: "placed",
      paymentStatus: { $in: ["pending", "failed"] }
    },
    { status: "cancelled" },
    { returnDocument: "after" }
  );

  if (!cancelled) {
    throw new HttpError(
      400,
      "This order cannot be cancelled in the app. Please contact the shop."
    );
  }

  await notifyOrder(cancelled, "cancelled");

  res.json(cancelled);
};

// A new pickup OTP for the customer's own order. Only its hash is saved,
// so the OTP is shown once and a new one replaces the old one.
exports.createPickupOtp = async (req, res) => {
  const otp = generateOtp();
  const otpExpiresAt = new Date(Date.now() + OTP_LIFETIME);

  const order = await Order.findOneAndUpdate(
    {
      _id: String(req.params.id),
      customer: req.user._id,
      status: "ready",
      paymentStatus: "paid"
    },
    { pickupOtpHash: hashOtp(otp), otpExpiresAt, otpAttempts: 0 }
  );

  if (!order) {
    throw new HttpError(400, "This order is not ready for pickup");
  }

  res.json({ otp, otpExpiresAt });
};
