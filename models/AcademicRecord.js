const mongoose = require("mongoose");

const YEARS = [1, 2, 3, 4];
const SEMESTERS = [1, 2];
const BRANCHES = [
  "CSE",
  "CSE (AI)",
  "CSE (DS)",
  "ECE",
  "EEE",
  "IT",
  "Mechanical",
  "Civil"
];

const academicRecordSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, "Record title is required"],
      trim: true,
      maxlength: 120
    },
    subject: {
      type: String,
      required: [true, "Subject is required"],
      trim: true,
      maxlength: 80
    },
    description: { type: String, trim: true, maxlength: 500, default: "" },
    year: {
      type: Number,
      required: true,
      enum: { values: YEARS, message: "Select a valid year" }
    },
    semester: {
      type: Number,
      required: true,
      enum: { values: SEMESTERS, message: "Select a valid semester" }
    },
    branch: {
      type: String,
      required: true,
      enum: { values: BRANCHES, message: "Select a valid branch" }
    },
    // Price of one printed copy. 0 means it cannot be ordered.
    price: {
      type: Number,
      required: true,
      min: [0, "Price cannot be negative"]
    },
    fileUrl: { type: String, default: "" },
    fileName: { type: String, default: "" },
    pages: { type: Number, default: 0 },
    // Lets customers open and download the file in the app
    allowDownload: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

academicRecordSchema.index({ year: 1, semester: 1, branch: 1 });

const AcademicRecord = mongoose.model("AcademicRecord", academicRecordSchema);

module.exports = AcademicRecord;
module.exports.YEARS = YEARS;
module.exports.SEMESTERS = SEMESTERS;
module.exports.BRANCHES = BRANCHES;
