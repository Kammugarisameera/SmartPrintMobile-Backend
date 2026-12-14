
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

// Admin dashboard statistics (derived from real MongoDB records)
exports.getDashboard = async (req, res) => {
  const Product = require("../models/Product");
  const [totalOrders, pendingOrders, completedOrders, totalProducts, totalCustomers, paidOrders] = await Promise.all([
    Order.countDocuments(),
    Order.countDocuments({ status: { $in: ["placed", "confirmed", "preparing"] } }),
    Order.countDocuments({ status: "picked_up" }),
    Product.countDocuments({ isActive: true }),
    User.countDocuments({ role: "customer", isActive: true }),
    Order.find({ paymentStatus: "paid" }).select("total")
  ]);
  const totalRevenue = paidOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  res.json({ totalOrders, pendingOrders, completedOrders, totalProducts, totalCustomers, totalRevenue });
};

// Registered customers with order counts
exports.getCustomers = async (req, res) => {
  const customers = await User.find({ role: "customer" })
    .select("username mobile isActive createdAt")
    .sort({ createdAt: -1 }).lean();
  const counts = await Order.aggregate([
    { $group: { _id: "$customer", orderCount: { $sum: 1 }, totalSpent: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$total", 0] } } } }
  ]);
  const byId = new Map(counts.map(x => [String(x._id), x]));
  res.json(customers.map(customer => ({
    ...customer,
    orderCount: byId.get(String(customer._id))?.orderCount || 0,
    totalSpent: byId.get(String(customer._id))?.totalSpent || 0
  })));
};

// Orders containing at least one Xerox item
exports.getXeroxOrders = async (req, res) => {
  const orders = await Order.find({ "items.itemType": "xerox" })
    .populate("customer", "username mobile")
    .sort({ createdAt: -1 });
  res.json(orders);
};

// Read-only payment history; payment state is set only by verified payment flow
exports.getPayments = async (req, res) => {
  const orders = await Order.find({ paymentProvider: { $ne: "none" } })
    .populate("customer", "username mobile")
    .select("customer total paymentStatus paymentProvider paymentId paymentOrderId createdAt")
    .sort({ createdAt: -1 });
  res.json(orders);
};

// Current stock from active products
exports.getInventory = async (req, res) => {
  const Product = require("../models/Product");
  const products = await Product.find({ isActive: true })
    .select("name price stock isActive updatedAt")
    .sort({ stock: 1, name: 1 });
  res.json(products);
};

// Sales report based on paid orders only
exports.getReports = async (req, res) => {
  const paid = await Order.find({ paymentStatus: "paid" }).select("total createdAt items");
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startWeek = new Date(startToday);
  startWeek.setDate(startToday.getDate() - 6);
  const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const sum = list => list.reduce((total, order) => total + Number(order.total || 0), 0);
  const today = paid.filter(o => o.createdAt >= startToday);
  const week = paid.filter(o => o.createdAt >= startWeek);
  const month = paid.filter(o => o.createdAt >= startMonth);
  const allOrders = await Order.find().select("status items");
  const xeroxRevenue = paid.reduce((total, order) => {
    const xerox = (order.items || []).filter(item => item.itemType === "xerox");
    return total + xerox.reduce((s, item) => s + Number(item.unitPrice || 0) * Number(item.quantity || 1), 0);
  }, 0);
  res.json({
    totalRevenue: sum(paid), todayRevenue: sum(today), weeklyRevenue: sum(week), monthlyRevenue: sum(month),
    totalOrders: allOrders.length,
    completedOrders: allOrders.filter(o => o.status === "picked_up").length,
    cancelledOrders: allOrders.filter(o => o.status === "cancelled").length,
    xeroxRevenue
  });
};



// Admin catalogue: include active and inactive products for full stock management.
exports.getAdminProducts = async (req, res) => {
  const Product = require("../models/Product");
  const products = await Product.find()
    .sort({ createdAt: -1 })
    .lean();
  res.json(products);
};
