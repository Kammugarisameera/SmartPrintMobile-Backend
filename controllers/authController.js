
const User = require("../models/User");
const bcrypt = require("bcryptjs");
const generateToken = require("../utils/generateToken");

exports.register = async (req, res) => {
  try {
    const { username, mobile, password } = req.body;

    if (!username || !mobile || !password) {
      return res.status(400).json({
        message: "Username, mobile and password are required"
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        message: "Password must contain at least 8 characters"
      });
    }

    const existing = await User.findOne({
      $or: [
        { username: username.toLowerCase() },
        { mobile }
      ]
    });

    if (existing) {
      return res.status(409).json({
        message: "Username or mobile already registered"
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = await User.create({
      username,
      mobile,
      passwordHash
    });

    res.status(201).json({
      message: "Registration successful",
      token: generateToken(user),
      user: {
        id: user._id,
        username: user.username,
        mobile: user.mobile,
        role: user.role
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.login = async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        message: "Please enter username and password."
      });
    }

    const user = await User.findOne({
      username: String(username || "").toLowerCase()
    }).select("+passwordHash");

    if (!user) {
      return res.status(401).json({
        message: "You don't have an account. Please register."
      });
    }

    if (!user.isActive) {
      return res.status(401).json({
        message: "Invalid username or password"
      });
    }

    const valid = await bcrypt.compare(
      password || "",
      user.passwordHash
    );

    if (!valid) {
      return res.status(401).json({
        message: "Incorrect password. Please try again."
      });
    }

    res.json({
      message: "Login successful",
      token: generateToken(user),
      user: {
        id: user._id,
        username: user.username,
        mobile: user.mobile,
        role: user.role
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.me = async (req, res) => {
  res.json({
    user: {
      id: req.user._id,
      username: req.user.username,
      mobile: req.user.mobile,
      role: req.user.role
    }
  });
};
