# Event-Driven Activity Service

A high-performance, containerized, event-driven Activity Service built with Node.js and MongoDB. It tracks, rate-limits, queues, and persists user activities asynchronously.

## Features & Architecture

The service adheres strictly to a decoupled event-driven pattern:
1. **API Ingestion Service (Producer):** 
   - Receives activities from clients.
   - Enforces an atomic sliding/fixed window rate-limit per user (or IP) using **MongoDB** to prevent database and service abuse.
   - Publishes valid activity events to a **RabbitMQ** queue and returns a fast `202 Accepted` status, decoupling client ingestion from backend database writes.
2. **Message Broker (Queue):**
   - **RabbitMQ** acts as the event queue buffer, leveling high spikes in traffic (load leveling) and providing reliable delivery guarantees.
3. **Worker Service (Consumer):**
   - A background processor that consumes events from RabbitMQ and persists them to **MongoDB** after performing validation.
   - Implements back-pressure controls (prefetch limits) and connection recovery.
4. **Data Persistence:**
   - **MongoDB** is used to store activities and rate limiter windows (with auto-expiring TTL indexes).

```
[Client] ──> (POST /api/activities) ──> [API Service]
                                             │ (Enforces rate-limits in MongoDB)
                                             ▼ (Publishes event)
                                        [RabbitMQ]
                                             │
                                             ▼ (Asynchronously consumes event)
                                        [Worker Service] ──> [MongoDB] (Persists Activity)
```

---

## Prerequisites

- [Node.js](https://nodejs.org/) (v18 or higher)
- [Docker](https://www.docker.com/) and [Docker Compose](https://docs.docker.com/compose/)

---

## Environment Configuration

The application is configured using environment variables. A template file `.env` is provided.

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PORT` | API Server listening port | `3001` |
| `MONGO_URI` | MongoDB Connection URI | `mongodb://localhost:27017/activitydb` |
| `RABBITMQ_URL` | RabbitMQ connection url | `amqp://localhost` |
| `RABBITMQ_QUEUE` | Queue name for events | `activity_queue` |
| `RATE_LIMIT_WINDOW_MS` | Time duration for rate limits in milliseconds | `60000` (1 minute) |
| `RATE_LIMIT_MAX_REQUESTS` | Allowed requests per user/IP within the window | `100` |

### Using Custom MongoDB Credentials
If you have a remote or credential-secured MongoDB instance (e.g. MongoDB Atlas), you can set your credentials directly in the `MONGO_URI` variable:
```env
MONGO_URI=mongodb://username:password@your-mongodb-host:port/database_name?authSource=admin
```

---

## Getting Started

### Run with Docker Compose (Recommended)

To run the entire stack (API, Worker, MongoDB, RabbitMQ) in containerized mode:

```bash
docker-compose up --build
```

- **API Service:** Available at `http://localhost:3000`
- **RabbitMQ Management Console:** Available at `http://localhost:15672` (Default credentials: `guest` / `guest`)
- **MongoDB Database:** Exposes port `27017` locally

### Run Locally (Development)

1. **Start dependencies** (MongoDB and RabbitMQ must be running on your machine).
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Start API Server:**
   ```bash
   npm start
   ```
4. **Start Background Worker:**
   ```bash
   npm run worker
   ```

---

## API Endpoints

### 1. Ingest Activity
- **URL:** `/api/activities` (or `/activities`)
- **Method:** `POST`
- **Headers:** 
  - `Content-Type: application/json`
  - `X-User-Id: <user-id>` (Optional, if not provided in the request body)
- **Body:**
  ```json
  {
    "userId": "user_123",
    "type": "click",
    "metadata": {
      "page": "dashboard",
      "button": "submit"
    }
  }
  ```
- **Responses:**
  - **`202 Accepted`:** Event has been validation-checked and added to the processing queue.
    ```json
    {
      "status": "accepted",
      "message": "Activity received and queued for processing",
      "correlationId": "1686036000000-abc123d"
    }
    ```
  - **`400 Bad Request`:** Missing required parameters (`userId` or `type`).
  - **`429 Too Many Requests`:** Rate limit exceeded.
    ```json
    {
      "error": "Too Many Requests",
      "message": "Rate limit exceeded. Limit is 100 requests per 60s.",
      "retryAfter": 45
    }
    ```

### 2. Retrieve Activities
- **URL:** `/api/activities` (or `/activities`)
- **Method:** `GET`
- **Query Parameters (Optional Filters):**
  - `userId`: Filter by specific user ID.
  - `type`: Filter by activity type.
  - `startDate`: ISO Date string (e.g. `2026-06-06T00:00:00Z`).
  - `endDate`: ISO Date string.
  - `page`: Page number (default: `1`).
  - `limit`: Limits per page (default: `10`, max: `100`).
- **Response `200 OK`:**
  ```json
  {
    "data": [
      {
        "_id": "647f3b89...",
        "userId": "user_123",
        "type": "click",
        "metadata": { "page": "dashboard" },
        "timestamp": "2026-06-06T10:00:00.000Z",
        "createdAt": "2026-06-06T10:00:01.000Z"
      }
    ],
    "pagination": {
      "total": 1,
      "page": 1,
      "limit": 10,
      "pages": 1
    }
  }
  ```

### 3. Aggregated Statistics
- **URL:** `/api/activities/stats` (or `/activities/stats`)
- **Method:** `GET`
- **Query Parameters (Optional):**
  - `userId`: Limit calculations to a single user.
- **Response `200 OK`:**
  ```json
  {
    "total": 5,
    "breakdown": [
      { "type": "click", "count": 3 },
      { "type": "login", "count": 1 },
      { "type": "purchase", "count": 1 }
    ]
  }
  ```

### 4. Health Check
- **URL:** `/health`
- **Method:** `GET`
- **Response `200 OK`:**
  ```json
  {
    "uptime": 124.5,
    "database": "connected",
    "timestamp": "2026-06-06T08:00:00.000Z"
  }
  ```

---

## Testing

Automated testing is implemented using **Jest** and **Supertest**. 
The tests run completely isolated utilizing an in-memory MongoDB server instance (`mongodb-memory-server`) and mocking RabbitMQ calls, meaning **no active databases or message brokers are required to run the tests**.

To execute the test suite:

```bash
npm test
```
