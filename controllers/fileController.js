const fs = require("fs");
const AcademicRecord = require("../models/AcademicRecord");
const Order = require("../models/Order");
const Upload = require("../models/Upload");
const HttpError = require("../utils/httpError");
const {
  createFileToken,
  readFileToken,
  resolveFile
} = require("../services/fileService");

// Find the file name, or nothing when this user may not open the file
async function findAllowedFile(user, fileUrl) {
  const isAdmin = user.role === "admin";
  const upload = await Upload.findOne({ fileUrl }).lean();

  if (upload && (isAdmin || upload.owner.equals(user._id))) {
    return upload.originalName;
  }

  const record = await AcademicRecord.findOne({ fileUrl }).lean();

  if (record && (isAdmin || (record.isActive && record.allowDownload))) {
    return record.fileName;
  }

  // Documents ordered before uploads were tracked
  const order = await Order.findOne({
    items: {
      $elemMatch: { fileUrl, itemType: { $in: ["xerox", "fast_xerox"] } }
    },
    ...(isAdmin ? {} : { customer: user._id })
  }).lean();

  return order ? "document" : null;
}

// Create a short-lived link for a private file
exports.createLink = async (req, res) => {
  const fileUrl = String(req.body?.fileUrl || "");
  const filePath = resolveFile(fileUrl);
  const fileName = filePath && (await findAllowedFile(req.user, fileUrl));

  if (!fileName) throw new HttpError(404, "File not available");

  if (!fs.existsSync(filePath)) {
    throw new HttpError(404, "This file is no longer stored on the server");
  }

  res.json({
    url: `/api/files/open/${createFileToken(fileUrl, fileName)}`,
    fileName
  });
};

exports.openFile = (req, res, next) => {
  const { fileUrl, fileName } = readFileToken(req.params.token);
  const filePath = resolveFile(fileUrl);

  if (!filePath) throw new HttpError(404, "File not available");

  const type = req.query.download ? "attachment" : "inline";

  res.set({
    "Content-Disposition": `${type}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "private, no-store"
  });

  res.sendFile(filePath, (error) => {
    if (error && !res.headersSent) {
      res.removeHeader("Content-Disposition");
      next(new HttpError(404, "This file is no longer stored on the server"));
    }
  });
};
