const bcrypt = require("bcryptjs");
const Order = require("../models/Order");
const Product = require("../models/Product");
const User = require("../models/User");
const HttpError = require("../utils/httpError");
const { verifyOtp } = require("../services/otpService");
const { notifyOrder } = require("../services/notificationService");
const { restoreStock } = require("../services/orderService");
const { PRINT_TYPES, round } = require("../services/pricingService");

const LOW_STOCK_LIMIT = 5;
const MAX_OTP_ATTEMPTS = 5;

// Create first admin
exports.createFirstAdmin = async (req, res) => {
  const { username, mobile, password, setupKey } = req.body || {};

  if (
    !process.env.ADMIN_SETUP_KEY ||
    setupKey !== process.env.ADMIN_SETUP_KEY
  ) {
    throw new HttpError(403, "Invalid setup key");
  }

  if (
    !username ||
    !mobile ||
    typeof password !== "string" ||
    password.length < 8
  ) {
    throw new HttpError(400, "Valid username, mobile and password required");
  }

  if (await User.exists({ role: "admin" })) {
    throw new HttpError(403, "Admin already exists");
  }

  const admin = await User.create({
    username: String(username),
    mobile: String(mobile),
    passwordHash: await bcrypt.hash(password, 12),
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
};

const findOrders = (filter) =>
  Order.find(filter)
    .populate("customer", "username mobile email")
    .sort({ createdAt: -1 });

// Get all orders
exports.getAllOrders = async (req, res) => {
  res.json(await findOrders({}));
};

exports.getOrder = async (req, res) => {
  const [order] = await findOrders({ _id: req.params.id });

  if (!order) throw new HttpError(404, "Order not found");

  res.json(order);
};

// Update order status. "picked_up" is set only by OTP verification.
exports.updateOrderStatus = async (req, res) => {
  const status = String(req.body?.status || "");

  if (!["confirmed", "preparing", "ready", "cancelled"].includes(status)) {
    throw new HttpError(400, "Invalid order status");
  }

  const order = await Order.findById(req.params.id);

  if (!order) throw new HttpError(404, "Order not found");

  if (["picked_up", "cancelled"].includes(order.status)) {
    throw new HttpError(400, "This order cannot be updated");
  }

  if (order.status === status) {
    throw new HttpError(400, `Order is already ${status}`);
  }

  if (order.paymentStatus !== "paid" && status !== "cancelled") {
    throw new HttpError(400, "Payment must be completed first");
  }

  // The filter stops two admins from overwriting each other.
  // Any earlier pickup OTP stops working; the customer creates a new one.
  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: order.status,
      paymentStatus: order.paymentStatus
    },
    {
      $set: { status, otpExpiresAt: null, otpAttempts: 0 },
      $unset: { pickupOtpHash: 1 }
    },
    { returnDocument: "after" }
  ).populate("customer", "username mobile email");

  if (!updated) {
    throw new HttpError(409, "This order just changed. Please refresh.");
  }

  if (status === "cancelled") await restoreStock(order._id);

  await notifyOrder(updated, status);

  res.json({
    message: "Order status updated",
    order: updated
  });
};

// Verify pickup OTP at the shop
exports.verifyPickupOtp = async (req, res) => {
  const otp = String(req.body?.otp || "");

  if (!/^\d{6}$/.test(otp)) {
    throw new HttpError(400, "Enter a valid 6-digit OTP");
  }

  const order = await Order.findById(req.params.id);

  if (!order) throw new HttpError(404, "Order not found");

  if (order.status !== "ready") {
    throw new HttpError(400, "Order is not ready for pickup");
  }

  if (order.paymentStatus !== "paid") {
    throw new HttpError(400, "Order payment is not completed");
  }

  // Count the attempt before checking, so guesses cannot run in parallel
  const attempt = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: "ready",
      otpExpiresAt: { $gt: new Date() },
      otpAttempts: { $not: { $gte: MAX_OTP_ATTEMPTS } }
    },
    { $inc: { otpAttempts: 1 } }
  ).select("+pickupOtpHash");

  if (!attempt || !attempt.pickupOtpHash) {
    throw new HttpError(
      400,
      "No valid OTP. Ask the customer to open the order and tap Show Pickup OTP."
    );
  }

  if (!verifyOtp(otp, attempt.pickupOtpHash)) {
    throw new HttpError(400, "Incorrect OTP");
  }

  const collected = await Order.findOneAndUpdate(
    { _id: order._id, status: "ready" },
    {
      $set: {
        status: "picked_up",
        pickedUpAt: new Date(),
        otpExpiresAt: null
      },
      $unset: { pickupOtpHash: 1 }
    },
    { returnDocument: "after" }
  );

  if (!collected) {
    throw new HttpError(409, "This order just changed. Please refresh.");
  }

  await notifyOrder(collected, "picked_up");

  res.json({
    message: "Pickup verified successfully",
    status: collected.status,
    pickedUpAt: collected.pickedUpAt
  });
};

// Admin dashboard statistics (derived from real MongoDB records)
exports.getDashboard = async (req, res) => {
  const [
    statuses,
    unpaidOrders,
    totalProducts,
    lowStockProducts,
    totalCustomers,
    [revenue],
    recentOrders
  ] = await Promise.all([
    Order.aggregate([
      {
        $group: {
          _id: "$status",
          all: { $sum: 1 },
          paid: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] } }
        }
      }
    ]),
    Order.countDocuments({
      status: "placed",
      paymentStatus: { $in: ["pending", "failed"] }
    }),
    Product.countDocuments({ isActive: true }),
    Product.countDocuments({
      isActive: true,
      stock: { $lte: LOW_STOCK_LIMIT }
    }),
    User.countDocuments({ role: "customer" }),
    Order.aggregate([
      { $match: { paymentStatus: "paid" } },
      { $group: { _id: null, total: { $sum: "$total" } } }
    ]),
    findOrders({}).limit(5)
  ]);

  const byStatus = new Map(statuses.map((entry) => [entry._id, entry]));
  const count = (status, field = "all") => byStatus.get(status)?.[field] || 0;

  res.json({
    totalOrders: statuses.reduce((sum, entry) => sum + entry.all, 0),
    // Paid and waiting for the shop
    pendingOrders: count("placed", "paid") + count("confirmed"),
    unpaidOrders,
    processingOrders: count("preparing"),
    readyOrders: count("ready"),
    completedOrders: count("picked_up"),
    cancelledOrders: count("cancelled"),
    totalProducts,
    lowStockProducts,
    totalCustomers,
    totalRevenue: round(revenue?.total || 0),
    recentOrders
  });
};

// Registered customers with order counts
exports.getCustomers = async (req, res) => {
  const [customers, totals] = await Promise.all([
    User.find({ role: "customer" })
      .select("username mobile email isActive createdAt")
      .sort({ createdAt: -1 })
      .lean(),
    Order.aggregate([
      {
        $group: {
          _id: "$customer",
          orderCount: { $sum: 1 },
          totalSpent: {
            $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$total", 0] }
          }
        }
      }
    ])
  ]);
  const byId = new Map(totals.map((entry) => [String(entry._id), entry]));

  res.json(
    customers.map((customer) => ({
      ...customer,
      orderCount: byId.get(String(customer._id))?.orderCount || 0,
      totalSpent: byId.get(String(customer._id))?.totalSpent || 0
    }))
  );
};

exports.getCustomerOrders = async (req, res) => {
  res.json(await findOrders({ customer: req.params.id }));
};

// Inactive customers cannot login. Admin accounts cannot be changed here.
exports.updateCustomerStatus = async (req, res) => {
  if (typeof req.body?.isActive !== "boolean") {
    throw new HttpError(400, "Select active or inactive");
  }

  const customer = await User.findOneAndUpdate(
    { _id: req.params.id, role: "customer" },
    { isActive: req.body.isActive },
    { returnDocument: "after" }
  );

  if (!customer) throw new HttpError(404, "Customer not found");

  res.json({ id: customer._id, isActive: customer.isActive });
};

// Orders with printing work. Urgent orders come first.
exports.getXeroxOrders = async (req, res) => {
  const orders = await findOrders({
    "items.itemType": { $in: [...PRINT_TYPES, "record"] }
  });

  res.json([
    ...orders.filter((order) => order.isUrgent),
    ...orders.filter((order) => !order.isUrgent)
  ]);
};

// Read-only payment history; payment state is set only by verified payment flow
exports.getPayments = async (req, res) => {
  res.json(
    await findOrders({ paymentProvider: { $ne: "none" } }).select(
      "customer total status paymentStatus paymentProvider paymentMethod paymentId paymentOrderId paymentError paidAt createdAt"
    )
  );
};

// Current stock from active products
exports.getInventory = async (req, res) => {
  res.json(
    await Product.find({ isActive: true })
      .select("name price stock category isActive updatedAt")
      .sort({ stock: 1, name: 1 })
  );
};

// Add or remove stock without overwriting sales made at the same time
exports.adjustStock = async (req, res) => {
  const change = Number(req.body?.change);

  if (!Number.isInteger(change) || change === 0 || Math.abs(change) > 100000) {
    throw new HttpError(400, "Enter a whole number to add or remove");
  }

  const product = await Product.findOneAndUpdate(
    {
      _id: req.params.id,
      ...(change < 0 ? { stock: { $gte: -change } } : {})
    },
    { $inc: { stock: change } },
    { returnDocument: "after" }
  );

  if (!product) {
    throw new HttpError(400, "Stock cannot go below zero");
  }

  res.json(product);
};

// Sales report based on paid orders only
exports.getReports = async (req, res) => {
  const [paid, statuses] = await Promise.all([
    Order.find({ paymentStatus: "paid" })
      .select("total urgentCharge paidAt createdAt items")
      .lean(),
    Order.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }])
  ]);

  const now = new Date();
  const startOfDay = (daysAgo) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
  const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const getDate = (order) => order.paidAt || order.createdAt;
  const sum = (orders) =>
    round(orders.reduce((total, order) => total + order.total, 0));
  const between = (start, end) =>
    sum(
      paid.filter(
        (order) =>
          getDate(order) >= start && (!end || getDate(order) < end)
      )
    );

  const revenue = { product: 0, xerox: 0, fast_xerox: 0, record: 0 };
  const products = new Map();

  for (const order of paid) {
    revenue.fast_xerox += order.urgentCharge || 0;

    for (const item of order.items) {
      const amount = item.unitPrice * item.quantity;
      revenue[item.itemType] += amount;

      if (item.itemType !== "product") continue;

      const entry = products.get(item.name) || { quantity: 0, revenue: 0 };
      entry.quantity += item.quantity;
      entry.revenue += amount;
      products.set(item.name, entry);
    }
  }

  const countOf = (status) =>
    statuses.find((entry) => entry._id === status)?.count || 0;

  res.json({
    totalRevenue: sum(paid),
    todayRevenue: between(startOfDay(0)),
    weeklyRevenue: between(startOfDay(6)),
    monthlyRevenue: between(startMonth),
    totalOrders: statuses.reduce((total, entry) => total + entry.count, 0),
    paidOrders: paid.length,
    completedOrders: countOf("picked_up"),
    cancelledOrders: countOf("cancelled"),
    stationeryRevenue: round(revenue.product),
    xeroxRevenue: round(revenue.xerox),
    fastXeroxRevenue: round(revenue.fast_xerox),
    recordRevenue: round(revenue.record),
    dailyRevenue: [6, 5, 4, 3, 2, 1, 0].map((daysAgo) => ({
      date: startOfDay(daysAgo),
      amount: between(startOfDay(daysAgo), startOfDay(daysAgo - 1))
    })),
    topProducts: [...products]
      .map(([name, entry]) => ({
        name,
        quantity: entry.quantity,
        revenue: round(entry.revenue)
      }))
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 5)
  });
};

// Admin catalogue: include active and inactive products for full stock management.
exports.getAdminProducts = async (req, res) => {
  res.json(await Product.find().sort({ createdAt: -1 }).lean());
};
