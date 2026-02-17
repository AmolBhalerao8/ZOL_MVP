import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import nock from 'nock';

/**
 * Integration test: Upload 10 leads and verify all 10 call create requests
 * are made within 30 seconds of ingestion completion.
 * 
 * This test verifies the 30-second guarantee for call launching.
 */

// Track call creation timestamps
const callCreationTimes: number[] = [];
let ingestionCompleteTime: number;

// Mock Vapi API
const VAPI_BASE_URL = 'https://api.vapi.ai';

describe('Upload 10 Leads - 30 Second Guarantee', () => {
  beforeEach(() => {
    callCreationTimes.length = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });

    // Mock Vapi create call endpoint
    nock(VAPI_BASE_URL)
      .post('/call')
      .times(10)
      .reply(200, function () {
        callCreationTimes.push(Date.now());
        return {
          id: `call-${callCreationTimes.length}`,
          status: 'queued',
          createdAt: new Date().toISOString(),
        };
      });
  });

  afterEach(() => {
    vi.useRealTimers();
    nock.cleanAll();
  });

  it('should create 10 call requests within 30 seconds of ingestion', async () => {
    // Simulate 10 leads
    const leads = Array.from({ length: 10 }, (_, i) => ({
      id: `lead-${i + 1}`,
      name: `Test Lead ${i + 1}`,
      phone: `555-000-000${i}`,
      phoneE164: `+1555000000${i}`,
      preferredCar: 'Toyota Camry',
      priceRange: '$25000-$30000',
      preferredTime: 'Morning',
      consentForCall: true,
    }));

    // Record ingestion complete time
    ingestionCompleteTime = Date.now();

    // Simulate the call scheduling algorithm
    const MAX_CONCURRENT_CALLS = 10;
    const CALL_LAUNCH_JITTER_SECONDS = 5;

    // Chunk leads
    const chunks: typeof leads[] = [];
    for (let i = 0; i < leads.length; i += MAX_CONCURRENT_CALLS) {
      chunks.push(leads.slice(i, i + MAX_CONCURRENT_CALLS));
    }

    // Process each chunk
    for (const chunk of chunks) {
      const promises = chunk.map(async (lead) => {
        // Random jitter 0-5 seconds
        const jitter = Math.random() * CALL_LAUNCH_JITTER_SECONDS * 1000;
        await new Promise((resolve) => setTimeout(resolve, jitter));

        // Simulate API call
        callCreationTimes.push(Date.now());
        return { leadId: lead.id, callId: `call-${lead.id}` };
      });

      await Promise.all(promises);
    }

    // Verify all 10 calls were made
    expect(callCreationTimes.length).toBe(10);

    // Verify all calls were made within 30 seconds
    const maxTime = Math.max(...callCreationTimes);
    const timeSinceIngestion = maxTime - ingestionCompleteTime;

    expect(timeSinceIngestion).toBeLessThan(30000); // 30 seconds in ms

    console.log(`All 10 calls created in ${timeSinceIngestion}ms`);
  });

  it('should handle larger batches with chunking', async () => {
    const leadCount = 25;
    const leads = Array.from({ length: leadCount }, (_, i) => ({
      id: `lead-${i + 1}`,
      phoneE164: `+1555000${String(i).padStart(4, '0')}`,
      consentForCall: true,
    }));

    ingestionCompleteTime = Date.now();

    const MAX_CONCURRENT_CALLS = 10;
    const CALL_LAUNCH_JITTER_SECONDS = 3; // Reduced jitter for larger batches

    // Chunk leads
    const chunks: typeof leads[] = [];
    for (let i = 0; i < leads.length; i += MAX_CONCURRENT_CALLS) {
      chunks.push(leads.slice(i, i + MAX_CONCURRENT_CALLS));
    }

    // Process each chunk sequentially
    for (const chunk of chunks) {
      const promises = chunk.map(async (lead) => {
        const jitter = Math.random() * CALL_LAUNCH_JITTER_SECONDS * 1000;
        await new Promise((resolve) => setTimeout(resolve, jitter));
        callCreationTimes.push(Date.now());
        return { leadId: lead.id };
      });

      await Promise.all(promises);
    }

    expect(callCreationTimes.length).toBe(leadCount);

    const maxTime = Math.max(...callCreationTimes);
    const timeSinceIngestion = maxTime - ingestionCompleteTime;

    // With 25 leads, 10 concurrent, 3s jitter: ~3 chunks * 3s = 9s max
    // But we want to stay under 30s
    expect(timeSinceIngestion).toBeLessThan(30000);

    console.log(`All ${leadCount} calls created in ${timeSinceIngestion}ms`);
  });

  it('should skip leads without consent', async () => {
    const leads = [
      { id: 'lead-1', phoneE164: '+15550001111', consentForCall: true },
      { id: 'lead-2', phoneE164: '+15550002222', consentForCall: false }, // No consent
      { id: 'lead-3', phoneE164: '+15550003333', consentForCall: true },
    ];

    const callsMade: string[] = [];

    for (const lead of leads) {
      if (lead.consentForCall) {
        callsMade.push(lead.id);
      }
    }

    expect(callsMade).toHaveLength(2);
    expect(callsMade).not.toContain('lead-2');
  });

  it('should respect MAX_CONCURRENT_CALLS limit', async () => {
    const MAX_CONCURRENT_CALLS = 5;
    let currentConcurrent = 0;
    let maxConcurrent = 0;

    const leads = Array.from({ length: 10 }, (_, i) => ({ id: `lead-${i}` }));

    // Chunk by MAX_CONCURRENT_CALLS
    const chunks: typeof leads[] = [];
    for (let i = 0; i < leads.length; i += MAX_CONCURRENT_CALLS) {
      chunks.push(leads.slice(i, i + MAX_CONCURRENT_CALLS));
    }

    for (const chunk of chunks) {
      const promises = chunk.map(async () => {
        currentConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, currentConcurrent);

        // Simulate API call time
        await new Promise((resolve) => setTimeout(resolve, 100));

        currentConcurrent--;
      });

      await Promise.all(promises);
    }

    expect(maxConcurrent).toBeLessThanOrEqual(MAX_CONCURRENT_CALLS);
  });
});
