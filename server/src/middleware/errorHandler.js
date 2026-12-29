const AppError = require('../utils/AppError');

function notFoundHandler(req, _res, next) {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
}

function sanitizeLogMessage(rawMessage) {
  const cleaned = String(rawMessage || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\bre_[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .trim();
  return cleaned.length > 240 ? `${cleaned.slice(0, 240)}...` : cleaned;
}

function errorHandler(err, req, res, _next) {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error';
  let details = err.details || null;

  // Mongoose invalid ObjectId
  if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid ${err.path}: ${err.value}`;
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    statusCode = 409;
    const fields = Object.keys(err.keyPattern || {});
    message = fields.length
      ? `A record with that ${fields.join(', ')} already exists.`
      : 'Duplicate record detected.';
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    statusCode = 400;
    message = 'Validation failed';
    details = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
  }

  // Malformed JSON payload
  if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Malformed JSON in request body.';
  }

  // Log 5xx errors server-side in all environments without exposing sensitive request data.
  // Skip if the error was already logged with safe upstream diagnostics (e.g. emailService).
  if (statusCode >= 500 && !err._alreadyLogged) {
    const safePath = String(req?.originalUrl || '').split('?')[0];
    console.error('[error]', {
      statusCode,
      name: err.name || 'Error',
      code: err.code ?? null,
      method: req?.method || '',
      path: safePath,
      message: sanitizeLogMessage(err.message),
    });
  }

  // Never leak raw internal exception details to clients in production for unexpected 500s.
  const clientMessage =
    process.env.NODE_ENV === 'production' && statusCode >= 500 && !err.isOperational
      ? 'Internal server error'
      : message;

  const payload = {
    success: false,
    message: clientMessage,
  };

  if (details) {
    payload.errors = details;
  }

  res.status(statusCode).json(payload);
}

module.exports = { notFoundHandler, errorHandler };
