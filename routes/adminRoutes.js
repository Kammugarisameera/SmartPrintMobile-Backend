const express = require("express");
const router = express.Router();
const controller = require("../controllers/adminController");
const { protect, authorize } = require("../middleware/authMiddleware");

// One-time first-admin setup; protected by ADMIN_SETUP_KEY in controller.
router.post("/setup", controller.createFirstAdmin);

// Every route below requires a valid admin JWT.
router.use(protect, authorize("admin"));
router.get("/dashboard", controller.getDashboard);
router.get("/products", controller.getAdminProducts);
router.get("/orders", controller.getAllOrders);
router.patch("/orders/:id/status", controller.updateOrderStatus);
router.post("/orders/:id/verify-pickup-otp", controller.verifyPickupOtp);
router.get("/customers", controller.getCustomers);
router.get("/xerox", controller.getXeroxOrders);
router.get("/payments", controller.getPayments);
router.get("/inventory", controller.getInventory);
router.get("/reports", controller.getReports);

module.exports = router;
