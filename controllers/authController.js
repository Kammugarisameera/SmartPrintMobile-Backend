const User = require("../models/User");
const bcrypt = require("bcryptjs");
const generateToken = require("../utils/generateToken");
const HttpError = require("../utils/httpError");
const PushToken = require("../models/PushToken");
const {
  MOBILE,
  checkEmail,
  checkMobile,
  checkPassword,
  normalizeEmail
} = require("../utils/accountRules");

const toText = (value) => (typeof value === "string" ? value.trim() : "");

const publicUser = (user) => ({
  id: user._id,
  username: user.username,
  // Empty for accounts registered without a number
  mobile: user.mobile || "",
  email: user.email || "",
  role: user.role,
  createdAt: user.createdAt
});

function checkUsername(username) {
  if (username.length < 3 || username.length > 30) {
    throw new HttpError(400, "Username must be 3 to 30 characters");
  }

  // A username made of digits could be confused with a mobile number
  if (!/[a-z]/i.test(username)) {
    throw new HttpError(400, "Username must contain a letter");
  }

  // Login treats text with "@" as an email address
  if (username.includes("@")) {
    throw new HttpError(400, "Username cannot contain @");
  }
}

async function checkAvailable(username, mobile, currentUserId, email) {
  const others = currentUserId ? { _id: { $ne: currentUserId } } : {};
  const existing = await User.findOne({
    $or: [
      { username: username.toLowerCase() },
      ...(mobile ? [{ mobile }] : [])
    ],
    ...others
  });

  if (existing) {
    throw new HttpError(
      409,
      existing.username === username.toLowerCase()
        ? "This username is already taken"
        : "This mobile number is already registered"
    );
  }

  if (email && (await User.exists({ email, ...others }))) {
    throw new HttpError(409, "This email is already registered");
  }
}

// Required wherever it is given
function readEmail(body) {
  const email = normalizeEmail(body?.email);

  if (!email) throw new HttpError(400, "Email address is required");
  checkEmail(email);

  return email;
}

// Optional: "" when there is none
function readMobile(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") checkMobile("");

  const mobile = value.trim();

  if (mobile) checkMobile(mobile);
  return mobile;
}

// Username, email and password. A mobile number is no longer needed; older
// apps that still send one get it checked and saved.
exports.register = async (req, res) => {
  const username = toText(req.body?.username);
  const password = req.body?.password;

  if (!username || !req.body?.email || !password) {
    throw new HttpError(400, "Username, email and password are required");
  }

  checkUsername(username);
  const email = readEmail(req.body);
  const mobile = readMobile(req.body?.mobile);
  checkPassword(password);
  await checkAvailable(username, mobile, null, email);

  const user = await User.create({
    username,
    email,
    ...(mobile ? { mobile } : {}),
    passwordHash: await bcrypt.hash(password, 12)
  });

  res.status(201).json({
    message: "Registration successful",
    token: generateToken(user),
    user: publicUser(user)
  });
};

// Login with username, email or (older accounts) mobile number
exports.login = async (req, res) => {
  const login = toText(req.body?.username);
  const password = req.body?.password;

  if (!login || typeof password !== "string" || !password) {
    throw new HttpError(400, "Please enter username and password.");
  }

  const find = (filter) => User.findOne(filter).select("+passwordHash");
  const user =
    (login.includes("@") && (await find({ email: normalizeEmail(login) }))) ||
    (MOBILE.test(login) && (await find({ mobile: login }))) ||
    (await find({ username: login.toLowerCase() }));

  if (!user) {
    throw new HttpError(
      401,
      "You don't have an account. Please register."
    );
  }

  if (!(await bcrypt.compare(password, user.passwordHash))) {
    throw new HttpError(401, "Incorrect password. Please try again.");
  }

  // Told only to someone who knows the password
  if (!user.isActive) {
    throw new HttpError(
      403,
      "Your account is inactive. Please contact the shop."
    );
  }

  res.json({
    message: "Login successful",
    token: generateToken(user),
    user: publicUser(user)
  });
};

exports.me = async (req, res) => {
  res.json({ user: publicUser(req.user) });
};

async function findWithPassword(req) {
  const user = await User.findById(req.user._id).select("+passwordHash");
  const password = req.body?.currentPassword;

  if (
    typeof password !== "string" ||
    !(await bcrypt.compare(password, user.passwordHash))
  ) {
    throw new HttpError(400, "Current password is incorrect");
  }

  return user;
}

// Username, email and mobile are used to login, so the password is required.
// A field left out stays as it is.
exports.updateMe = async (req, res) => {
  const body = req.body || {};
  const username = toText(body.username) || req.user.username;

  if (username.toLowerCase() !== req.user.username) checkUsername(username);

  // An empty mobile removes it
  const changesMobile = body.mobile !== undefined;
  const mobile = changesMobile
    ? readMobile(body.mobile)
    : req.user.mobile || "";

  // The email can be changed but not removed: it resets the password
  const changesEmail = body.email !== undefined;
  const email = changesEmail ? readEmail(body) : "";

  const user = await findWithPassword(req);

  await checkAvailable(username, mobile, user._id, email);

  user.username = username;
  if (changesMobile) user.mobile = mobile || undefined;
  if (changesEmail) user.email = email;
  await user.save();

  res.json({ message: "Profile updated", user: publicUser(user) });
};

exports.changePassword = async (req, res) => {
  checkPassword(req.body?.newPassword);

  const user = await findWithPassword(req);

  user.passwordHash = await bcrypt.hash(req.body.newPassword, 12);
  user.passwordChangedAt = new Date();
  await user.save();

  // Other devices are logged out, this one continues with a new token and
  // registers itself for notifications again
  await PushToken.deleteMany({ user: user._id });

  res.json({
    message: "Password changed",
    token: generateToken(user),
    user: publicUser(user)
  });
};
