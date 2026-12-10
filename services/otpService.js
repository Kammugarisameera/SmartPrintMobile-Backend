
const crypto = require("crypto");

function generateOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashOtp(otp) {
  return crypto
    .createHash("sha256")
    .update(otp)
    .digest("hex");
}

function verifyOtp(otp, hashedOtp) {
  const supplied = Buffer.from(hashOtp(otp));
  const stored = Buffer.from(hashedOtp || "");

  return supplied.length === stored.length &&
    crypto.timingSafeEqual(supplied, stored);
}

module.exports = { generateOtp, hashOtp, verifyOtp };
