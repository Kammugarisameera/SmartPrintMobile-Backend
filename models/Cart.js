
const mongoose = require("mongoose");

const cartItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true
    },
    quantity: {
      type: Number,
      required: true,
      min: 1
    }
  },
  { _id: false }
);

// Printing jobs and academic records waiting in the cart
const cartServiceSchema = new mongoose.Schema({
  itemType: {
    type: String,
    enum: ["xerox", "fast_xerox", "record"],
    required: true
  },
  record: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "AcademicRecord",
    default: null
  },
  fileUrl: { type: String, default: "" },
  quantity: { type: Number, required: true, min: 1 },
  color: { type: String, default: "black_white" },
  sides: { type: String, default: "single" },
  paperSize: { type: String, default: "A4" },
  binding: { type: String, default: "none" },
  pageRange: { type: String, default: "" },
  instructions: { type: String, default: "" }
});

// One cart per user. Prices are not stored here, so the cart
// always uses the current product price.
const cartSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true
    },
    items: {
      type: [cartItemSchema],
      default: []
    },
    services: {
      type: [cartServiceSchema],
      default: []
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model("Cart", cartSchema);
