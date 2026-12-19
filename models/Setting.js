const mongoose = require("mongoose");

const price = (message) => ({
  type: Number,
  min: [0, message],
  required: true
});

// One document holding shop details and printing prices.
// Defaults come from .env until the admin saves the settings screen.
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, default: "shop", unique: true },

    shopName: { type: String, trim: true, maxlength: 80, default: "" },
    address: { type: String, trim: true, maxlength: 300, default: "" },
    phone: { type: String, trim: true, maxlength: 20, default: "" },
    openingHours: { type: String, trim: true, maxlength: 120, default: "" },

    bwPrice: price("Black & white price cannot be negative"),
    colorPrice: price("Colour price cannot be negative"),
    a3Multiplier: {
      type: Number,
      min: [1, "A3 multiplier must be at least 1"],
      required: true
    },
    spiralBindingPrice: price("Spiral binding price cannot be negative"),
    normalBindingPrice: price("Normal binding price cannot be negative"),
    urgentCharge: price("Urgent charge cannot be negative")
  },
  { timestamps: true }
);

module.exports = mongoose.model("Setting", settingSchema);
