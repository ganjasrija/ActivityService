const amqp = require('amqplib');

let connection = null;
let channel = null;
const queueName = process.env.RABBITMQ_QUEUE || 'activity_queue';
const rabbitUrl = process.env.RABBITMQ_URL || 'amqp://localhost';

const connectQueue = async () => {
  try {
    console.log(`Connecting to RabbitMQ at ${rabbitUrl}...`);
    connection = await amqp.connect(rabbitUrl);
    
    connection.on('error', (err) => {
      console.error(`RabbitMQ connection error: ${err.message}`);
      reconnect();
    });

    connection.on('close', () => {
      console.warn('RabbitMQ connection closed. Attempting reconnect...');
      reconnect();
    });

    channel = await connection.createChannel();
    await channel.assertQueue(queueName, {
      durable: true,
      // Setup Dead Letter Exchange if needed, but simple durable queue is solid
    });

    console.log('RabbitMQ Connected and Channel created successfully');
    return true;
  } catch (error) {
    console.error(`Failed to connect to RabbitMQ: ${error.message}`);
    reconnect();
    return false;
  }
};

const reconnect = () => {
  connection = null;
  channel = null;
  setTimeout(connectQueue, 5000);
};

const publishEvent = async (eventData) => {
  if (!channel) {
    console.warn('RabbitMQ channel not ready. Event could not be published to queue.');
    // In a production app, we would write to a fallback database/local cache here.
    // For this service, we will throw an error to let the request handler know.
    throw new Error('Message broker queue is temporarily unavailable');
  }

  try {
    const messageBuffer = Buffer.from(JSON.stringify(eventData));
    channel.sendToQueue(queueName, messageBuffer, {
      persistent: true, // message is persisted to disk on RabbitMQ
    });
    return true;
  } catch (error) {
    console.error(`Error publishing event to RabbitMQ: ${error.message}`);
    throw error;
  }
};

module.exports = {
  connectQueue,
  publishEvent,
  getChannel: () => channel,
};
