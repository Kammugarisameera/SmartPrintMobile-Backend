const HttpError = require("./httpError");

const MOBILE = /^[6-9]\d{9}$/;

// Practical check: one "@", a dot in the domain, no spaces
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function checkMobile(mobile) {
  if (!MOBILE.test(mobile)) {
    throw new HttpError(400, "Enter a valid 10-digit mobile number");
  }
}

// Emails are saved and compared in lower case
const normalizeEmail = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

function checkEmail(email) {
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new HttpError(400, "Enter a valid email address");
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

// Used when a password is reset: upper and lower case, a number and a symbol
function checkStrongPassword(password) {
  checkPassword(password);

  const missing = [
    [/[A-Z]/, "an uppercase letter"],
    [/[a-z]/, "a lowercase letter"],
    [/\d/, "a number"],
    [/[^A-Za-z0-9]/, "a special character"]
  ]
    .filter(([rule]) => !rule.test(password))
    .map(([, name]) => name);

  if (missing.length) {
    throw new HttpError(400, `Password must contain ${missing.join(", ")}`);
  }
}

module.exports = {
  EMAIL,
  MOBILE,
  checkEmail,
  checkMobile,
  checkPassword,
  checkStrongPassword,
  normalizeEmail
};
