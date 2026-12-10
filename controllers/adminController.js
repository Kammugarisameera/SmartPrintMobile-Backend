
const User = require("../models/User");
const Order = require("../models/Order");
const bcrypt = require("bcryptjs");

const {
  generateOtp,
  hashOtp,
  verifyOtp
} = require("../services/otpService");

// Create first admin
exports.createFirstAdmin = async (req, res) => {
  try {
    const { username, mobile, password, setupKey } = req.body;

    if (
      !username ||
      !mobile ||
      !password ||
      password.length < 8
    ) {
      return res.status(400).json({
        message: "Valid username, mobile and password required"
      });
    }

    if (
      !process.env.ADMIN_SETUP_KEY ||
      setupKey !== process.env.ADMIN_SETUP_KEY
    ) {
      return res.status(403).json({
        message: "Invalid setup key"
      });
    }

    const adminExists = await User.exists({
      role: "admin"
    });

    if (adminExists) {
      return res.status(403).json({
        message: "Admin already exists"
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const admin = await User.create({
      username,
      mobile,
      passwordHash,
      role: "admin"
    });

    res.status(201).json({
      message: "First admin created",
      admin: {
        id: admin._id,
        username: admin.username,
        role: admin.role
      }
    });
  } catch (error) {
    res.status(400).json({
      message: error.message
    });
  }
};

// Get all orders
exports.getAllOrders = async (req, res) => {
  const orders = await Order.find()
    .populate("customer", "username mobile")
    .sort({ createdAt: -1 });

  res.json(orders);
};

// Update order status
exports.updateOrderStatus = async (req, res) => {
  const allowedStatuses = [
    "confirmed",
    "preparing",
    "ready",
    "cancelled"
  ];

  const { status } = req.body;

  if (!allowedStatuses.includes(status)) {
    return res.status(400).json({
      message: "Invalid order status"
    });
  }

  const order = await Order.findById(req.params.id);

  if (!order) {
    return res.status(404).json({
      message: "Order not found"
    });
  }

  if (
    order.paymentStatus !== "paid" &&
    status !== "cancelled"
  ) {
    return res.status(400).json({
      message: "Payment must be completed first"
    });
  }

  if (
    order.status === "picked_up" ||
    order.status === "cancelled"
  ) {
    return res.status(400).json({
      message: "This order cannot be updated"
    });
  }

  order.status = status;

  if (status === "ready") {
    const otp = generateOtp();

    order.pickupOtpHash = hashOtp(otp);
    order.otpExpiresAt = new Date(
      Date.now() + 24 * 60 * 60 * 1000
    );

    if (process.env.OTP_PROVIDER === "console") {
      console.log(
        `Pickup OTP for order ${order._id}: ${otp}`
      );
    }
  }

  if (status === "cancelled") {
    order.pickupOtpHash = undefined;
    order.otpExpiresAt = null;
  }

  await order.save();

  res.json({
    message: "Order status updated",
    order
  });
};

// Verify pickup OTP at the shop
exports.verifyPickupOtp = async (req, res) => {
  const { otp } = req.body;

  if (!/^\d{6}$/.test(String(otp || ""))) {
    return res.status(400).json({
      message: "Enter a valid 6-digit OTP"
    });
  }

  const order = await Order.findById(
    req.params.id
  ).select("+pickupOtpHash");

  if (!order) {
    return res.status(404).json({
      message: "Order not found"
    });
  }

  if (order.status !== "ready") {
    return res.status(400).json({
      message: "Order is not ready for pickup"
    });
  }

  if (order.paymentStatus !== "paid") {
    return res.status(400).json({
      message: "Order payment is not completed"
    });
  }

  if (
    !order.pickupOtpHash ||
    !order.otpExpiresAt ||
    order.otpExpiresAt < new Date()
  ) {
    return res.status(400).json({
      message: "OTP is invalid or expired"
    });
  }

  if (!verifyOtp(String(otp), order.pickupOtpHash)) {
    return res.status(400).json({
      message: "Incorrect OTP"
    });
  }

  order.status = "picked_up";
  order.pickedUpAt = new Date();
  order.pickupOtpHash = undefined;
  order.otpExpiresAt = null;

  await order.save();

  res.json({
    message: "Pickup verified successfully",
    status: order.status,
    pickedUpAt: order.pickedUpAt
  });
};
