# ZOL Vapi Outbound MVP

A production-ready backend + worker system for automated outbound calling using Vapi.ai.

## Features

- **CSV Lead Ingestion**: Upload leads via CSV with automatic phone normalization
- **30-Second Call Guarantee**: All leads are called within 30 seconds of ingestion
- **Concurrent Call Scheduling**: Configurable concurrent calls with jitter to avoid rate limits
- **Webhook Handling**: Process Vapi events (no_answer, call.completed, transcript.ready, sms.reply)
- **SMS Fallback**: Automatic SMS when calls go unanswered
- **NLU Intent Extraction**: Detect booking intent and appointments from transcripts
- **Lead Management UI**: React dashboard for viewing leads, recordings, and transcripts
- **TCPA Compliance**: Consent tracking and one-click unsubscribe

## Tech Stack

- **Backend**: Node.js (TypeScript) with Express
- **Queue**: BullMQ with Redis (Upstash)
- **Database**: PostgreSQL (Neon - Serverless)
- **Frontend**: React + Tailwind CSS

## Quick Start

### Prerequisites

- Node.js 18+
- Vapi.ai account and API key
- Neon database (free tier available at https://neon.tech)
- Upstash Redis (free tier available at https://upstash.com)
- ngrok account for local webhook testing (https://ngrok.com)

### 1. Clone and Install

```bash
git clone <repository-url>
cd zol-vapi-outbound-mvp
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your credentials
```

Required environment variables:
- `VAPI_API_KEY`: Your Vapi API key
- `VAPI_FROM_NUMBER`: Your Vapi phone number (E.164 format)
- `VAPI_ASSISTANT_ID`: Your Vapi assistant ID
- `DATABASE_URL`: Neon PostgreSQL connection string
- `REDIS_URL`: Upstash Redis connection string
- `BASE_URL`: Your ngrok URL (for webhooks)
- `API_KEY`: Webhook authentication key

### 3. Run Database Migrations

```bash
npx prisma generate
npx prisma db push
```

### 4. Start ngrok (for webhooks)

```bash
ngrok http 3000
```

Update `BASE_URL` in `.env` with your ngrok URL.

### 5. Start the Application

```bash
# Terminal 1: Start API server
npm run dev

# Terminal 2: Start worker
npm run worker:dev
```

### 6. Access the Dashboard

Open http://localhost:3000 in your browser.

### Run Tests

```bash
npm test
```

### Build for Production

```bash
npm run build
npm start
```

## API Endpoints

### Upload CSV
```bash
curl -X POST http://localhost:3000/api/upload-csv \
  -F "file=@leads.csv"
```

### Get Leads
```bash
curl http://localhost:3000/api/leads?state=new&page=1&limit=20
```

### Get Single Lead
```bash
curl http://localhost:3000/api/leads/{id}
```

### Update Lead
```bash
curl -X PATCH http://localhost:3000/api/leads/{id} \
  -H "Content-Type: application/json" \
  -d '{"state": "booked"}'
```

### Health Check
```bash
curl http://localhost:3000/api/health
```

### Metrics
```bash
curl http://localhost:3000/api/metrics
```

## Webhook Endpoints

### Vapi Webhook
```bash
curl -X POST http://localhost:3000/webhooks/vapi \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: your_api_key" \
  -d '{
    "type": "no_answer",
    "call_id": "call_123",
    "timestamp": "2024-01-01T00:00:00Z"
  }'
```

### Webhook Event Types

| Event | Description | Action |
|-------|-------------|--------|
| `no_answer` | Call not answered | Increment attempts, send SMS fallback |
| `voicemail` | Reached voicemail | Same as no_answer |
| `call.completed` | Call ended | Store recording URL, update state |
| `transcript.ready` | Transcript available | Extract intent, detect appointments |
| `recording.ready` | Recording available | Store recording URL |
| `sms.reply` | Inbound SMS received | Update state, check for STOP |

## CSV Format

```csv
name,email,phone,preferred_car,price_range,preferred_time,consent_for_call
John Doe,john@example.com,555-123-4567,Toyota Camry,$25000-$30000,Morning,true
Jane Smith,jane@example.com,(555) 987-6543,Honda Accord,$20000-$25000,Afternoon,yes
```

Required columns: `name`, `phone`
Optional columns: `email`, `preferred_car`, `price_range`, `preferred_time`, `consent_for_call`

**Note:** Include `email` to enable automatic email follow-ups when calls go unanswered.

## 30-Second Guarantee

The system guarantees all leads from a CSV upload will have call attempts initiated within 30 seconds.

### How it works:

1. CSV is parsed and validated
2. Leads are chunked into groups of `MAX_CONCURRENT_CALLS` (default: 10)
3. Each chunk is processed in parallel with random jitter (0-5 seconds)
4. Calls are created via Vapi API

### Tuning:

```bash
# Increase concurrent calls for larger batches
MAX_CONCURRENT_CALLS=20

# Reduce jitter for faster processing
CALL_LAUNCH_JITTER_SECONDS=2
```

With default settings (10 concurrent, 5s jitter):
- Each chunk takes max ~5 seconds
- Can process ~50 leads in 30 seconds

## Lead States

| State | Description |
|-------|-------------|
| `new` | Just ingested |
| `queued` | Waiting for call |
| `calling` | Call in progress |
| `contacted` | Call completed |
| `booked` | Appointment booked |
| `no_answer` | Call not answered |
| `sms_sent` | SMS fallback sent |
| `sms_replied` | Customer replied to SMS |
| `not_interested` | Customer declined |

## Email Fallback Integration

When a call goes unanswered, the system can automatically send follow-up emails using the **Email Agent** (separate Python service).

### How It Works

```
CSV Upload (with email) → Call → No Answer → Email Agent sends email
```

1. Include `email` column in your CSV
2. When call state becomes `no_answer`, Email Agent detects it
3. Sends personalized follow-up email via Gmail
4. Tracks replies and sends follow-ups at 48h and 96h

### Setup Email Agent

```bash
cd ../zol-email-feature/email-agent
pip install -r requirements.txt
cp .env.example .env
# Add DATABASE_URL (same as ZOL MVP) and OPENAI_API_KEY
python email_agent_db.py
```

See `zol-email-feature/email-agent/README.md` for full setup instructions.

## Compliance

- **Consent Tracking**: `consent_for_call` flag prevents calling leads without consent
- **TCPA Compliance**: Consent timestamp is recorded
- **Unsubscribe**: SMS replies with "STOP" automatically unsubscribe leads
- **Unsubscribe Endpoint**: `POST /api/unsubscribe` for manual unsubscribe

## Deployment

### Railway

1. Create a new project on Railway
2. Add PostgreSQL and Redis services
3. Deploy from GitHub
4. Set environment variables
5. Configure custom domain for webhooks

### Vercel (API only)

Note: Worker must be deployed separately (e.g., Railway, Render)

1. Connect GitHub repository
2. Set environment variables
3. Deploy

## Architecture

```
┌─────────────────┐     ┌─────────────────┐
│   CSV Upload    │────▶│   API Server    │
└─────────────────┘     └────────┬────────┘
                                 │
                                 ▼
┌─────────────────┐     ┌─────────────────┐
│    Postgres     │◀────│     Redis       │
│   (Lead Data)   │     │   (BullMQ)      │
└─────────────────┘     └────────┬────────┘
                                 │
                                 ▼
┌─────────────────┐     ┌─────────────────┐
│     Worker      │────▶│    Vapi API     │
│ (Call Scheduler)│     │  (Calls/SMS)    │
└─────────────────┘     └────────┬────────┘
                                 │
                                 ▼
                        ┌─────────────────┐
                        │    Webhooks     │
                        │ (Event Handler) │
                        └─────────────────┘
```

## License

MIT
