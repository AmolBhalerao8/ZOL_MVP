import { parse } from 'csv-parse';
import { Readable } from 'stream';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { normalizePhone } from '../lib/phone.js';
import { callSchedulerQueue } from '../worker/queues.js';

const logger = createLogger('csv-upload');

/**
 * CSV Lead Ingestion Module
 * 
 * Handles:
 * 1. CSV parsing and validation
 * 2. Phone number normalization to E.164
 * 3. Lead creation in database
 * 4. Enqueueing leads for immediate call scheduling
 * 
 * The 30-second guarantee starts from when leads are enqueued.
 */

// Schema for validating CSV rows
const csvRowSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  email: z.string().email().optional().or(z.literal('')).transform((val) => val || null),
  phone: z.string().min(1, 'Phone is required'),
  preferred_car: z.string().optional().default(''),
  price_range: z.string().optional().default(''),
  preferred_time: z.string().optional().default(''),
  consent_for_call: z.string().optional().transform((val) => {
    if (!val) return true;
    return val.toLowerCase() === 'true' || val === '1' || val.toLowerCase() === 'yes';
  }),
});

export interface CsvRow {
  name: string;
  email?: string;
  phone: string;
  preferred_car?: string;
  price_range?: string;
  preferred_time?: string;
  consent_for_call?: string;
}

export interface IngestionResult {
  batchId: string;
  totalRows: number;
  validLeads: number;
  invalidRows: number;
  errors: Array<{ row: number; error: string }>;
  enqueuedAt: Date;
}

/**
 * Parse and ingest leads from CSV buffer
 * @param buffer - CSV file buffer
 * @param filename - Original filename for tracking
 * @returns Ingestion result with batch ID and statistics
 */
export async function ingestCsvLeads(
  buffer: Buffer,
  filename?: string
): Promise<IngestionResult> {
  const batchId = uuidv4();
  const startTime = Date.now();
  
  logger.info({ batchId, filename }, 'Starting CSV ingestion');

  // Parse CSV
  const rows = await parseCsv(buffer);
  
  logger.info({ batchId, rowCount: rows.length }, 'CSV parsed');

  // Create batch record
  await prisma.uploadBatch.create({
    data: {
      id: batchId,
      filename,
      totalLeads: rows.length,
      status: 'processing',
    },
  });

  const errors: Array<{ row: number; error: string }> = [];
  const validLeads: Array<{
    id: string;
    name: string;
    email: string | null;
    phone: string;
    phoneE164: string;
    preferredCar: string;
    priceRange: string;
    preferredTime: string;
    consentForCall: boolean;
    batchId: string;
  }> = [];

  // Validate and normalize each row
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 2; // Account for header row and 0-indexing

    try {
      // Validate row schema
      const validated = csvRowSchema.parse(row);

      // Normalize phone number
      const phoneResult = normalizePhone(validated.phone);
      
      if (!phoneResult.isValid || !phoneResult.e164) {
        errors.push({ row: rowNum, error: `Invalid phone: ${phoneResult.error}` });
        continue;
      }

      // Check for duplicate phone in this batch
      const isDuplicate = validLeads.some((l) => l.phoneE164 === phoneResult.e164);
      if (isDuplicate) {
        errors.push({ row: rowNum, error: 'Duplicate phone number in batch' });
        continue;
      }

      validLeads.push({
        id: uuidv4(),
        name: validated.name,
        email: validated.email as string | null,
        phone: validated.phone,
        phoneE164: phoneResult.e164,
        preferredCar: validated.preferred_car || '',
        priceRange: validated.price_range || '',
        preferredTime: validated.preferred_time || '',
        consentForCall: validated.consent_for_call as boolean,
        batchId,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const message = error.errors.map((e) => e.message).join(', ');
        errors.push({ row: rowNum, error: message });
      } else {
        errors.push({ row: rowNum, error: 'Unknown validation error' });
      }
    }
  }

  logger.info({
    batchId,
    validCount: validLeads.length,
    errorCount: errors.length,
  }, 'Validation complete');

  // Bulk insert valid leads
  if (validLeads.length > 0) {
    await prisma.lead.createMany({
      data: validLeads.map((lead) => ({
        id: lead.id,
        name: lead.name,
        email: lead.email,
        phone: lead.phone,
        phoneE164: lead.phoneE164,
        preferredCar: lead.preferredCar,
        priceRange: lead.priceRange,
        preferredTime: lead.preferredTime,
        consentForCall: lead.consentForCall,
        consentCapturedAt: lead.consentForCall ? new Date() : null,
        batchId: lead.batchId,
        state: 'new',
      })),
    });

    // Enqueue batch for call scheduling
    // This is where the 30-second guarantee clock starts
    const enqueuedAt = new Date();
    
    await callSchedulerQueue.add(
      'schedule-calls',
      {
        batchId,
        leadIds: validLeads.map((l) => l.id),
        enqueuedAt: enqueuedAt.toISOString(),
      },
      {
        priority: 1, // High priority
        removeOnComplete: 100,
        removeOnFail: 1000,
      }
    );

    logger.info({
      batchId,
      leadCount: validLeads.length,
      enqueuedAt: enqueuedAt.toISOString(),
    }, 'Leads enqueued for call scheduling - 30s guarantee starts now');
  }

  // Update batch status
  await prisma.uploadBatch.update({
    where: { id: batchId },
    data: {
      processedLeads: validLeads.length,
      failedLeads: errors.length,
      status: 'completed',
      completedAt: new Date(),
    },
  });

  const duration = Date.now() - startTime;
  logger.info({
    batchId,
    duration,
    validLeads: validLeads.length,
    invalidRows: errors.length,
  }, 'CSV ingestion complete');

  return {
    batchId,
    totalRows: rows.length,
    validLeads: validLeads.length,
    invalidRows: errors.length,
    errors,
    enqueuedAt: new Date(),
  };
}

/**
 * Parse CSV buffer into array of objects
 */
async function parseCsv(buffer: Buffer): Promise<CsvRow[]> {
  return new Promise((resolve, reject) => {
    const results: CsvRow[] = [];
    
    const parser = parse({
      columns: true, // Use first row as headers
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });

    parser.on('readable', () => {
      let record: CsvRow | null;
      while ((record = parser.read() as CsvRow | null) !== null) {
        results.push(record);
      }
    });

    parser.on('error', (err) => {
      logger.error({ error: err.message }, 'CSV parse error');
      reject(err);
    });

    parser.on('end', () => {
      resolve(results);
    });

    // Create readable stream from buffer and pipe to parser
    const stream = Readable.from(buffer);
    stream.pipe(parser);
  });
}
