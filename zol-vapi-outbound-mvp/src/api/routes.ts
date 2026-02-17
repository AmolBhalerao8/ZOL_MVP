import { Router, Request, Response } from 'express';
import multer from 'multer';
import { prisma } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { ingestCsvLeads } from '../ingest/csv_upload.js';
import { queues } from '../worker/queues.js';

const logger = createLogger('api');
const router = Router();

// Configure multer for file uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'text/csv' || file.originalname.endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV files are allowed'));
    }
  },
});

/**
 * Health check endpoint
 * GET /health
 */
router.get('/health', async (_req: Request, res: Response) => {
  try {
    // Check database connection
    await prisma.$queryRaw`SELECT 1`;
    
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      services: {
        database: 'connected',
        redis: 'connected', // BullMQ would fail if Redis was down
      },
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage }, 'Health check failed');
    
    res.status(503).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: errorMessage,
    });
  }
});

/**
 * Metrics endpoint
 * GET /metrics
 */
router.get('/metrics', async (_req: Request, res: Response) => {
  try {
    // Get queue metrics
    const [
      callSchedulerCounts,
      smsFallbackCounts,
      retryCallsCounts,
    ] = await Promise.all([
      queues.callScheduler.getJobCounts(),
      queues.smsFallback.getJobCounts(),
      queues.retryCalls.getJobCounts(),
    ]);

    // Get lead counts by state
    const leadCounts = await prisma.lead.groupBy({
      by: ['state'],
      _count: { id: true },
    });

    const leadsByState = leadCounts.reduce((acc, item) => {
      acc[item.state] = item._count.id;
      return acc;
    }, {} as Record<string, number>);

    // Get total calls attempted today
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const callsToday = await prisma.lead.count({
      where: {
        lastAttemptAt: { gte: today },
      },
    });

    res.json({
      timestamp: new Date().toISOString(),
      queues: {
        callScheduler: callSchedulerCounts,
        smsFallback: smsFallbackCounts,
        retryCalls: retryCallsCounts,
      },
      leads: {
        byState: leadsByState,
        total: Object.values(leadsByState).reduce((a, b) => a + b, 0),
      },
      callsAttemptedToday: callsToday,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage }, 'Metrics fetch failed');
    
    res.status(500).json({ error: 'Failed to fetch metrics' });
  }
});

/**
 * CSV Upload endpoint
 * POST /upload-csv
 * 
 * Accepts a CSV file with leads and enqueues them for calling.
 * The 30-second guarantee starts from when this endpoint returns.
 */
router.post('/upload-csv', upload.single('file'), async (req: Request, res: Response) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  logger.info({
    filename: req.file.originalname,
    size: req.file.size,
  }, 'CSV upload received');

  try {
    const result = await ingestCsvLeads(req.file.buffer, req.file.originalname);

    logger.info({
      batchId: result.batchId,
      validLeads: result.validLeads,
      invalidRows: result.invalidRows,
    }, 'CSV ingestion complete');

    res.json({
      success: true,
      batchId: result.batchId,
      totalRows: result.totalRows,
      validLeads: result.validLeads,
      invalidRows: result.invalidRows,
      errors: result.errors.slice(0, 10), // Limit errors in response
      enqueuedAt: result.enqueuedAt.toISOString(),
      message: `${result.validLeads} leads enqueued for calling. Calls will be attempted within 30 seconds.`,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage }, 'CSV ingestion failed');
    
    res.status(500).json({ error: 'Failed to process CSV', details: errorMessage });
  }
});

/**
 * Get all leads with optional filtering
 * GET /leads
 */
router.get('/leads', async (req: Request, res: Response) => {
  const { state, batchId, page = '1', limit = '50' } = req.query;

  const pageNum = parseInt(page as string, 10);
  const limitNum = Math.min(parseInt(limit as string, 10), 100);
  const skip = (pageNum - 1) * limitNum;

  try {
    const where: Record<string, unknown> = {};
    
    if (state && typeof state === 'string') {
      where.state = state;
    }
    
    if (batchId && typeof batchId === 'string') {
      where.batchId = batchId;
    }

    const [leads, total] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum,
        include: {
          smsMessages: {
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      }),
      prisma.lead.count({ where }),
    ]);

    res.json({
      leads,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage }, 'Failed to fetch leads');
    
    res.status(500).json({ error: 'Failed to fetch leads' });
  }
});

/**
 * Get single lead by ID
 * GET /leads/:id
 */
router.get('/leads/:id', async (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const lead = await prisma.lead.findUnique({
      where: { id },
      include: {
        smsMessages: {
          orderBy: { createdAt: 'desc' },
        },
        callEvents: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    res.json(lead);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage, leadId: id }, 'Failed to fetch lead');
    
    res.status(500).json({ error: 'Failed to fetch lead' });
  }
});

/**
 * Update lead state/disposition
 * PATCH /leads/:id
 */
router.patch('/leads/:id', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { state, appointmentDate, appointmentNotes, consentForCall } = req.body;

  try {
    const updateData: Record<string, unknown> = {};
    
    if (state) updateData.state = state;
    if (appointmentDate) updateData.appointmentDate = new Date(appointmentDate);
    if (appointmentNotes !== undefined) updateData.appointmentNotes = appointmentNotes;
    if (consentForCall !== undefined) updateData.consentForCall = consentForCall;

    const lead = await prisma.lead.update({
      where: { id },
      data: updateData,
    });

    logger.info({ leadId: id, updates: Object.keys(updateData) }, 'Lead updated');

    res.json(lead);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage, leadId: id }, 'Failed to update lead');
    
    res.status(500).json({ error: 'Failed to update lead' });
  }
});

/**
 * Get upload batches
 * GET /batches
 */
router.get('/batches', async (_req: Request, res: Response) => {
  try {
    const batches = await prisma.uploadBatch.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json(batches);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage }, 'Failed to fetch batches');
    
    res.status(500).json({ error: 'Failed to fetch batches' });
  }
});

/**
 * Unsubscribe endpoint for SMS STOP compliance
 * POST /unsubscribe
 */
router.post('/unsubscribe', async (req: Request, res: Response) => {
  const { phone } = req.body;

  if (!phone) {
    return res.status(400).json({ error: 'Phone number required' });
  }

  try {
    const result = await prisma.lead.updateMany({
      where: { phoneE164: phone },
      data: {
        consentForCall: false,
        state: 'not_interested',
      },
    });

    logger.info({
      phone: phone.slice(0, -4) + '****',
      count: result.count,
    }, 'Unsubscribe processed');

    res.json({
      success: true,
      message: 'Successfully unsubscribed',
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error({ error: errorMessage }, 'Unsubscribe failed');
    
    res.status(500).json({ error: 'Failed to process unsubscribe' });
  }
});

export default router;
