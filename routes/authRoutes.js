const express = require("express");
const { ipKeyGenerator, rateLimit } = require("express-rate-limit");
const router = express.Router();

const controller = require("../controllers/authController");
const passwordReset = require("../controllers/passwordResetController");
const { protect } = require("../middleware/authMiddleware");

// Stops password guessing. Counted per account and address, so students
// sharing the college Wi-Fi do not block each other.
const limitFailures = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip)}:${
      req.user?.id || String(req.body?.username || "").trim().toLowerCase()
    }`,
  message: { message: "Too many attempts. Please try again in 15 minutes." }
});

// Limits for each address. The limits for each account are in
// passwordResetController, so changing address does not help an attacker.
const limitReset = (limit, options) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many attempts. Please try again in 15 minutes." },
    ...options
  });

router.post("/forgot-password", limitReset(30), passwordReset.forgotPassword);
router.post(
  "/resend-reset-otp",
  limitReset(30),
  passwordReset.resendResetOtp
);
router.post(
  "/verify-reset-otp",
  limitReset(50, { skipSuccessfulRequests: true }),
  passwordReset.verifyResetOtp
);
router.post(
  "/reset-password",
  limitReset(30, { skipSuccessfulRequests: true }),
  passwordReset.resetPassword
);

router.post("/register", controller.register);
router.post("/login", limitFailures, controller.login);
router.get("/me", protect, controller.me);
router.patch("/me", protect, limitFailures, controller.updateMe);
router.post(
  "/change-password",
  protect,
  limitFailures,
  controller.changePassword
);

module.exports = router;
