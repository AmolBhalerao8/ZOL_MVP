# ZOL MVP - GCP Cloud Run Deployment Guide

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                    Google Cloud Platform                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐          │
│  │  Cloud Run   │  │  Cloud Run   │  │  Cloud Run   │          │
│  │   SERVER     │  │   WORKER     │  │ EMAIL AGENT  │          │
│  │  (Node.js)   │  │  (Node.js)   │  │  (Python)    │          │
│  │              │  │              │  │              │          │
│  │ - API        │  │ - BullMQ     │  │ - Gmail API  │          │
│  │ - Webhooks   │  │ - Call jobs  │  │ - OpenAI     │          │
│  │ - CSV upload │  │ - Vapi calls │  │ - Replies    │          │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘          │
│         │                 │                 │                   │
│         └────────────┬────┴────────────────┘                   │
│                      │                                          │
│              ┌───────▼───────┐                                  │
│              │  Upstash Redis │ (External - already set up)    │
│              └───────────────┘                                  │
│                      │                                          │
│              ┌───────▼───────┐                                  │
│              │ Neon PostgreSQL│ (External - already set up)    │
│              └───────────────┘                                  │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

## Prerequisites

1. **Google Cloud Account** with billing enabled
2. **Google Cloud SDK** installed: https://cloud.google.com/sdk/docs/install
3. **Docker** installed locally
4. **GCP Project** created

## Step 1: Initial GCP Setup

```bash
# Login to GCP
gcloud auth login

# Set your project
gcloud config set project YOUR_PROJECT_ID

# Enable required APIs
gcloud services enable \
  run.googleapis.com \
  containerregistry.googleapis.com \
  secretmanager.googleapis.com
```

## Step 2: Configure Docker for GCP

```bash
# Configure Docker to use GCP Container Registry
gcloud auth configure-docker
```

## Step 3: Set Environment Variables

Create a `.env.gcp` file in the `deploy/` folder:

```bash
# GCP Configuration
GCP_PROJECT_ID=your-gcp-project-id
GCP_REGION=us-central1

# Database (Neon PostgreSQL - already have this)
DATABASE_URL=postgresql://neondb_owner:xxx@xxx.neon.tech/neondb?sslmode=require

# Redis (Upstash - already have this)
REDIS_URL=rediss://default:xxx@xxx.upstash.io:6379

# Vapi Configuration
VAPI_API_KEY=your-vapi-api-key
VAPI_PHONE_NUMBER_ID=your-phone-number-id
VAPI_ASSISTANT_ID=your-assistant-id

# OpenAI (for email agent)
OPENAI_API_KEY=your-openai-api-key

# Email
EMAIL_ADDRESS=dechico.official@gmail.com
```

## Step 4: Build and Push Docker Images

```bash
# From the ZOL MVP root directory
cd "ZOL MVP"

# Build Server image
cd zol-vapi-outbound-mvp
docker build -t gcr.io/YOUR_PROJECT_ID/zol-server:latest -f Dockerfile .
docker push gcr.io/YOUR_PROJECT_ID/zol-server:latest

# Build Worker image
docker build -t gcr.io/YOUR_PROJECT_ID/zol-worker:latest -f Dockerfile.worker .
docker push gcr.io/YOUR_PROJECT_ID/zol-worker:latest

# Build Email Agent image
cd ../zol-email-feature/email-agent
docker build -t gcr.io/YOUR_PROJECT_ID/zol-email-agent:latest -f Dockerfile .
docker push gcr.io/YOUR_PROJECT_ID/zol-email-agent:latest
```

## Step 5: Deploy to Cloud Run

### Deploy Server (Public - receives webhooks)

```bash
gcloud run deploy zol-server \
  --image gcr.io/YOUR_PROJECT_ID/zol-server:latest \
  --platform managed \
  --region us-central1 \
  --allow-unauthenticated \
  --port 8080 \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 0 \
  --max-instances 10 \
  --set-env-vars "NODE_ENV=production" \
  --set-env-vars "DATABASE_URL=YOUR_DATABASE_URL" \
  --set-env-vars "REDIS_URL=YOUR_REDIS_URL" \
  --set-env-vars "VAPI_API_KEY=YOUR_VAPI_KEY" \
  --set-env-vars "VAPI_PHONE_NUMBER_ID=YOUR_PHONE_ID" \
  --set-env-vars "VAPI_ASSISTANT_ID=YOUR_ASSISTANT_ID"
```

### Deploy Worker (Private - processes jobs)

```bash
# Get the server URL first
SERVER_URL=$(gcloud run services describe zol-server --region us-central1 --format 'value(status.url)')

gcloud run deploy zol-worker \
  --image gcr.io/YOUR_PROJECT_ID/zol-worker:latest \
  --platform managed \
  --region us-central1 \
  --no-allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 1 \
  --max-instances 5 \
  --set-env-vars "NODE_ENV=production" \
  --set-env-vars "DATABASE_URL=YOUR_DATABASE_URL" \
  --set-env-vars "REDIS_URL=YOUR_REDIS_URL" \
  --set-env-vars "VAPI_API_KEY=YOUR_VAPI_KEY" \
  --set-env-vars "VAPI_PHONE_NUMBER_ID=YOUR_PHONE_ID" \
  --set-env-vars "VAPI_ASSISTANT_ID=YOUR_ASSISTANT_ID" \
  --set-env-vars "BASE_URL=${SERVER_URL}"
```

### Deploy Email Agent (Private - polls for emails)

```bash
gcloud run deploy zol-email-agent \
  --image gcr.io/YOUR_PROJECT_ID/zol-email-agent:latest \
  --platform managed \
  --region us-central1 \
  --no-allow-unauthenticated \
  --memory 256Mi \
  --cpu 1 \
  --min-instances 1 \
  --max-instances 2 \
  --set-env-vars "DATABASE_URL=YOUR_DATABASE_URL" \
  --set-env-vars "OPENAI_API_KEY=YOUR_OPENAI_KEY" \
  --set-env-vars "EMAIL_ADDRESS=dechico.official@gmail.com"
```

## Step 6: Update Vapi Webhook URL

After deployment, update your Vapi assistant webhook URL:

1. Go to https://dashboard.vapi.ai
2. Select your assistant
3. Update webhook URL to: `https://zol-server-xxxxx-uc.a.run.app/webhooks/vapi`

## Step 7: Gmail OAuth for Email Agent

The email agent needs Gmail OAuth credentials. For Cloud Run:

1. Create a service account in GCP
2. Store `credentials.json` and `token.json` in Secret Manager
3. Mount them as volumes in Cloud Run

```bash
# Create secrets for Gmail credentials
gcloud secrets create gmail-credentials --data-file=credentials.json
gcloud secrets create gmail-token --data-file=token.json

# Update email agent deployment to use secrets
gcloud run deploy zol-email-agent \
  --image gcr.io/YOUR_PROJECT_ID/zol-email-agent:latest \
  --update-secrets=/app/credentials.json=gmail-credentials:latest \
  --update-secrets=/app/token.json=gmail-token:latest
```

## Monitoring & Logs

```bash
# View server logs
gcloud run services logs read zol-server --region us-central1

# View worker logs
gcloud run services logs read zol-worker --region us-central1

# View email agent logs
gcloud run services logs read zol-email-agent --region us-central1

# Stream logs in real-time
gcloud run services logs tail zol-server --region us-central1
```

## Estimated Costs

| Service | Configuration | Est. Monthly Cost |
|---------|--------------|-------------------|
| Server | 512Mi, 1 CPU, 0-10 instances | $5-15 |
| Worker | 512Mi, 1 CPU, 1-5 instances | $15-25 |
| Email Agent | 256Mi, 1 CPU, 1-2 instances | $5-10 |
| **Total** | | **$25-50/month** |

## Troubleshooting

### Worker not processing jobs
- Check Redis connection in logs
- Ensure `min-instances=1` so worker is always running

### Webhooks not received
- Verify server URL is correct in Vapi dashboard
- Check server logs for incoming requests
- Ensure `--allow-unauthenticated` is set for server

### Email agent not sending
- Check Gmail OAuth token is valid
- Verify `token.json` is mounted correctly
- Check OpenAI API key is set

## Local Testing with Docker Compose

Before deploying to GCP, test locally:

```bash
# From ZOL MVP root directory
docker-compose up --build
```

This will start all three services locally.
