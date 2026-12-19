const Product = require("../models/Product");
const HttpError = require("../utils/httpError");
const { inspectUpload } = require("../services/fileService");

const FIELDS = [
  "name",
  "description",
  "price",
  "stock",
  "imageUrl",
  "category",
  "isActive"
];

const pickFields = (body) =>
  Object.fromEntries(
    FIELDS.filter((field) => body?.[field] !== undefined).map((field) => [
      field,
      body[field]
    ])
  );

const checkStock = ({ stock }) => {
  if (stock !== undefined && !Number.isInteger(Number(stock))) {
    throw new HttpError(400, "Stock must be a whole number");
  }
};

// Get all active products
exports.getProducts = async (req, res) => {
  res.json(await Product.find({ isActive: true }).sort({ createdAt: -1 }));
};

// Get single product
exports.getProduct = async (req, res) => {
  const product = await Product.findOne({
    _id: req.params.id,
    isActive: true
  });

  if (!product) throw new HttpError(404, "Product not found");

  res.json(product);
};

// Create product (Admin only)
exports.createProduct = async (req, res) => {
  const fields = pickFields(req.body);

  checkStock(fields);

  res.status(201).json({
    message: "Product created successfully",
    product: await Product.create(fields)
  });
};

// Update product (Admin only)
exports.updateProduct = async (req, res) => {
  const fields = pickFields(req.body);

  checkStock(fields);

  const product = await Product.findByIdAndUpdate(req.params.id, fields, {
    returnDocument: "after",
    runValidators: true
  });

  if (!product) throw new HttpError(404, "Product not found");

  res.json({
    message: "Product updated successfully",
    product
  });
};

// Delete product (Soft delete)
exports.deleteProduct = async (req, res) => {
  const product = await Product.findByIdAndUpdate(req.params.id, {
    isActive: false
  });

  if (!product) throw new HttpError(404, "Product not found");

  res.json({ message: "Product deactivated successfully" });
};

// Upload a product photo (Admin only)
exports.uploadImage = async (req, res) => {
  if (!req.file) throw new HttpError(400, "Please select an image");

  await inspectUpload(req.file);

  res.status(201).json({
    imageUrl: `/uploads/products/${req.file.filename}`
  });
};
