const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimiter = require('./middleware/rateLimiter');
const Activity = require('./models/Activity');
const { publishEvent } = require('./config/queue');

const app = express();

// Security and utility middleware
app.use(helmet());
app.use(cors());
app.use(express.json());

// Routes definition
const router = express.Router();

/**
 * @route   POST /api/activities or /activities
 * @desc    Ingest a user activity (Queues the event, returns 202 Accepted)
 * @access  Public
 */
router.post('/activities', rateLimiter, async (req, res) => {
  const { type, metadata } = req.body;
  
  // Extract userId from body or X-User-Id header
  const userId = req.body.userId || req.headers['x-user-id'];

  // Validation
  if (!userId) {
    return res.status(400).json({ error: 'Bad Request', message: 'userId is required in request body or X-User-Id header' });
  }
  if (!type) {
    return res.status(400).json({ error: 'Bad Request', message: 'type (activity type) is required in request body' });
  }

  const correlationId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

  const eventData = {
    userId,
    type,
    timestamp: new Date(),
    metadata: metadata || {},
    correlationId,
  };

  try {
    // Publish the event to RabbitMQ message broker
    await publishEvent(eventData);

    return res.status(202).json({
      status: 'accepted',
      message: 'Activity received and queued for processing',
      correlationId,
    });
  } catch (error) {
    console.error(`API publish error: ${error.message}`);
    // If the queue publisher failed (e.g., RabbitMQ disconnected)
    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'The activity service ingestion queue is currently offline. Please try again later.',
    });
  }
});

/**
 * @route   GET /api/activities or /activities
 * @desc    Get paginated and filtered activities list
 * @access  Public
 */
router.get('/activities', async (req, res) => {
  try {
    const { userId, type, startDate, endDate } = req.query;
    
    // Pagination params
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    // Build query filter dynamically
    const filter = {};
    if (userId) filter.userId = userId;
    if (type) filter.type = type;

    // Date range filter
    if (startDate || endDate) {
      filter.timestamp = {};
      if (startDate) filter.timestamp.$gte = new Date(startDate);
      if (endDate) filter.timestamp.$lte = new Date(endDate);
    }

    // Fetch matching documents
    const activities = await Activity.find(filter)
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit);

    // Count total documents for pagination info
    const total = await Activity.countDocuments(filter);

    return res.status(200).json({
      data: activities,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error(`API fetch error: ${error.message}`);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: error.message,
    });
  }
});

/**
 * @route   GET /api/activities/stats or /activities/stats
 * @desc    Get aggregated stats of activities
 * @access  Public
 */
router.get('/activities/stats', async (req, res) => {
  try {
    const { userId } = req.query;

    // Match filter
    const match = {};
    if (userId) match.userId = userId;

    // Aggregate query
    const stats = await Activity.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$type',
          count: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          type: '$_id',
          count: 1,
        },
      },
      { $sort: { count: -1 } },
    ]);

    // Total count query
    const totalCount = await Activity.countDocuments(match);

    return res.status(200).json({
      total: totalCount,
      breakdown: stats,
    });
  } catch (error) {
    console.error(`API stats error: ${error.message}`);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: error.message,
    });
  }
});

app.use('/api', router);
app.use('/', router);

// Health check endpoint
app.get('/health', async (req, res) => {
  const mongoStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
  
  // Basic status check
  const status = {
    uptime: process.uptime(),
    database: mongoStatus,
    timestamp: new Date(),
  };

  if (mongoStatus === 'connected') {
    return res.status(200).json(status);
  } else {
    return res.status(503).json(status);
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    error: 'Internal Server Error',
    message: 'An unexpected error occurred on the server',
  });
});

module.exports = app;
