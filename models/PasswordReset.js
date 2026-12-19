const mongoose = require("mongoose");

// One document per mobile number, also for numbers without an account, so
// both behave the same. Only hashes are saved, never the OTP itself.
const passwordResetSchema = new mongoose.Schema(
  {
    mobile: { type: String, required: true, unique: true },

    // Set after a correct OTP
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    },

    otpHash: { type: String, default: null },
    otpExpiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },

    // Resend cooldown and the limit per hour
    lastSentAt: { type: Date, default: null },
    windowStartedAt: { type: Date, default: null },
    sentCount: { type: Number, default: 0 },

    // Given after a correct OTP, and used once to set the new password
    resetTokenHash: { type: String, default: null },
    resetExpiresAt: { type: Date, default: null },

    // MongoDB deletes old documents by itself
    purgeAt: { type: Date, default: null }
  },
  // A new name: the first version had one document per account
  { collection: "password_otps" }
);

passwordResetSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
passwordResetSchema.index({ resetTokenHash: 1 });

module.exports = mongoose.model("PasswordReset", passwordResetSchema);
