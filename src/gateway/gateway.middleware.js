import { ownerState } from "../modules/business-application/owner-lifecycle.js";
import crypto from "crypto";
import { isCurrentSession, sessionTokenFrom, verifySessionToken } from "../modules/auth/session-security.js";
import User from "../modules/auth/auth.model.js";

/**
 * Attaches a unique Request ID (UUID) to every incoming request.
 * Exposes it in the `X-Request-Id` response header for tracing.
 */
export const requestIdMiddleware = (req, res, next) => {
  const reqId = req.headers["x-request-id"] || crypto.randomUUID();
  req.id = reqId;
  res.setHeader("X-Request-Id", reqId);
  next();
};

/**
 * Gateway JWT authentication middleware.
 * Verifies Bearer token or cookie, populates `req.user`.
 */
export const gatewayAuthenticate = async (req, res, next) => {
  try {
    const token = sessionTokenFrom(req);

    if (!token) {
      return res.status(401).json({
        success: false,
        statusCode: 401,
        message: "Authentication required",
        requestId: req.id,
      });
    }

    const decoded = verifySessionToken(token);
    const user = await User.findById(decoded.id).select("-password +revokedSessions");

    if (!user) {
      return res.status(401).json({
        success: false,
        statusCode: 401,
        message: "User account not found or deleted",
        requestId: req.id,
      });
    }

    if (!isCurrentSession(user, decoded, token) || decoded.purpose === "activation" || ownerState(user) !== "ACTIVE") return res.status(403).json({success:false,message:"Account activation or password change required."});
    req.user = user;
    next();
  } catch (err) {
    const isExpired = err.name === "TokenExpiredError";
    return res.status(401).json({
      success: false,
      statusCode: 401,
      message: isExpired ? "Session expired, please login again" : "Invalid authentication token",
      requestId: req.id,
    });
  }
};

/**
 * Optional Gateway JWT authentication middleware.
 * If token is present, populates `req.user`. If not, continues without error.
 */
export const gatewayOptionalAuth = async (req, res, next) => {
  try {
    const token = sessionTokenFrom(req);

    if (token) {
      const decoded = verifySessionToken(token);
      const user = await User.findById(decoded.id).select("-password +revokedSessions");
      if (isCurrentSession(user, decoded, token) && decoded.purpose !== "activation" && ownerState(user) === "ACTIVE") req.user = user;
    }
  } catch (_err) {
    // Continue silently if invalid or expired
  }
  next();
};


/**
 * Gateway Role Authorization Middleware.
 * Usage: gatewayAuthorize("owner", "admin")
 */
export const gatewayAuthorize = (...roles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      statusCode: 401,
      message: "Authentication required",
      requestId: req.id,
    });
  }

  if (!roles.includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      statusCode: 403,
      message: `Forbidden: role '${req.user.role}' is not authorized to access this resource`,
      requestId: req.id,
    });
  }

  next();
};

/**
 * Centralized Gateway Error Handler.
 * Formats errors consistently, scrubs stack traces in production, and includes the Request ID.
 */
export const gatewayErrorHandler = (err, req, res, _next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || "Internal Server Error";

  if (err.name === "ValidationError") {
    statusCode = 400;
    const messages = Object.values(err.errors || {}).map((e) => e.message);
    message = messages.join(", ");
  } else if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid format for field ${err.path}`;
  } else if (err.code === 11000) {
    statusCode = 409;
    const field = Object.keys(err.keyValue || {})[0] || "field";
    message = `Duplicate entry for ${field}`;
  } else if (err.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid token";
  } else if (err.name === "TokenExpiredError") {
    statusCode = 401;
    message = "Token expired";
  }

  if (err.retryAfterSeconds) {
    res.setHeader("Retry-After", err.retryAfterSeconds);
  }

  if (statusCode >= 500) {
    if (/^\/api\/(?:whatsapp\/|auth\/phone\/|doctors\/(?:prescriptions|scribe))/i.test(req.originalUrl || "")) {
      console.error(`[${req.id}] Sensitive endpoint error (${statusCode})`);
      if (statusCode === 500) message = "This request could not be completed.";
    } else console.error(`[${req.id}] Server Error:`, err);
  }

  res.status(statusCode).json({
    success: false,
    statusCode,
    message,
    ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
    requestId: req.id,
    ...(err.code === "OWNER_ACTIVATION_REQUIRED" ? { code: err.code } : {}),
    ...(process.env.NODE_ENV !== "production" && statusCode >= 500 && !/^\/api\/doctors\/scribe\//i.test(req.originalUrl || "") ? { stack: err.stack } : {}),
  });
};
