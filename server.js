
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const path = require("path");

const connectDB = require("./config/db");

const authRoutes = require("./routes/authRoutes");
const productRoutes = require("./routes/productRoutes");
const cartRoutes = require("./routes/cartRoutes");
const orderRoutes = require("./routes/orderRoutes");
const adminRoutes = require("./routes/adminRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const shopRoutes = require("./routes/shopRoutes");
const { webhook } = require("./controllers/paymentController");
const { describeEmailSetup } = require("./services/emailService");

const {
  notFound,
  errorHandler,
} = require("./middleware/errorMiddleware");

const app = express();

// Behind a hosting proxy (Render, Railway, Nginx) set TRUST_PROXY=1.
// Otherwise every user shares the proxy's address and one rate limit.
if (process.env.TRUST_PROXY) {
  app.set("trust proxy", Number(process.env.TRUST_PROXY));
}

// Security
app.use(
  helmet({
    crossOriginResourcePolicy: {
      policy: "cross-origin",
    },
  })
);

// CORS
app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN
      ? process.env.CLIENT_ORIGIN.split(",")
      : true,
  })
);

// Razorpay signs the exact body, so this comes before the JSON parser
app.post(
  "/api/payments/webhook",
  express.raw({ type: "*/*", limit: "1mb" }),
  webhook
);

// Body parser
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// Rate limiting
app.use(
  "/api",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    // Students on the college Wi-Fi can share one address
    limit: 3000,
    standardHeaders: true,
    legacyHeaders: false,
    // These have their own limit for each account
    skip: (req) => req.path.startsWith("/notifications"),
  })
);

// Product photos are public. Customer documents and academic records are
// private and open only through /api/files.
app.use(
  "/uploads/products",
  express.static(path.join(__dirname, "uploads", "products"), {
    dotfiles: "deny",
    index: false,
  })
);

// Health check
app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Smart Stationery Backend Running",
  });
});

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api", shopRoutes);

// Error handling
app.use(notFound);
app.use(errorHandler);

// Server
const PORT = process.env.PORT || 5000;

const start = () => connectDB()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log("--------------------------------");
      console.log("SmartPrint Backend Started");
      console.log(`Server running on port ${PORT}`);
      console.log(describeEmailSetup());
      console.log("Host: 0.0.0.0");
      console.log(`Health: http://localhost:${PORT}/api/health`);
      console.log("--------------------------------");
    });
  })
  .catch((error) => {
    console.error(
      "Database connection failed:",
      error.message
    );
    process.exit(1);
  });

if (require.main === module) start();

module.exports = app;
