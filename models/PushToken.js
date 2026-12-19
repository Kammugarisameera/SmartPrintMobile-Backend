const mongoose = require("mongoose");

// A phone that receives notifications. A phone belongs to one account at a
// time: the last customer who logged in on it. Tokens are never sent back
// by the API.
const pushTokenSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true
    },
    platform: { type: String, enum: ["android", "ios"], required: true }
  },
  { timestamps: true }
);

module.exports = mongoose.model("PushToken", pushTokenSchema);
