#!/bin/bash
# ZOL MVP - GCP Cloud Run Deployment Script
# 
# Prerequisites:
# 1. Install Google Cloud SDK: https://cloud.google.com/sdk/docs/install
# 2. Authenticate: gcloud auth login
# 3. Set project: gcloud config set project YOUR_PROJECT_ID
# 4. Enable APIs: gcloud services enable run.googleapis.com containerregistry.googleapis.com

set -e

# Configuration - UPDATE THESE
PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project-id}"
REGION="${GCP_REGION:-us-central1}"

# Service names
SERVER_SERVICE="zol-server"
WORKER_SERVICE="zol-worker"
EMAIL_SERVICE="zol-email-agent"

# Image names
SERVER_IMAGE="gcr.io/${PROJECT_ID}/${SERVER_SERVICE}"
WORKER_IMAGE="gcr.io/${PROJECT_ID}/${WORKER_SERVICE}"
EMAIL_IMAGE="gcr.io/${PROJECT_ID}/${EMAIL_SERVICE}"

echo "=========================================="
echo "ZOL MVP - GCP Cloud Run Deployment"
echo "=========================================="
echo "Project: ${PROJECT_ID}"
echo "Region: ${REGION}"
echo ""

# Build and push Server image
echo "📦 Building Server image..."
cd zol-vapi-outbound-mvp
docker build -t ${SERVER_IMAGE}:latest -f Dockerfile .
docker push ${SERVER_IMAGE}:latest

# Build and push Worker image
echo "📦 Building Worker image..."
docker build -t ${WORKER_IMAGE}:latest -f Dockerfile.worker .
docker push ${WORKER_IMAGE}:latest
cd ..

# Build and push Email Agent image
echo "📦 Building Email Agent image..."
cd zol-email-feature/email-agent
docker build -t ${EMAIL_IMAGE}:latest -f Dockerfile .
docker push ${EMAIL_IMAGE}:latest
cd ../..

echo ""
echo "✅ All images built and pushed!"
echo ""

# Deploy Server to Cloud Run
echo "🚀 Deploying Server to Cloud Run..."
gcloud run deploy ${SERVER_SERVICE} \
  --image ${SERVER_IMAGE}:latest \
  --platform managed \
  --region ${REGION} \
  --allow-unauthenticated \
  --port 8080 \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 0 \
  --max-instances 10 \
  --set-env-vars "NODE_ENV=production"

# Get the server URL for webhooks
SERVER_URL=$(gcloud run services describe ${SERVER_SERVICE} --region ${REGION} --format 'value(status.url)')
echo "Server URL: ${SERVER_URL}"

# Deploy Worker to Cloud Run
echo "🚀 Deploying Worker to Cloud Run..."
gcloud run deploy ${WORKER_SERVICE} \
  --image ${WORKER_IMAGE}:latest \
  --platform managed \
  --region ${REGION} \
  --no-allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 1 \
  --max-instances 5 \
  --set-env-vars "NODE_ENV=production,BASE_URL=${SERVER_URL}"

# Deploy Email Agent to Cloud Run
echo "🚀 Deploying Email Agent to Cloud Run..."
gcloud run deploy ${EMAIL_SERVICE} \
  --image ${EMAIL_IMAGE}:latest \
  --platform managed \
  --region ${REGION} \
  --no-allow-unauthenticated \
  --memory 256Mi \
  --cpu 1 \
  --min-instances 1 \
  --max-instances 2

echo ""
echo "=========================================="
echo "✅ Deployment Complete!"
echo "=========================================="
echo ""
echo "Server URL: ${SERVER_URL}"
echo ""
echo "⚠️  IMPORTANT: Set environment variables in GCP Console:"
echo "   - DATABASE_URL"
echo "   - REDIS_URL"
echo "   - VAPI_API_KEY"
echo "   - VAPI_PHONE_NUMBER_ID"
echo "   - VAPI_ASSISTANT_ID"
echo "   - OPENAI_API_KEY (for email agent)"
echo ""
echo "📝 Update your Vapi webhook URL to: ${SERVER_URL}/webhooks/vapi"
