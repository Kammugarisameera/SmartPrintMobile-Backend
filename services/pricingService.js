const mongoose = require("mongoose");
const Product = require("../models/Product");
const Upload = require("../models/Upload");
const AcademicRecord = require("../models/AcademicRecord");
const HttpError = require("../utils/httpError");
const { getSettings } = require("./settingsService");

const MAX_COPIES = 100;
const MAX_LINES = 40;
const MAX_INSTRUCTIONS = 500;

const PRINT_TYPES = ["xerox", "fast_xerox"];
const PRINT_NAMES = {
  xerox: "Xerox / Printing",
  fast_xerox: "Fast Xerox (Urgent)"
};

const round = (amount) => Math.round((amount + Number.EPSILON) * 100) / 100;

const cleanText = (value) =>
  String(value ?? "").trim().slice(0, MAX_INSTRUCTIONS);

const toId = (value) => {
  const id = String(value || "");

  if (!mongoose.isObjectIdOrHexString(id)) {
    throw new HttpError(400, "Invalid item in the order");
  }

  return id;
};

const toQuantity = (value, max, message) => {
  const quantity = Number(value);

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > max) {
    throw new HttpError(400, message);
  }

  return quantity;
};

// "1-3, 7" of a 10 page document means 4 pages. Empty means every page.
function countPages(pageRange, totalPages) {
  const text = String(pageRange || "").replace(/\s+/g, "");

  if (!text) return totalPages;

  if (text.length > 100) throw new HttpError(400, "Page range is too long");

  const pages = new Set();

  for (const part of text.split(",")) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);

    if (!match) {
      throw new HttpError(400, "Enter pages like 1-5, 8");
    }

    const start = Number(match[1]);
    const end = Number(match[2] || match[1]);

    if (start < 1 || end < start || end > totalPages) {
      throw new HttpError(
        400,
        `Page range must be between 1 and ${totalPages}`
      );
    }

    for (let page = start; page <= end; page += 1) pages.add(page);
  }

  return pages.size;
}

// Keep only known printing options
const cleanPrintOptions = (item) => ({
  color: item.color === "color" ? "color" : "black_white",
  sides: item.sides === "double" ? "double" : "single",
  paperSize: item.paperSize === "A3" ? "A3" : "A4",
  binding: ["spiral", "normal"].includes(item.binding)
    ? item.binding
    : "none",
  pageRange: String(item.pageRange || "").replace(/\s+/g, "").slice(0, 100)
});

// Price of one printed copy
function getCopyPrice(options, pages, settings) {
  const rate =
    (options.color === "color" ? settings.colorPrice : settings.bwPrice) *
    (options.paperSize === "A3" ? settings.a3Multiplier : 1);

  const billablePages =
    options.sides === "double" ? Math.ceil(pages / 2) : pages;

  const binding = {
    none: 0,
    spiral: settings.spiralBindingPrice,
    normal: settings.normalBindingPrice
  }[options.binding];

  return round(rate * billablePages + binding);
}

async function pricePrintItem(item, userId, settings) {
  const upload = await Upload.findOne({
    fileUrl: String(item.fileUrl || ""),
    owner: userId
  }).lean();

  if (!upload) {
    throw new HttpError(400, "Please upload your document again");
  }

  const options = cleanPrintOptions(item);
  const pages = countPages(options.pageRange, upload.pages);
  const copies = toQuantity(
    item.copies ?? item.quantity,
    MAX_COPIES,
    `Copies must be between 1 and ${MAX_COPIES}`
  );

  return {
    itemType: item.itemType,
    name: PRINT_NAMES[item.itemType],
    quantity: copies,
    unitPrice: getCopyPrice(options, pages, settings),
    fileUrl: upload.fileUrl,
    fileName: upload.originalName,
    instructions: cleanText(item.instructions),
    printOptions: { ...options, pages, copies }
  };
}

async function priceRecordItem(item) {
  const record = await AcademicRecord.findOne({
    _id: toId(item.record),
    isActive: true
  }).lean();

  if (!record) throw new HttpError(400, "Academic record is not available");

  if (!(record.price > 0)) {
    throw new HttpError(400, `${record.title} cannot be ordered`);
  }

  return {
    itemType: "record",
    record: record._id,
    name: record.title,
    quantity: toQuantity(
      item.quantity,
      MAX_COPIES,
      `Copies must be between 1 and ${MAX_COPIES}`
    ),
    unitPrice: record.price,
    fileUrl: record.fileUrl,
    fileName: record.fileName,
    instructions: cleanText(item.instructions)
  };
}

async function priceProductItem(item) {
  const product = await Product.findOne({
    _id: toId(item.product),
    isActive: true
  }).lean();

  if (!product) throw new HttpError(400, "Product is no longer available");

  const quantity = toQuantity(item.quantity, 1000, "Invalid item quantity");

  if (product.stock < quantity) {
    throw new HttpError(
      400,
      product.stock > 0
        ? `Only ${product.stock} of ${product.name} in stock`
        : `${product.name} is out of stock`
    );
  }

  return {
    itemType: "product",
    product: product._id,
    name: product.name,
    quantity,
    unitPrice: product.price
  };
}

// Printing jobs and academic records
function priceServiceItem(item, userId, settings) {
  return item.itemType === "record"
    ? priceRecordItem(item)
    : pricePrintItem(item, userId, settings);
}

// The same product on two lines must not pass the stock check twice
function mergeProducts(rawItems) {
  const merged = [];
  const byProduct = new Map();

  for (const item of rawItems) {
    if (!item || typeof item !== "object") {
      throw new HttpError(400, "Invalid item in the order");
    }

    const key = item.itemType === "product" ? String(item.product) : null;
    const existing = key && byProduct.get(key);

    if (existing) {
      existing.quantity = Number(existing.quantity) + Number(item.quantity);
      continue;
    }

    const copy = { ...item };
    if (key) byProduct.set(key, copy);
    merged.push(copy);
  }

  return merged;
}

function getTotals(items, settings) {
  const sum = (types) =>
    round(
      items
        .filter((item) => types.includes(item.itemType))
        .reduce((total, item) => total + item.unitPrice * item.quantity, 0)
    );

  const productTotal = sum(["product"]);
  const printingTotal = sum(PRINT_TYPES);
  const recordTotal = sum(["record"]);
  const isUrgent = items.some((item) => item.itemType === "fast_xerox");
  const urgentCharge = isUrgent ? settings.urgentCharge : 0;
  const subtotal = round(productTotal + printingTotal + recordTotal);

  return {
    productTotal,
    printingTotal,
    recordTotal,
    isUrgent,
    urgentCharge,
    subtotal,
    total: round(subtotal + urgentCharge)
  };
}

// The only place where an order gets its prices.
// Prices sent by the app are ignored.
async function priceOrder(rawItems, userId) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new HttpError(400, "Add at least one item");
  }

  if (rawItems.length > MAX_LINES) {
    throw new HttpError(400, `An order can have up to ${MAX_LINES} items`);
  }

  const settings = await getSettings();
  const items = [];

  for (const item of mergeProducts(rawItems)) {
    if (item.itemType === "product") {
      items.push(await priceProductItem(item));
    } else if ([...PRINT_TYPES, "record"].includes(item.itemType)) {
      items.push(await priceServiceItem(item, userId, settings));
    } else {
      throw new HttpError(400, "Invalid item type");
    }
  }

  return { items, ...getTotals(items, settings) };
}

module.exports = {
  MAX_COPIES,
  MAX_LINES,
  PRINT_TYPES,
  cleanPrintOptions,
  cleanText,
  countPages,
  getTotals,
  priceOrder,
  priceServiceItem,
  round,
  toQuantity
};
