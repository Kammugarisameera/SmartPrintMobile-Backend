
const mongoose = require("mongoose");

const orderItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      default: null
    },
    record: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AcademicRecord",
      default: null
    },
    itemType: {
      type: String,
      enum: ["product", "xerox", "fast_xerox", "record"],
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
    // Units really taken from stock. Less than quantity after a shortage.
    stockTaken: {
      type: Number,
      min: 0
    },
    fileUrl: {
      type: String,
      default: ""
    },
    fileName: {
      type: String,
      default: ""
    },
    instructions: {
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
      },
      paperSize: {
        type: String,
        enum: ["A4", "A3"],
        default: "A4"
      },
      binding: {
        type: String,
        enum: ["none", "spiral", "normal"],
        default: "none"
      },
      pageRange: { type: String, default: "" }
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
    // Flat charge added once when the order contains Fast Xerox
    urgentCharge: {
      type: Number,
      default: 0,
      min: 0
    },
    isUrgent: {
      type: Boolean,
      default: false
    },
    instructions: {
      type: String,
      default: ""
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
    paymentMethod: {
      type: String,
      default: ""
    },
    paymentError: {
      type: String,
      default: ""
    },
    paidAt: {
      type: Date,
      default: null
    },
    // True while this order's products are taken out of stock
    stockDeducted: {
      type: Boolean,
      default: false
    },
    // Paid, but a product sold out before the payment was confirmed
    stockShortage: {
      type: Boolean,
      default: false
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
    otpAttempts: {
      type: Number,
      default: 0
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

orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ paymentOrderId: 1 });

// The OTP hash must never leave the server
orderSchema.set("toJSON", {
  transform: (doc, ret) => {
    delete ret.pickupOtpHash;
    return ret;
  }
});

module.exports = mongoose.model("Order", orderSchema);
