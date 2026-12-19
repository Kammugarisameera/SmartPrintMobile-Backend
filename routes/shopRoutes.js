const express = require("express");
const router = express.Router();

const checkoutPage = require("../controllers/checkoutPageController");
const files = require("../controllers/fileController");
const records = require("../controllers/recordController");
const shop = require("../controllers/shopController");
const { protect } = require("../middleware/authMiddleware");

// Public shop information
router.get("/settings", shop.getSettings);
router.get("/categories", shop.getCategories);

router.get("/records", protect, records.getRecords);

// Private files are opened with a short-lived link
router.post("/files/link", protect, files.createLink);
router.get("/files/open/:token", files.openFile);

// Razorpay checkout in the browser, opened with a short-lived link
router.get("/payments/checkout/:token", checkoutPage.showCheckoutPage);
router.post(
  "/payments/checkout/:token/verify",
  checkoutPage.verifyCheckoutPage
);

module.exports = router;
