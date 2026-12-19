const mongoose = require("mongoose");

const categorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Category name is required"],
      trim: true,
      maxlength: 40,
      unique: true
    },
    description: { type: String, trim: true, maxlength: 200, default: "" }
  },
  { timestamps: true }
);

module.exports = mongoose.model("Category", categorySchema);
