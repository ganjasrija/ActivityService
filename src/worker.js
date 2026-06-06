require('dotenv').config();
const mongoose = require('mongoose');
const amqp = require('amqplib');
const connectDB = require('./config/db');
const Activity = require('./models/Activity');

const queueName = process.env.RABBITMQ_QUEUE || 'activity_queue';
const rabbitUrl = process.env.RABBITMQ_URL || 'amqp://localhost';
let connection = null;
let channel = null;

const startWorker = async () => {
  // Connect to MongoDB
  await connectDB();

  // Connect to RabbitMQ
  try {
    console.log(`Worker connecting to RabbitMQ at ${rabbitUrl}...`);
    connection = await amqp.connect(rabbitUrl);
    channel = await connection.createChannel();
    
    await channel.assertQueue(queueName, {
      durable: true,
    });
    
    // Set prefetch to 1 to ensure load leveling (worker gets 1 message at a time)
    channel.prefetch(1);
    
    console.log(`Worker active, listening for events on queue: "${queueName}"`);

    channel.consume(queueName, async (msg) => {
      if (!msg) return;

      let eventData;
      try {
        eventData = JSON.parse(msg.content.toString());
        console.log(`Worker received event:`, eventData);

        const { userId, type, timestamp, metadata } = eventData;

        // Basic validation
        if (!userId || !type) {
          console.error(`Invalid message payload (missing userId or type):`, eventData);
          // Acknowledge to remove from queue since it's a permanent validation failure (malformed message)
          channel.ack(msg);
          return;
        }

        // Save activity to MongoDB
        const activity = new Activity({
          userId,
          type,
          timestamp: timestamp ? new Date(timestamp) : new Date(),
          metadata: metadata || {},
        });

        await activity.save();
        console.log(`Activity successfully persisted to database: ID ${activity._id}`);

        // Acknowledge message processing completion
        channel.ack(msg);
      } catch (error) {
        console.error(`Worker error processing message: ${error.message}`);
        
        // Check if database connection is lost, in which case we want to requeue the message
        const isDbDisconnected = mongoose.connection.readyState !== 1;
        
        if (isDbDisconnected) {
          console.warn('MongoDB not connected. Requeuing message for retry.');
          // Requeue message: true
          channel.nack(msg, false, true);
        } else {
          console.error('Discarding malformed/un-processable message.');
          // Do not requeue: false (drops the message, or sends to DLQ if configured)
          channel.nack(msg, false, false);
        }
      }
    });

    // Handle connection closure
    connection.on('close', () => {
      console.warn('Worker RabbitMQ connection lost. Retrying in 5s...');
      setTimeout(startWorker, 5000);
    });

  } catch (error) {
    console.error(`Worker failed to start: ${error.message}`);
    setTimeout(startWorker, 5000);
  }
};

// Start the worker process
startWorker();

// Graceful shutdown handling
const gracefulShutdown = async () => {
  console.log('Worker shutting down gracefully...');
  try {
    if (channel) await channel.close();
    if (connection) await connection.close();
    await mongoose.connection.close();
    console.log('Worker connections closed. Exit complete.');
    process.exit(0);
  } catch (error) {
    console.error(`Error during worker shutdown: ${error.message}`);
    process.exit(1);
  }
};

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
