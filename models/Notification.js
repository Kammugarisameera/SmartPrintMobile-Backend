const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true
    },
    type: {
      type: String,
      enum: [
        "placed",
        "paid",
        "confirmed",
        "preparing",
        "ready",
        "picked_up",
        "cancelled"
      ],
      required: true
    },
    title: { type: String, required: true },
    body: { type: String, required: true },

    // Identifies one status update, so it can never be saved or sent twice
    eventKey: { type: String, required: true, unique: true, select: false },

    readAt: { type: Date, default: null }
  },
  { timestamps: true }
);

notificationSchema.index({ user: 1, createdAt: -1 });

module.exports = mongoose.model("Notification", notificationSchema);
