const mongoose = require('mongoose');

const ActivitySchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    type: {
      type: String,
      required: true,
      index: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true, // Auto-create createdAt and updatedAt
  }
);

// Compound index for optimizing combined filter queries
ActivitySchema.index({ userId: 1, timestamp: -1 });
ActivitySchema.index({ type: 1, timestamp: -1 });

module.exports = mongoose.model('Activity', ActivitySchema);
