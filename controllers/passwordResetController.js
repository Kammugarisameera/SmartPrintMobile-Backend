const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const PasswordReset = require("../models/PasswordReset");
const PushToken = require("../models/PushToken");
const User = require("../models/User");
const HttpError = require("../utils/httpError");
const {
  checkEmail,
  checkStrongPassword,
  normalizeEmail
} = require("../utils/accountRules");
const { generateOtp } = require("../services/otpService");
const {
  EMAIL_FAILED,
  isEmailConfigured,
  sendResetOtpEmail
} = require("../services/emailService");

const MINUTE = 60 * 1000;
const OTP_MINUTES = 5;
const COOLDOWN_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const MAX_OTPS_PER_HOUR = 5;
const RESET_MINUTES = 10;

const later = (milliseconds) => new Date(Date.now() + milliseconds);

// A 6-digit OTP is easy to guess from a plain hash, so the server's secret
// is part of it
const hashOtp = (email, otp) =>
  crypto
    .createHmac("sha256", process.env.JWT_SECRET)
    .update(`password-reset:${email}:${otp}`)
    .digest("hex");

const hashToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

const matches = (a, b) =>
  a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const readEmail = (req) => {
  const email = normalizeEmail(req.body?.email);

  if (!email) throw new HttpError(400, "Enter your registered email address");
  checkEmail(email);

  return email;
};

// "student@gmail.com" -> "st*****@gmail.com"
const maskEmail = (email) => {
  const [name, domain] = email.split("@");
  const shown = name.slice(0, Math.min(2, Math.max(1, name.length - 1)));

  return `${shown}${"*".repeat(Math.max(1, name.length - shown.length))}@${domain}`;
};

function tooSoon(res, seconds, message) {
  const retryAfter = Math.max(1, Math.ceil(seconds));

  res
    .set("Retry-After", String(retryAfter))
    .status(429)
    .json({ success: false, message, retryAfter });
}

const findAccount = (email) => User.findOne({ email, isActive: true });

// How the last real email went, so other addresses get the same kind of
// answer after about the same time
const lastEmail = { failed: false, duration: 800 };

async function deliver(account, email, otp) {
  if (!account) {
    await new Promise((resolve) => setTimeout(resolve, lastEmail.duration));

    if (lastEmail.failed) throw new HttpError(502, EMAIL_FAILED);
    return;
  }

  const startedAt = Date.now();

  try {
    await sendResetOtpEmail(email, otp, OTP_MINUTES);
    lastEmail.failed = false;
  } catch (error) {
    lastEmail.failed = true;
    throw error;
  } finally {
    lastEmail.duration = Date.now() - startedAt;
  }
}

// Sends a new OTP, which replaces any earlier one.
// Every address gets the same answers and the same limits, so nobody can
// find out here who has an account. An email goes only to real accounts.
async function sendOtp(req, res) {
  const email = readEmail(req);

  if (!isEmailConfigured()) {
    throw new HttpError(
      503,
      "Password reset by email is not available right now. Please contact the shop."
    );
  }

  const account = await findAccount(email);
  const now = Date.now();

  await PasswordReset.updateOne(
    { email },
    { $setOnInsert: { sentCount: 0, lastSentAt: null, windowStartedAt: null } },
    { upsert: true }
  );
  const previous = await PasswordReset.findOne({ email });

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
  // from sending two emails. Any earlier OTP and reset token stop working.
  const reserved = await PasswordReset.updateOne(
    { _id: previous._id, lastSentAt: previous.lastSentAt },
    {
      $set: {
        // Without an account no OTP can ever match
        otpHash: account
          ? hashOtp(email, otp)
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
    await deliver(account, email, otp);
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
    message: `If an account uses this email, an OTP has been sent to ${maskEmail(email)}. Please also check your spam folder.`,
    expiresIn: OTP_MINUTES * 60,
    resendIn: COOLDOWN_SECONDS
  });
}

// Step 1: send the first OTP
exports.forgotPassword = sendOtp;

// Step 1 again: a new OTP, after the cooldown. The old OTP stops working.
exports.resendResetOtp = sendOtp;

// Step 2: exchange the OTP for a one-time reset token
exports.verifyResetOtp = async (req, res) => {
  const email = readEmail(req);
  const otp = typeof req.body.otp === "string" ? req.body.otp.trim() : "";

  if (!/^\d{6}$/.test(otp)) {
    throw new HttpError(400, "Enter the 6-digit OTP");
  }

  // Count the attempt before checking, so guesses cannot run in parallel
  const reset = await PasswordReset.findOneAndUpdate(
    {
      email,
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

  if (!matches(hashOtp(email, otp), reset.otpHash)) {
    const left = MAX_ATTEMPTS - reset.attempts;

    throw new HttpError(
      400,
      left > 0
        ? `Incorrect OTP. ${left} ${left === 1 ? "attempt" : "attempts"} left.`
        : "Incorrect OTP. Please request a new OTP."
    );
  }

  const account = await findAccount(email);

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

  res.json({
    message: "OTP verified. Please set a new password.",
    resetToken,
    expiresIn: RESET_MINUTES * 60
  });
};

const expired = () =>
  new HttpError(400, "Your verification has expired. Please request a new OTP.");

// Step 3: set the new password
exports.resetPassword = async (req, res) => {
  const { resetToken, newPassword } = req.body || {};

  // Checked first, so a rejected password does not use up the token
  checkStrongPassword(newPassword);

  if (typeof resetToken !== "string" || !/^[a-f0-9]{64}$/.test(resetToken)) {
    throw expired();
  }

  const tokenHash = hashToken(resetToken);
  const valid = {
    resetTokenHash: tokenHash,
    resetExpiresAt: { $gt: new Date() }
  };

  const pending = await PasswordReset.findOne(valid);
  if (!pending) throw expired();

  const user = await User.findOne({
    _id: pending.user,
    isActive: true
  }).select("+passwordHash");

  if (!user) {
    throw new HttpError(
      403,
      "Your account is inactive. Please contact the shop."
    );
  }

  // The token is not used up, so the user can choose another password
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw new HttpError(
      400,
      "New password must be different from your old password"
    );
  }

  // Used up here, so the same token cannot reset the password twice
  const reset = await PasswordReset.findOneAndUpdate(valid, {
    $set: {
      otpHash: null,
      resetTokenHash: null,
      resetExpiresAt: null,
      user: null
    }
  });

  if (!reset) throw expired();

  // Logs out every device that uses the old password
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        passwordHash: await bcrypt.hash(newPassword, 12),
        passwordChangedAt: new Date()
      }
    }
  );

  await PushToken.deleteMany({ user: user._id });

  res.json({ message: "Password reset successful. Please login." });
};
