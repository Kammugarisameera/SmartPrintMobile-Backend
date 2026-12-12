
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

module.exports = router;
