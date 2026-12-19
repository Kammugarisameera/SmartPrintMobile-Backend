const User = require("../models/User");
const bcrypt = require("bcryptjs");
const generateToken = require("../utils/generateToken");
const HttpError = require("../utils/httpError");
const PushToken = require("../models/PushToken");
const {
  MOBILE,
  checkMobile,
  checkPassword
} = require("../utils/accountRules");

const toText = (value) => (typeof value === "string" ? value.trim() : "");

const publicUser = (user) => ({
  id: user._id,
  username: user.username,
  mobile: user.mobile,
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
}

async function checkAvailable(username, mobile, currentUserId) {
  const existing = await User.findOne({
    $or: [{ username: username.toLowerCase() }, { mobile }],
    ...(currentUserId ? { _id: { $ne: currentUserId } } : {})
  });

  if (existing) {
    throw new HttpError(409, "Username or mobile already registered");
  }
}

exports.register = async (req, res) => {
  const username = toText(req.body?.username);
  const mobile = toText(req.body?.mobile);
  const password = req.body?.password;

  if (!username || !mobile || !password) {
    throw new HttpError(400, "Username, mobile and password are required");
  }

  checkUsername(username);
  checkMobile(mobile);
  checkPassword(password);
  await checkAvailable(username, mobile);

  const user = await User.create({
    username,
    mobile,
    passwordHash: await bcrypt.hash(password, 12)
  });

  res.status(201).json({
    message: "Registration successful",
    token: generateToken(user),
    user: publicUser(user)
  });
};

// Login with username or mobile number
exports.login = async (req, res) => {
  const login = toText(req.body?.username);
  const password = req.body?.password;

  if (!login || typeof password !== "string" || !password) {
    throw new HttpError(400, "Please enter username and password.");
  }

  const user =
    (MOBILE.test(login) &&
      (await User.findOne({ mobile: login }).select("+passwordHash"))) ||
    (await User.findOne({ username: login.toLowerCase() }).select(
      "+passwordHash"
    ));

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

// Username and mobile are used to login, so the password is required
exports.updateMe = async (req, res) => {
  const username = toText(req.body?.username) || req.user.username;
  const mobile = toText(req.body?.mobile) || req.user.mobile;

  if (username.toLowerCase() !== req.user.username) checkUsername(username);
  checkMobile(mobile);

  const user = await findWithPassword(req);

  await checkAvailable(username, mobile, user._id);

  user.username = username;
  user.mobile = mobile;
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
