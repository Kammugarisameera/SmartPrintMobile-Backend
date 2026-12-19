const HttpError = require("./httpError");

const MOBILE = /^[6-9]\d{9}$/;

function checkMobile(mobile) {
  if (!MOBILE.test(mobile)) {
    throw new HttpError(400, "Enter a valid 10-digit mobile number");
  }
}

function checkPassword(password) {
  if (typeof password !== "string" || password.length < 8) {
    throw new HttpError(400, "Password must contain at least 8 characters");
  }

  // bcrypt ignores everything after 72 bytes
  if (Buffer.byteLength(password) > 72) {
    throw new HttpError(400, "Password is too long");
  }
}

module.exports = { MOBILE, checkMobile, checkPassword };
