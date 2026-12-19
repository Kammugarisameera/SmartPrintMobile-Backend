const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const { PDFDocument } = require("pdf-lib");
const HttpError = require("../utils/httpError");

const UPLOAD_DIR = path.join(__dirname, "..", "uploads");
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const EXTENSIONS = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png"
};

// folder: "" for customer documents, "records" or "products"
function createUploader(folder, allowedTypes) {
  const directory = path.join(UPLOAD_DIR, folder);

  fs.mkdirSync(directory, { recursive: true });

  return multer({
    storage: multer.diskStorage({
      destination: directory,
      filename: (req, file, cb) =>
        cb(null, `${crypto.randomUUID()}${EXTENSIONS[file.mimetype]}`)
    }),
    limits: { fileSize: MAX_FILE_SIZE, files: 1 },
    fileFilter: (req, file, cb) => {
      if (allowedTypes.includes(file.mimetype)) return cb(null, true);

      const names = allowedTypes.includes("application/pdf")
        ? "PDF, JPG and PNG"
        : "JPG and PNG";

      cb(new HttpError(400, `Only ${names} files are allowed`));
    }
  });
}

const removeFile = (filePath) =>
  fs.promises.unlink(filePath).catch(() => {});

// The type sent by the app can be wrong, so check the file itself
const matchesType = (data, mimeType) => {
  if (mimeType === "application/pdf") {
    return data.subarray(0, 1024).includes("%PDF-");
  }

  if (mimeType === "image/jpeg") {
    return data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  }

  return data
    .subarray(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
};

// Check an uploaded file and count its pages. Bad files are deleted.
async function inspectUpload(file) {
  try {
    const data = await fs.promises.readFile(file.path);

    if (!matchesType(data, file.mimetype)) {
      throw new HttpError(400, "This file is damaged or not a PDF, JPG or PNG");
    }

    if (file.mimetype !== "application/pdf") return 1;

    let pages = 0;

    try {
      const pdf = await PDFDocument.load(data, {
        ignoreEncryption: true,
        updateMetadata: false
      });

      pages = pdf.getPageCount();
    } catch {
      // Reported below
    }

    if (pages < 1) {
      throw new HttpError(
        400,
        "Unable to read this PDF. Please check that it opens and has no password."
      );
    }

    return pages;
  } catch (error) {
    await removeFile(file.path);
    throw error;
  }
}

// Multer reads file names as latin1; phones send UTF-8
const getOriginalName = (file) =>
  Buffer.from(file.originalname, "latin1")
    .toString("utf8")
    .replace(/[\r\n"\\/]/g, "_")
    .slice(-120);

// Turn "/uploads/..." into a path, only for names created by this server
function resolveFile(fileUrl) {
  const match =
    /^\/uploads\/((?:records\/)?[A-Za-z0-9-]+\.(?:pdf|jpg|jpeg|png))$/.exec(
      String(fileUrl || "")
    );

  return match ? path.join(UPLOAD_DIR, match[1]) : null;
}

// Short-lived link, so the phone's browser can open a private file
const createFileToken = (fileUrl, fileName) =>
  jwt.sign(
    { purpose: "file", fileUrl, fileName },
    process.env.JWT_SECRET,
    { expiresIn: "10m" }
  );

function readFileToken(token) {
  try {
    const data = jwt.verify(token, process.env.JWT_SECRET);

    if (data.purpose === "file") return data;
  } catch {
    // Reported below
  }

  throw new HttpError(403, "This link has expired. Open the file again.");
}

module.exports = {
  UPLOAD_DIR,
  createFileToken,
  createUploader,
  getOriginalName,
  inspectUpload,
  readFileToken,
  removeFile,
  resolveFile
};
