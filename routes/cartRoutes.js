const express = require("express");
const router = express.Router();

const controller = require("../controllers/cartController");
const { protect } = require("../middleware/authMiddleware");

// All cart routes need a logged-in user
router.use(protect);

router.get("/", controller.getCart);
router.post("/items", controller.addItem);
router.patch("/items/:productId", controller.updateItem);
router.delete("/items/:productId", controller.removeItem);

// Printing jobs and academic records
router.post("/services", controller.addServices);
router.patch("/services/:serviceId", controller.updateService);
router.delete("/services/:serviceId", controller.removeService);

module.exports = router;
