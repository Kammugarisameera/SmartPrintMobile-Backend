const express = require("express");
const router = express.Router();
const controller = require("../controllers/adminController");
const payments = require("../controllers/paymentController");
const products = require("../controllers/productController");
const records = require("../controllers/recordController");
const shop = require("../controllers/shopController");
const { createUploader } = require("../services/fileService");
const { protect, authorize } = require("../middleware/authMiddleware");

const images = ["image/jpeg", "image/png"];
const productImage = createUploader("products", images);
const recordFile = createUploader("records", ["application/pdf", ...images]);

// One-time first-admin setup; protected by ADMIN_SETUP_KEY in controller.
router.post("/setup", controller.createFirstAdmin);

// Every route below requires a valid admin JWT.
router.use(protect, authorize("admin"));
router.get("/dashboard", controller.getDashboard);
router.get("/reports", controller.getReports);

router.get("/orders", controller.getAllOrders);
router.get("/orders/:id", controller.getOrder);
router.patch("/orders/:id/status", controller.updateOrderStatus);
router.post("/orders/:id/verify-pickup-otp", controller.verifyPickupOtp);
router.post("/orders/:id/sync-payment", payments.syncPayment);
router.get("/xerox", controller.getXeroxOrders);
router.get("/payments", controller.getPayments);

router.get("/customers", controller.getCustomers);
router.get("/customers/:id/orders", controller.getCustomerOrders);
router.patch("/customers/:id/status", controller.updateCustomerStatus);

router.get("/products", controller.getAdminProducts);
router.post(
  "/products/image",
  productImage.single("image"),
  products.uploadImage
);
router.get("/inventory", controller.getInventory);
router.patch("/inventory/:id", controller.adjustStock);

router.get("/records", records.getAdminRecords);
router.post("/records", records.createRecord);
router.put("/records/:id", records.updateRecord);
router.delete("/records/:id", records.deleteRecord);
router.post(
  "/records/:id/file",
  recordFile.single("document"),
  records.uploadRecordFile
);

router.post("/categories", shop.createCategory);
router.delete("/categories/:id", shop.deleteCategory);
router.put("/settings", shop.updateSettings);

module.exports = router;
