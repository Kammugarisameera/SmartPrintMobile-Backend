
const mongoose = require("mongoose");
const Cart = require("../models/Cart");
const Product = require("../models/Product");

const isValidId = (id) => mongoose.isObjectIdOrHexString(id);

const isValidQuantity = (quantity) =>
  Number.isInteger(quantity) && quantity >= 1;

const stockMessage = (stock) =>
  stock > 0
    ? `Only ${stock} in stock`
    : "Product is out of stock";

// Build the cart response using current product details
async function buildCart(userId) {
  const cart = await Cart.findOne({ user: userId }).lean();
  const cartItems = cart ? cart.items : [];

  const products = await Product.find({
    _id: { $in: cartItems.map((item) => item.product) }
  }).lean();

  const productsById = new Map(
    products.map((product) => [product._id.toString(), product])
  );

  let itemCount = 0;
  let grandTotal = 0;

  const items = cartItems.map((item) => {
    const product = productsById.get(item.product.toString());
    const available = Boolean(
      product && product.isActive && product.stock > 0
    );
    const subtotal = available ? product.price * item.quantity : 0;

    let message = "";

    if (!product || !product.isActive) {
      message = "Product is no longer available";
    } else if (product.stock < item.quantity) {
      message = stockMessage(product.stock);
    }

    itemCount += item.quantity;
    grandTotal += subtotal;

    return {
      productId: item.product,
      name: product ? product.name : "Unavailable product",
      imageUrl: product ? product.imageUrl : "",
      price: product ? product.price : 0,
      stock: product ? product.stock : 0,
      quantity: item.quantity,
      subtotal: Number(subtotal.toFixed(2)),
      available,
      message
    };
  });

  return {
    items,
    itemCount,
    grandTotal: Number(grandTotal.toFixed(2))
  };
}

// Get logged-in user's cart
exports.getCart = async (req, res) => {
  try {
    res.json(await buildCart(req.user._id));
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

// Add product to cart (increases quantity if already added)
exports.addItem = async (req, res) => {
  try {
    const { productId, quantity = 1 } = req.body || {};
    const user = req.user._id;

    if (!isValidId(productId)) {
      return res.status(400).json({
        message: "Invalid product ID"
      });
    }

    if (!isValidQuantity(quantity)) {
      return res.status(400).json({
        message: "Invalid item quantity"
      });
    }

    const product = await Product.findOne({
      _id: productId,
      isActive: true
    });

    if (!product) {
      return res.status(404).json({
        message: "Product not available"
      });
    }

    if (product.stock < quantity) {
      return res.status(400).json({
        message: stockMessage(product.stock)
      });
    }

    // Create the cart on first use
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
        return res.status(400).json({
          message: `${stockMessage(product.stock)}. Check the quantity in your cart.`
        });
      }
    }

    res.json(await buildCart(user));
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

// Set item quantity
exports.updateItem = async (req, res) => {
  try {
    const { productId } = req.params;
    const { quantity } = req.body || {};

    if (!isValidId(productId)) {
      return res.status(400).json({
        message: "Invalid product ID"
      });
    }

    if (!isValidQuantity(quantity)) {
      return res.status(400).json({
        message: "Invalid item quantity"
      });
    }

    const product = await Product.findOne({
      _id: productId,
      isActive: true
    });

    if (!product) {
      return res.status(404).json({
        message: "Product not available"
      });
    }

    if (product.stock < quantity) {
      return res.status(400).json({
        message: stockMessage(product.stock)
      });
    }

    const result = await Cart.updateOne(
      { user: req.user._id, "items.product": product._id },
      { $set: { "items.$.quantity": quantity } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        message: "Product is not in your cart"
      });
    }

    res.json(await buildCart(req.user._id));
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

// Remove product from cart
exports.removeItem = async (req, res) => {
  try {
    const { productId } = req.params;

    if (!isValidId(productId)) {
      return res.status(400).json({
        message: "Invalid product ID"
      });
    }

    await Cart.updateOne(
      { user: req.user._id },
      { $pull: { items: { product: productId } } }
    );

    res.json(await buildCart(req.user._id));
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};
