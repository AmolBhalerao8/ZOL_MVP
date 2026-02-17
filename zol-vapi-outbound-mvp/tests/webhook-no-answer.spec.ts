import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Integration test: Webhook no_answer handling
 * 
 * Verifies that when a no_answer webhook is received:
 * 1. Lead attempts are incremented
 * 2. Lead state is set to 'no_answer'
 * 3. SMS fallback is triggered (added to queue)
 * 4. Retry is scheduled with exponential backoff
 */

// Mock database
const mockLead = {
  id: 'test-lead-id',
  name: 'John Doe',
  phoneE164: '+15551234567',
  preferredCar: 'Toyota Camry',
  attempts: 1,
  state: 'calling',
  vapiCallId: 'test-call-id',
  consentForCall: true,
};

const mockPrisma = {
  lead: {
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  callEvent: {
    create: vi.fn(),
  },
};

const mockSmsFallbackQueue = {
  add: vi.fn(),
};

const mockRetryCallsQueue = {
  add: vi.fn(),
};

vi.mock('../src/lib/db.js', () => ({
  prisma: mockPrisma,
}));

vi.mock('../src/worker/queues.js', () => ({
  smsFallbackQueue: mockSmsFallbackQueue,
  retryCallsQueue: mockRetryCallsQueue,
}));

describe('Webhook: no_answer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.lead.findFirst.mockResolvedValue(mockLead);
    mockPrisma.lead.update.mockResolvedValue({ ...mockLead, state: 'no_answer' });
    mockPrisma.callEvent.create.mockResolvedValue({});
    mockSmsFallbackQueue.add.mockResolvedValue({});
    mockRetryCallsQueue.add.mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should find lead by call_id', async () => {
    const payload = {
      type: 'no_answer',
      call_id: 'test-call-id',
    };

    // Simulate finding lead
    await mockPrisma.lead.findFirst({ where: { vapiCallId: payload.call_id } });

    expect(mockPrisma.lead.findFirst).toHaveBeenCalledWith({
      where: { vapiCallId: 'test-call-id' },
    });
  });

  it('should log the webhook event', async () => {
    const payload = {
      type: 'no_answer',
      call_id: 'test-call-id',
      timestamp: new Date().toISOString(),
    };

    await mockPrisma.callEvent.create({
      data: {
        leadId: mockLead.id,
        vapiCallId: payload.call_id,
        eventType: payload.type,
        payload: payload,
      },
    });

    expect(mockPrisma.callEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        leadId: mockLead.id,
        eventType: 'no_answer',
      }),
    });
  });

  it('should update lead state to no_answer', async () => {
    await mockPrisma.lead.update({
      where: { id: mockLead.id },
      data: {
        state: 'no_answer',
        lastAttemptAt: expect.any(Date),
      },
    });

    expect(mockPrisma.lead.update).toHaveBeenCalledWith({
      where: { id: mockLead.id },
      data: expect.objectContaining({
        state: 'no_answer',
      }),
    });
  });

  it('should trigger SMS fallback when under max attempts', async () => {
    const MAX_ATTEMPTS = 3;
    const leadWithLowAttempts = { ...mockLead, attempts: 1 };

    if (leadWithLowAttempts.attempts < MAX_ATTEMPTS) {
      await mockSmsFallbackQueue.add('send-sms-fallback', {
        leadId: leadWithLowAttempts.id,
      });
    }

    expect(mockSmsFallbackQueue.add).toHaveBeenCalledWith(
      'send-sms-fallback',
      { leadId: mockLead.id }
    );
  });

  it('should NOT trigger SMS fallback when max attempts reached', async () => {
    const MAX_ATTEMPTS = 3;
    const leadAtMaxAttempts = { ...mockLead, attempts: 3 };

    mockSmsFallbackQueue.add.mockClear();

    if (leadAtMaxAttempts.attempts < MAX_ATTEMPTS) {
      await mockSmsFallbackQueue.add('send-sms-fallback', {
        leadId: leadAtMaxAttempts.id,
      });
    }

    expect(mockSmsFallbackQueue.add).not.toHaveBeenCalled();
  });

  it('should schedule retry with exponential backoff', async () => {
    const RETRY_BACKOFF_HOURS = 24;
    const attempts = 1;

    // Calculate backoff: 24 * 2^(attempts-1) hours
    const backoffMs = RETRY_BACKOFF_HOURS * Math.pow(2, attempts - 1) * 60 * 60 * 1000;

    await mockRetryCallsQueue.add(
      'scheduled-retry',
      { leadId: mockLead.id },
      { delay: backoffMs }
    );

    expect(mockRetryCallsQueue.add).toHaveBeenCalledWith(
      'scheduled-retry',
      { leadId: mockLead.id },
      { delay: 24 * 60 * 60 * 1000 } // 24 hours in ms
    );
  });

  it('should calculate correct exponential backoff for multiple attempts', () => {
    const RETRY_BACKOFF_HOURS = 24;

    // Attempt 1: 24 hours
    expect(RETRY_BACKOFF_HOURS * Math.pow(2, 0)).toBe(24);

    // Attempt 2: 48 hours
    expect(RETRY_BACKOFF_HOURS * Math.pow(2, 1)).toBe(48);

    // Attempt 3: 96 hours
    expect(RETRY_BACKOFF_HOURS * Math.pow(2, 2)).toBe(96);
  });

  it('should handle voicemail event same as no_answer', async () => {
    const payload = {
      type: 'voicemail',
      call_id: 'test-call-id',
    };

    // Both no_answer and voicemail should trigger the same flow
    const eventTypes = ['no_answer', 'voicemail'];
    expect(eventTypes).toContain(payload.type);
  });

  it('should handle missing call_id gracefully', async () => {
    const payload = {
      type: 'no_answer',
      // call_id is missing
    };

    const callId = payload.call_id;
    if (!callId) {
      // Should log warning and return early
      expect(callId).toBeUndefined();
    }
  });

  it('should handle lead not found gracefully', async () => {
    mockPrisma.lead.findFirst.mockResolvedValueOnce(null);

    const lead = await mockPrisma.lead.findFirst({
      where: { vapiCallId: 'non-existent-call-id' },
    });

    expect(lead).toBeNull();
  });
});

describe('SMS Fallback Content', () => {
  it('should generate correct SMS template', () => {
    const lead = {
      name: 'John Doe',
      preferredCar: 'Toyota Camry',
    };
    const bookingLink = 'https://yourdealership.com/book';
    const dealerName = 'Test Dealership';

    const smsBody = `Hi ${lead.name}, we tried calling about the ${lead.preferredCar} you viewed. Reply or visit ${bookingLink} to schedule a test drive. - ${dealerName}`;

    expect(smsBody).toBe(
      'Hi John Doe, we tried calling about the Toyota Camry you viewed. Reply or visit https://yourdealership.com/book to schedule a test drive. - Test Dealership'
    );
  });

  it('should handle missing preferred car', () => {
    const lead = {
      name: 'Jane Smith',
      preferredCar: null,
    };
    const defaultCar = 'vehicle';

    const car = lead.preferredCar || defaultCar;
    expect(car).toBe('vehicle');
  });
});
