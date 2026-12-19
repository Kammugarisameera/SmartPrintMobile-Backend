const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const PasswordReset = require("../models/PasswordReset");
const PushToken = require("../models/PushToken");
const User = require("../models/User");
const HttpError = require("../utils/httpError");
const { checkMobile, checkPassword } = require("../utils/accountRules");
const { generateOtp } = require("../services/otpService");
const { SMS_FAILED, isSmsConfigured, sendOtpSms } = require("../services/smsService");

const MINUTE = 60 * 1000;
const OTP_MINUTES = 5;
const COOLDOWN_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const MAX_OTPS_PER_HOUR = 5;
const RESET_MINUTES = 10;

const later = (milliseconds) => new Date(Date.now() + milliseconds);

// A 6-digit OTP is easy to guess from a plain hash, so the server's secret
// is part of it
const hashOtp = (mobile, otp) =>
  crypto
    .createHmac("sha256", process.env.JWT_SECRET)
    .update(`password-reset:${mobile}:${otp}`)
    .digest("hex");

const hashToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

const matches = (a, b) =>
  a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const readMobile = (req) => {
  const mobile =
    typeof req.body?.mobile === "string" ? req.body.mobile.trim() : "";

  checkMobile(mobile);

  return mobile;
};

function tooSoon(res, seconds, message) {
  const retryAfter = Math.max(1, Math.ceil(seconds));

  res
    .set("Retry-After", String(retryAfter))
    .status(429)
    .json({ success: false, message, retryAfter });
}

const findAccount = (mobile) => User.findOne({ mobile, isActive: true });

// How the last real SMS went, so other numbers get the same kind of answer
const lastSms = { failed: false, duration: 600 };

async function deliver(account, mobile, otp) {
  if (!account) {
    await new Promise((resolve) => setTimeout(resolve, lastSms.duration));

    if (lastSms.failed) throw new HttpError(502, SMS_FAILED);
    return;
  }

  const startedAt = Date.now();

  try {
    await sendOtpSms(mobile, otp, OTP_MINUTES);
    lastSms.failed = false;
  } catch (error) {
    lastSms.failed = true;
    throw error;
  } finally {
    lastSms.duration = Date.now() - startedAt;
  }
}

// Step 1: send an OTP. The same request sends it again.
// Every mobile number gets the same answers and the same limits, so nobody
// can find out here who has an account. An SMS goes only to real accounts.
exports.forgotPassword = async (req, res) => {
  const mobile = readMobile(req);

  if (!isSmsConfigured()) {
    throw new HttpError(
      503,
      "OTP by SMS is not available right now. Please contact the shop."
    );
  }

  const account = await findAccount(mobile);
  const now = Date.now();

  await PasswordReset.updateOne(
    { mobile },
    { $setOnInsert: { sentCount: 0, lastSentAt: null, windowStartedAt: null } },
    { upsert: true }
  );
  const previous = await PasswordReset.findOne({ mobile });

  const waited = (now - (previous.lastSentAt?.getTime() || 0)) / 1000;

  if (waited < COOLDOWN_SECONDS) {
    return tooSoon(
      res,
      COOLDOWN_SECONDS - waited,
      "Please wait before asking for another OTP."
    );
  }

  const windowStart = previous.windowStartedAt?.getTime() || 0;
  const newWindow = now - windowStart >= 60 * MINUTE;

  if (!newWindow && previous.sentCount >= MAX_OTPS_PER_HOUR) {
    return tooSoon(
      res,
      (windowStart + 60 * MINUTE - now) / 1000,
      "Too many OTP requests. Please try again after some time."
    );
  }

  const otp = generateOtp();

  // Saved before sending. The filter stops two requests at the same moment
  // from sending two messages.
  const reserved = await PasswordReset.updateOne(
    { _id: previous._id, lastSentAt: previous.lastSentAt },
    {
      $set: {
        // Without an account no OTP can ever match
        otpHash: account
          ? hashOtp(mobile, otp)
          : crypto.randomBytes(32).toString("hex"),
        otpExpiresAt: later(OTP_MINUTES * MINUTE),
        attempts: 0,
        lastSentAt: new Date(now),
        windowStartedAt: newWindow ? new Date(now) : previous.windowStartedAt,
        sentCount: newWindow ? 1 : previous.sentCount + 1,
        user: null,
        resetTokenHash: null,
        resetExpiresAt: null,
        purgeAt: later(24 * 60 * MINUTE)
      }
    }
  );

  if (reserved.modifiedCount === 0) {
    return tooSoon(
      res,
      COOLDOWN_SECONDS,
      "Please wait before asking for another OTP."
    );
  }

  try {
    await deliver(account, mobile, otp);
  } catch (error) {
    // Nothing arrived, so the user may try again without waiting.
    // It still counts towards the limit per hour.
    await PasswordReset.updateOne(
      { _id: previous._id, lastSentAt: new Date(now) },
      { $set: { otpHash: null, lastSentAt: null } }
    );

    throw error;
  }

  res.json({
    message: `If this number is registered, an OTP has been sent to ******${mobile.slice(-4)}.`,
    expiresIn: OTP_MINUTES * 60,
    resendIn: COOLDOWN_SECONDS
  });
};

// Step 2: exchange the OTP for a one-time reset token
exports.verifyResetOtp = async (req, res) => {
  const mobile = readMobile(req);
  const otp = typeof req.body.otp === "string" ? req.body.otp : "";

  if (!/^\d{6}$/.test(otp)) {
    throw new HttpError(400, "Enter the 6-digit OTP");
  }

  // Count the attempt before checking, so guesses cannot run in parallel
  const reset = await PasswordReset.findOneAndUpdate(
    {
      mobile,
      otpHash: { $ne: null },
      otpExpiresAt: { $gt: new Date() },
      attempts: { $lt: MAX_ATTEMPTS }
    },
    { $inc: { attempts: 1 } },
    { returnDocument: "after" }
  );

  if (!reset) {
    throw new HttpError(
      400,
      "This OTP has expired or was entered wrongly too many times. Please request a new OTP."
    );
  }

  if (!matches(hashOtp(mobile, otp), reset.otpHash)) {
    const left = MAX_ATTEMPTS - reset.attempts;

    throw new HttpError(
      400,
      left > 0
        ? `Incorrect OTP. ${left} ${left === 1 ? "attempt" : "attempts"} left.`
        : "Incorrect OTP. Please request a new OTP."
    );
  }

  const account = await findAccount(mobile);

  if (!account) {
    throw new HttpError(400, "Please request a new OTP.");
  }

  const resetToken = crypto.randomBytes(32).toString("hex");

  // An OTP works only once
  const used = await PasswordReset.updateOne(
    { _id: reset._id, otpHash: reset.otpHash },
    {
      $set: {
        otpHash: null,
        user: account._id,
        resetTokenHash: hashToken(resetToken),
        resetExpiresAt: later(RESET_MINUTES * MINUTE)
      }
    }
  );

  if (used.modifiedCount === 0) {
    throw new HttpError(400, "This OTP was already used");
  }

  res.json({ resetToken, expiresIn: RESET_MINUTES * 60 });
};

// Step 3: set the new password
exports.resetPassword = async (req, res) => {
  const { resetToken, newPassword } = req.body || {};

  // Checked first, so a rejected password does not use up the token
  checkPassword(newPassword);

  const reset =
    typeof resetToken === "string" && resetToken
      ? await PasswordReset.findOneAndUpdate(
          {
            resetTokenHash: hashToken(resetToken),
            resetExpiresAt: { $gt: new Date() }
          },
          { $set: { resetTokenHash: null, resetExpiresAt: null } }
        )
      : null;

  if (!reset) {
    throw new HttpError(
      400,
      "Your verification has expired. Please request a new OTP."
    );
  }

  // Logs out every device that uses the old password
  const updated = await User.updateOne(
    { _id: reset.user, isActive: true },
    {
      $set: {
        passwordHash: await bcrypt.hash(newPassword, 12),
        passwordChangedAt: new Date()
      }
    }
  );

  if (updated.matchedCount === 0) {
    throw new HttpError(
      403,
      "Your account is inactive. Please contact the shop."
    );
  }

  await PushToken.deleteMany({ user: reset.user });

  res.json({ message: "Password reset successful. Please login." });
};
