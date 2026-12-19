const express = require("express");
const router = express.Router();

const controller = require("../controllers/orderController");
const payments = require("../controllers/paymentController");
const checkoutPage = require("../controllers/checkoutPageController");
const { createUploader } = require("../services/fileService");
const {
  protect,
  authorize
} = require("../middleware/authMiddleware");

const upload = createUploader("", [
  "application/pdf",
  "image/jpeg",
  "image/png"
]);

// Customers only
router.use(protect, authorize("customer"));

// Xerox documents
router.post("/upload", upload.single("document"), controller.uploadDocument);
router.delete("/upload", controller.deleteUpload);

// Orders
router.post("/quote", controller.quoteOrder);
router.post("/", controller.createOrder);
router.get("/my-orders", controller.myOrders);
router.get("/:id", controller.getMyOrder);
router.post("/:id/cancel", controller.cancelMyOrder);
router.post("/:id/pickup-otp", controller.createPickupOtp);

// Payment
router.post("/:id/create-payment", payments.createPayment);
router.post("/:id/verify-payment", payments.verifyPayment);
router.post("/:id/check-payment", payments.checkPayment);
router.post("/:id/payment-failed", payments.reportFailure);
router.post("/:id/payment-link", checkoutPage.createPaymentLink);

module.exports = router;
