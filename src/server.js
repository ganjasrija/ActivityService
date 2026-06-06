require('dotenv').config();
const app = require('./app');
const connectDB = require('./config/db');
const { connectQueue } = require('./config/queue');

const PORT = process.env.PORT || 3000;

const startServer = async () => {
  // 1. Connect to Database
  await connectDB();

  // 2. Connect to Message Queue broker
  await connectQueue();

  // 3. Start Listening
  app.listen(PORT, () => {
    console.log(`Activity Service API running on port ${PORT}`);
  });
};

startServer();
