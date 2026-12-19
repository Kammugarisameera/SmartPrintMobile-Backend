const Category = require("../models/Category");
const Product = require("../models/Product");
const HttpError = require("../utils/httpError");
const { getSettings, saveSettings } = require("../services/settingsService");

// Shop details and printing prices
exports.getSettings = async (req, res) => {
  res.json(await getSettings());
};

exports.updateSettings = async (req, res) => {
  res.json(await saveSettings(req.body || {}));
};

exports.getCategories = async (req, res) => {
  res.json(await Category.find().sort({ name: 1 }));
};

exports.createCategory = async (req, res) => {
  const name = String(req.body?.name || "").trim();

  const names = (await Category.find().lean()).map((category) =>
    category.name.toLowerCase()
  );

  if (names.includes(name.toLowerCase())) {
    throw new HttpError(409, "This category already exists");
  }

  res.status(201).json(
    await Category.create({ name, description: req.body?.description })
  );
};

// Products of a deleted category are shown under "Other"
exports.deleteCategory = async (req, res) => {
  const category = await Category.findByIdAndDelete(req.params.id);

  if (!category) throw new HttpError(404, "Category not found");

  await Product.updateMany({ category: category.name }, { category: "" });

  res.json({ message: "Category deleted" });
};
