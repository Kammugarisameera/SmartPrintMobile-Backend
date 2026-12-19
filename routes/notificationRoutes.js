const express = require("express");
const { rateLimit } = require("express-rate-limit");
const router = express.Router();

const controller = require("../controllers/notificationController");
const { protect, authorize } = require("../middleware/authMiddleware");

// The app asks for updates regularly. Counted per account instead of per
// address, so a full college Wi-Fi does not use up the shared limit.
router.use(
  protect,
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 400,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.user.id,
    message: { message: "Too many requests. Please try again later." }
  })
);

// Any account may detach the phone it is using
router.delete("/push-token", controller.removePushToken);

router.use(authorize("customer"));
router.get("/", controller.getNotifications);
router.post("/read-all", controller.markAllRead);
router.post("/push-token", controller.savePushToken);
router.patch("/:id/read", controller.markRead);

module.exports = router;
