
const mongoose = require("mongoose");
const User = require("../models/User");

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);

    console.log("MongoDB Connected Successfully");
  } catch (error) {
    console.error("MongoDB Error:", error.message);
    process.exit(1);
  }

  // Lets new accounts register without a mobile number
  try {
    await User.upgradeIndexes();
  } catch (error) {
    console.error("Users index update failed:", error.message);
  }
};

module.exports = connectDB;
