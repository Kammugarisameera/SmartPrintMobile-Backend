
const express = require("express");
const router = express.Router();

const controller = require("../controllers/productController");
const { protect, authorize } = require("../middleware/authMiddleware");

router.get("/", controller.getProducts);
router.get("/:id", controller.getProduct);

router.post("/", protect, authorize("admin"), controller.createProduct);
router.put("/:id", protect, authorize("admin"), controller.updateProduct);
router.delete("/:id", protect, authorize("admin"), controller.deleteProduct);

module.exports = router;
