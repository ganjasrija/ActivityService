FROM node:18-alpine

# Set working directory
WORKDIR /usr/src/app

# Copy package descriptors
COPY package*.json ./

# Install production dependencies
RUN npm ci --only=production

# Copy source code
COPY src ./src

# Expose API port
EXPOSE 3000

# Default command is to run the API server
CMD ["node", "src/server.js"]
