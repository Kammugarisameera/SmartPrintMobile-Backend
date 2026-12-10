
const express = require("express");
const router = express.Router();

const controller = require("../controllers/adminController");
const {
  protect,
  authorize
} = require("../middleware/authMiddleware");

// First admin setup
router.post("/setup", controller.createFirstAdmin);

// Admin-only routes
router.use(protect, authorize("admin"));

router.get("/orders", controller.getAllOrders);

router.patch(
  "/orders/:id/status",
  controller.updateOrderStatus
);

router.post(
  "/orders/:id/verify-pickup-otp",
  controller.verifyPickupOtp
);

module.exports = router;
