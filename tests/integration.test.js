// Mock RabbitMQ publisher to run tests without needing a live message broker
jest.mock('../src/config/queue', () => ({
  connectQueue: jest.fn().mockResolvedValue(true),
  publishEvent: jest.fn().mockResolvedValue(true),
  getChannel: jest.fn().mockReturnValue({}),
}));

const request = require('supertest');
const app = require('../src/app');
const dbHandler = require('./setup');
const Activity = require('../src/models/Activity');
const RateLimit = require('../src/models/RateLimit');
const { publishEvent } = require('../src/config/queue');

beforeAll(async () => {
  // Set lower limits for testing rate limiter behavior
  process.env.RATE_LIMIT_MAX_REQUESTS = '3';
  process.env.RATE_LIMIT_WINDOW_MS = '2000'; // 2 seconds

  await dbHandler.connect();
});

afterEach(async () => {
  await dbHandler.clear();
  jest.clearAllMocks();
});

afterAll(async () => {
  await dbHandler.close();
});

describe('Activity Service API - Health Check', () => {
  it('should return 200 health check status when database is connected', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('uptime');
    expect(res.body.database).toBe('connected');
  });
});

describe('Activity Service API - Activity Ingestion', () => {
  it('should return 400 Bad Request if userId is missing', async () => {
    const res = await request(app)
      .post('/api/activities')
      .send({
        type: 'click',
        metadata: { button: 'test' }
      });
    
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Bad Request');
    expect(res.body.message).toContain('userId is required');
  });

  it('should return 400 Bad Request if type is missing', async () => {
    const res = await request(app)
      .post('/api/activities')
      .send({
        userId: 'user_abc'
      });
    
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Bad Request');
    expect(res.body.message).toContain('type');
  });

  it('should queue a valid activity and return 202 Accepted', async () => {
    const res = await request(app)
      .post('/api/activities')
      .send({
        userId: 'user_123',
        type: 'purchase',
        metadata: { itemId: 'item_789', price: 99.99 }
      });

    expect(res.status).toBe(202);
    expect(res.body.status).toBe('accepted');
    expect(res.body).toHaveProperty('correlationId');
    
    // Verify event was sent to RabbitMQ publisher helper
    expect(publishEvent).toHaveBeenCalledTimes(1);
    const publishedPayload = publishEvent.mock.calls[0][0];
    expect(publishedPayload.userId).toBe('user_123');
    expect(publishedPayload.type).toBe('purchase');
    expect(publishedPayload.metadata.itemId).toBe('item_789');
  });
});

describe('Activity Service API - Rate Limiting', () => {
  it('should enforce rate limits and return 429 Too Many Requests', async () => {
    const userId = 'rate_limit_test_user';
    const payload = { userId, type: 'view_page' };

    // Request 1: Allowed (1/3)
    let res = await request(app).post('/api/activities').send(payload);
    expect(res.status).toBe(202);
    expect(res.headers['x-ratelimit-remaining']).toBe('2');

    // Request 2: Allowed (2/3)
    res = await request(app).post('/api/activities').send(payload);
    expect(res.status).toBe(202);
    expect(res.headers['x-ratelimit-remaining']).toBe('1');

    // Request 3: Allowed (3/3)
    res = await request(app).post('/api/activities').send(payload);
    expect(res.status).toBe(202);
    expect(res.headers['x-ratelimit-remaining']).toBe('0');

    // Request 4: Blocked (4/3) -> Rate Limit Exceeded
    res = await request(app).post('/api/activities').send(payload);
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('Too Many Requests');
    expect(res.body).toHaveProperty('retryAfter');
    expect(res.headers).toHaveProperty('retry-after');

    // Wait 2.1 seconds for rate limit window to reset
    await new Promise(resolve => setTimeout(resolve, 2100));

    // Request 5: Allowed again after reset
    res = await request(app).post('/api/activities').send(payload);
    expect(res.status).toBe(202);
    expect(res.headers['x-ratelimit-remaining']).toBe('2');
  });
});

describe('Activity Service API - Query and Retrieval', () => {
  beforeEach(async () => {
    // Populate the database directly to simulate worker persistence
    const activities = [
      { userId: 'user_A', type: 'login', timestamp: new Date('2026-06-06T10:00:00Z') },
      { userId: 'user_A', type: 'click', timestamp: new Date('2026-06-06T10:05:00Z'), metadata: { page: 'home' } },
      { userId: 'user_B', type: 'login', timestamp: new Date('2026-06-06T10:10:00Z') },
      { userId: 'user_A', type: 'purchase', timestamp: new Date('2026-06-06T10:15:00Z'), metadata: { total: 50 } },
    ];
    await Activity.insertMany(activities);
  });

  it('should fetch activities sorted by descending timestamp', async () => {
    const res = await request(app).get('/api/activities');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(4);
    expect(res.body.pagination.total).toBe(4);
    // Newest first
    expect(res.body.data[0].userId).toBe('user_A');
    expect(res.body.data[0].type).toBe('purchase');
  });

  it('should filter activities by userId', async () => {
    const res = await request(app).get('/api/activities?userId=user_B');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.data[0].userId).toBe('user_B');
  });

  it('should filter activities by type', async () => {
    const res = await request(app).get('/api/activities?type=login');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.data[0].type).toBe('login');
    expect(res.body.data[1].type).toBe('login');
  });

  it('should filter activities by date range', async () => {
    const res = await request(app)
      .get('/api/activities?startDate=2026-06-06T10:01:00Z&endDate=2026-06-06T10:11:00Z');
    
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2); // click (10:05) and login (10:10)
  });

  it('should support pagination limits and pages', async () => {
    const res = await request(app).get('/api/activities?page=2&limit=2');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(2);
    expect(res.body.pagination.page).toBe(2);
    expect(res.body.pagination.limit).toBe(2);
    expect(res.body.pagination.pages).toBe(2);
  });
});

describe('Activity Service API - Aggregated Statistics', () => {
  beforeEach(async () => {
    const activities = [
      { userId: 'user_X', type: 'click' },
      { userId: 'user_X', type: 'click' },
      { userId: 'user_Y', type: 'click' },
      { userId: 'user_X', type: 'login' },
      { userId: 'user_Y', type: 'purchase' },
    ];
    await Activity.insertMany(activities);
  });

  it('should return global aggregated statistics', async () => {
    const res = await request(app).get('/api/activities/stats');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(5);
    
    const breakdown = res.body.breakdown;
    expect(breakdown.length).toBe(3); // click, login, purchase
    
    const clickStat = breakdown.find(s => s.type === 'click');
    expect(clickStat.count).toBe(3);
    
    const purchaseStat = breakdown.find(s => s.type === 'purchase');
    expect(purchaseStat.count).toBe(1);
  });

  it('should return aggregated statistics filtered by user', async () => {
    const res = await request(app).get('/api/activities/stats?userId=user_X');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3); // user_X has 2 clicks, 1 login
    
    const breakdown = res.body.breakdown;
    const clickStat = breakdown.find(s => s.type === 'click');
    expect(clickStat.count).toBe(2);
    
    const loginStat = breakdown.find(s => s.type === 'login');
    expect(loginStat.count).toBe(1);
    
    const purchaseStat = breakdown.find(s => s.type === 'purchase');
    expect(purchaseStat).toBeUndefined(); // user_X did not purchase
  });
});
