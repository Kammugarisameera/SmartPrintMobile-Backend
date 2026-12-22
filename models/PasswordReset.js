const mongoose = require("mongoose");

// One document per email address, also for addresses without an account, so
// both behave the same. Only hashes are saved, never the OTP or the token.
const passwordResetSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true },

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
  // A new name: earlier versions had one document per mobile number
  { collection: "password_reset_emails" }
);

passwordResetSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
passwordResetSchema.index({ resetTokenHash: 1 });

module.exports = mongoose.model("PasswordReset", passwordResetSchema);
