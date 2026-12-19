const multer = require("multer");
const HttpError = require("../utils/httpError");

function notFound(req, res, next) {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.originalUrl}`
  });
}

// Turn known errors into a status code and a message the user can act on
function describeError(err) {
  // Our own errors are always written for the user, also 502 and 503
  if (err instanceof HttpError) return [err.statusCode, err.message];

  if (err instanceof multer.MulterError) {
    const messages = {
      LIMIT_FILE_SIZE: "File is too large. Maximum size is 10 MB.",
      LIMIT_UNEXPECTED_FILE: "Unexpected file field"
    };

    return [400, messages[err.code] || err.message];
  }

  if (err.name === "ValidationError") {
    const first = Object.values(err.errors || {})[0];
    return [400, first ? first.message : "Invalid details"];
  }

  if (err.name === "CastError") return [400, "Invalid ID or value"];
  if (err.code === 11000) return [409, "This record already exists"];
  if (err.statusCode && err.statusCode < 500) {
    return [err.statusCode, err.message];
  }

  return [err.statusCode || 500, null];
}

function errorHandler(err, req, res, next) {
  const [statusCode, message] = describeError(err);

  if (statusCode >= 500 && !(err instanceof HttpError)) console.error(err);

  if (res.headersSent) return next(err);

  // Internal details are logged, never sent to the app
  res.status(statusCode).json({
    success: false,
    message: message || "Something went wrong. Please try again."
  });
}

module.exports = { notFound, errorHandler };
