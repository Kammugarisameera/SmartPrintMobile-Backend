
const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");

const controller = require("../controllers/orderController");
const {
  protect,
  authorize
} = require("../middleware/authMiddleware");

const uploadDir = path.join(__dirname, "..", "uploads");

fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${crypto.randomUUID()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    const allowed = [
      "application/pdf",
      "image/jpeg",
      "image/png"
    ];

    if (!allowed.includes(file.mimetype)) {
      return cb(
        new Error("Only PDF, JPG and PNG files are allowed")
      );
    }

    cb(null, true);
  }
});

// Upload Xerox document
router.post(
  "/upload",
  protect,
  authorize("customer"),
  upload.single("document"),
  (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        message: "Please select a PDF or image"
      });
    }

    res.status(201).json({
      message: "File uploaded",
      fileUrl: `/uploads/${req.file.filename}`
    });
  }
);

// Create order
router.post(
  "/",
  protect,
  authorize("customer"),
  controller.createOrder
);

// Customer order history
router.get(
  "/my-orders",
  protect,
  authorize("customer"),
  controller.myOrders
);

// Get one order
router.get(
  "/:id",
  protect,
  authorize("customer"),
  controller.getMyOrder
);

// Create payment
router.post(
  "/:id/create-payment",
  protect,
  authorize("customer"),
  controller.createPayment
);

// Verify payment
router.post(
  "/:id/verify-payment",
  protect,
  authorize("customer"),
  controller.verifyPayment
);

module.exports = router;
