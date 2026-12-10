
const mongoose = require("mongoose");

const orderItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      default: null
    },
    itemType: {
      type: String,
      enum: ["product", "xerox"],
      required: true
    },
    name: {
      type: String,
      required: true
    },
    quantity: {
      type: Number,
      required: true,
      min: 1
    },
    unitPrice: {
      type: Number,
      required: true,
      min: 0
    },
    fileUrl: {
      type: String,
      default: ""
    },
    printOptions: {
      pages: { type: Number, default: 0 },
      copies: { type: Number, default: 1 },
      color: {
        type: String,
        enum: ["black_white", "color"],
        default: "black_white"
      },
      sides: {
        type: String,
        enum: ["single", "double"],
        default: "single"
      }
    }
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: items => items.length > 0,
        message: "Order must contain at least one item"
      }
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0
    },
    total: {
      type: Number,
      required: true,
      min: 0
    },
    paymentStatus: {
      type: String,
      enum: ["pending", "paid", "failed", "refunded"],
      default: "pending"
    },
    paymentProvider: {
      type: String,
      enum: ["razorpay", "cash", "none"],
      default: "none"
    },
    paymentOrderId: {
      type: String,
      default: ""
    },
    paymentId: {
      type: String,
      default: ""
    },
    status: {
      type: String,
      enum: [
        "placed",
        "confirmed",
        "preparing",
        "ready",
        "picked_up",
        "cancelled"
      ],
      default: "placed"
    },
    pickupOtpHash: {
      type: String,
      select: false
    },
    otpExpiresAt: {
      type: Date,
      default: null
    },
    pickedUpAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model("Order", orderSchema);
