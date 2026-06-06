const RateLimit = require('../models/RateLimit');

const rateLimiter = async (req, res, next) => {
  const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 60000; // default 1 minute
  const maxLimit = parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100; // default 100 requests

  // Identify client: X-User-Id header, body.userId, or fall back to IP
  const userId = req.headers['x-user-id'] || (req.body && req.body.userId) || req.ip;

  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const key = `ratelimit:${userId}:${windowStart}`;

  try {
    // Atomic increment in MongoDB
    const record = await RateLimit.findOneAndUpdate(
      { key },
      {
        $inc: { count: 1 },
        $setOnInsert: {
          key,
          expiresAt: new Date(windowStart + windowMs + 5000), // expire 5 seconds after window ends
        },
      },
      { upsert: true, new: true }
    );

    const currentCount = record.count;
    const remaining = Math.max(0, maxLimit - currentCount);
    const resetTime = new Date(windowStart + windowMs);

    // Set standard rate limit headers
    res.setHeader('X-RateLimit-Limit', maxLimit);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetTime.toISOString());

    if (currentCount > maxLimit) {
      const retryAfterSeconds = Math.ceil((resetTime.getTime() - now) / 1000);
      res.setHeader('Retry-After', retryAfterSeconds);
      return res.status(429).json({
        error: 'Too Many Requests',
        message: `Rate limit exceeded. Limit is ${maxLimit} requests per ${windowMs / 1000}s.`,
        retryAfter: retryAfterSeconds,
      });
    }

    next();
  } catch (error) {
    console.error(`Rate limiter error: ${error.message}`);
    // Fail-open: Let the request proceed if the rate-limit DB check fails
    next();
  }
};

module.exports = rateLimiter;
