const mongoose = require("mongoose");
const Cart = require("../models/Cart");
const Product = require("../models/Product");
const HttpError = require("../utils/httpError");
const { getSettings } = require("../services/settingsService");
const {
  MAX_COPIES,
  MAX_LINES,
  PRINT_TYPES,
  cleanPrintOptions,
  cleanText,
  getTotals,
  priceServiceItem,
  round,
  toQuantity
} = require("../services/pricingService");

const checkId = (id, message) => {
  if (!mongoose.isObjectIdOrHexString(id)) throw new HttpError(400, message);
};

const checkQuantity = (quantity) => {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new HttpError(400, "Invalid item quantity");
  }
};

const stockMessage = (stock) =>
  stock > 0
    ? `Only ${stock} in stock`
    : "Product is out of stock";

async function buildProducts(cartItems) {
  const products = await Product.find({
    _id: { $in: cartItems.map((item) => item.product) }
  }).lean();

  const productsById = new Map(
    products.map((product) => [product._id.toString(), product])
  );

  return cartItems.map((item) => {
    const product = productsById.get(item.product.toString());
    const available = Boolean(
      product && product.isActive && product.stock > 0
    );

    let message = "";

    if (!product || !product.isActive) {
      message = "Product is no longer available";
    } else if (product.stock < item.quantity) {
      message = stockMessage(product.stock);
    }

    return {
      productId: item.product,
      name: product ? product.name : "Unavailable product",
      imageUrl: product ? product.imageUrl : "",
      price: product ? product.price : 0,
      stock: product ? product.stock : 0,
      quantity: item.quantity,
      subtotal: available ? round(product.price * item.quantity) : 0,
      available,
      message
    };
  });
}

// Printing jobs and records, priced with the current settings
const buildServices = (services, userId, settings) =>
  Promise.all(
    services.map(async (service) => {
      const base = {
        id: service._id,
        itemType: service.itemType,
        quantity: service.quantity,
        instructions: service.instructions
      };

      try {
        const priced = await priceServiceItem(service, userId, settings);

        return {
          ...base,
          name: priced.name,
          fileName: priced.fileName,
          fileUrl: priced.fileUrl,
          printOptions: priced.printOptions || null,
          unitPrice: priced.unitPrice,
          subtotal: round(priced.unitPrice * priced.quantity),
          available: true,
          message: ""
        };
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;

        return {
          ...base,
          name: "Unavailable item",
          fileName: "",
          fileUrl: "",
          printOptions: null,
          unitPrice: 0,
          subtotal: 0,
          available: false,
          message: error.message
        };
      }
    })
  );

// Build the cart response using current product details
async function buildCart(userId) {
  const [cart, settings] = await Promise.all([
    Cart.findOne({ user: userId }).lean(),
    getSettings()
  ]);

  const items = await buildProducts(cart?.items || []);
  const services = await buildServices(cart?.services || [], userId, settings);

  const totals = getTotals(
    [
      ...items
        .filter((item) => item.available)
        .map((item) => ({
          itemType: "product",
          unitPrice: item.price,
          quantity: item.quantity
        })),
      ...services.filter((service) => service.available)
    ],
    settings
  );

  return {
    items,
    services,
    itemCount:
      items.reduce((count, item) => count + item.quantity, 0) +
      services.length,
    productTotal: totals.productTotal,
    printingTotal: totals.printingTotal,
    recordTotal: totals.recordTotal,
    urgentCharge: totals.urgentCharge,
    grandTotal: totals.total
  };
}

// Create the cart on first use
async function ensureCart(user) {
  try {
    await Cart.updateOne(
      { user },
      { $setOnInsert: { user } },
      { upsert: true }
    );
  } catch (error) {
    // Another request created the same cart at the same time
    if (error.code !== 11000) throw error;
  }
}

// Get logged-in user's cart
exports.getCart = async (req, res) => {
  res.json(await buildCart(req.user._id));
};

async function findProduct(productId) {
  const product = await Product.findOne({ _id: productId, isActive: true });

  if (!product) throw new HttpError(404, "Product not available");

  return product;
}

// Add product to cart (increases quantity if already added)
exports.addItem = async (req, res) => {
  const { productId, quantity = 1 } = req.body || {};
  const user = req.user._id;

  checkId(productId, "Invalid product ID");
  checkQuantity(quantity);

  const product = await findProduct(productId);

  if (product.stock < quantity) {
    throw new HttpError(400, stockMessage(product.stock));
  }

  await ensureCart(user);

  // Add as a new item only if it is not in the cart yet
  const added = await Cart.updateOne(
    { user, "items.product": { $ne: product._id } },
    { $push: { items: { product: product._id, quantity } } }
  );

  if (added.modifiedCount === 0) {
    // Already in the cart: increase without exceeding stock
    const increased = await Cart.updateOne(
      {
        user,
        items: {
          $elemMatch: {
            product: product._id,
            quantity: { $lte: product.stock - quantity }
          }
        }
      },
      { $inc: { "items.$.quantity": quantity } }
    );

    if (increased.modifiedCount === 0) {
      throw new HttpError(
        400,
        `${stockMessage(product.stock)}. Check the quantity in your cart.`
      );
    }
  }

  res.json(await buildCart(user));
};

// Set item quantity
exports.updateItem = async (req, res) => {
  const { productId } = req.params;
  const { quantity } = req.body || {};

  checkId(productId, "Invalid product ID");
  checkQuantity(quantity);

  const product = await findProduct(productId);

  if (product.stock < quantity) {
    throw new HttpError(400, stockMessage(product.stock));
  }

  const result = await Cart.updateOne(
    { user: req.user._id, "items.product": product._id },
    { $set: { "items.$.quantity": quantity } }
  );

  if (result.matchedCount === 0) {
    throw new HttpError(404, "Product is not in your cart");
  }

  res.json(await buildCart(req.user._id));
};

// Remove product from cart
exports.removeItem = async (req, res) => {
  const { productId } = req.params;

  checkId(productId, "Invalid product ID");

  await Cart.updateOne(
    { user: req.user._id },
    { $pull: { items: { product: productId } } }
  );

  res.json(await buildCart(req.user._id));
};

// Add printing jobs or academic records
exports.addServices = async (req, res) => {
  const user = req.user._id;
  const rawServices = req.body?.services;

  if (
    !Array.isArray(rawServices) ||
    rawServices.length === 0 ||
    rawServices.length > MAX_LINES
  ) {
    throw new HttpError(400, "Add at least one item");
  }

  const settings = await getSettings();
  const services = [];

  for (const raw of rawServices) {
    if (![...PRINT_TYPES, "record"].includes(raw?.itemType)) {
      throw new HttpError(400, "Invalid item type");
    }

    // Pricing also checks the file, page range, copies and record
    const priced = await priceServiceItem(raw, user, settings);

    services.push({
      itemType: raw.itemType,
      quantity: priced.quantity,
      instructions: cleanText(raw.instructions),
      ...(raw.itemType === "record"
        ? { record: priced.record }
        : { fileUrl: priced.fileUrl, ...cleanPrintOptions(raw) })
    });
  }

  await ensureCart(user);

  // The filter keeps the cart within the limit of one order
  const added = await Cart.updateOne(
    { user, [`services.${MAX_LINES - services.length}`]: { $exists: false } },
    { $push: { services: { $each: services } } }
  );

  if (added.modifiedCount === 0) {
    throw new HttpError(400, "Your cart is full. Please place this order first.");
  }

  res.json(await buildCart(user));
};

// Change the copies of a printing job or record
exports.updateService = async (req, res) => {
  checkId(req.params.serviceId, "Invalid cart item");

  const quantity = toQuantity(
    req.body?.quantity,
    MAX_COPIES,
    `Copies must be between 1 and ${MAX_COPIES}`
  );
  const result = await Cart.updateOne(
    { user: req.user._id, "services._id": req.params.serviceId },
    { $set: { "services.$.quantity": quantity } }
  );

  if (result.matchedCount === 0) {
    throw new HttpError(404, "This item is not in your cart");
  }

  res.json(await buildCart(req.user._id));
};

exports.removeService = async (req, res) => {
  checkId(req.params.serviceId, "Invalid cart item");

  await Cart.updateOne(
    { user: req.user._id },
    { $pull: { services: { _id: req.params.serviceId } } }
  );

  res.json(await buildCart(req.user._id));
};
