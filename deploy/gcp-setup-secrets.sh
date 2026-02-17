#!/bin/bash
# ZOL MVP - GCP Secret Manager Setup
# Run this BEFORE deploying to set up secrets securely

set -e

PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project-id}"

echo "=========================================="
echo "ZOL MVP - Setting up GCP Secrets"
echo "=========================================="

# Enable Secret Manager API
gcloud services enable secretmanager.googleapis.com

# Create secrets (you'll be prompted to enter values)
echo "Creating DATABASE_URL secret..."
echo -n "Enter DATABASE_URL: "
read -s DATABASE_URL
echo "${DATABASE_URL}" | gcloud secrets create zol-database-url --data-file=-
echo " ✅"

echo "Creating REDIS_URL secret..."
echo -n "Enter REDIS_URL: "
read -s REDIS_URL
echo "${REDIS_URL}" | gcloud secrets create zol-redis-url --data-file=-
echo " ✅"

echo "Creating VAPI_API_KEY secret..."
echo -n "Enter VAPI_API_KEY: "
read -s VAPI_API_KEY
echo "${VAPI_API_KEY}" | gcloud secrets create zol-vapi-api-key --data-file=-
echo " ✅"

echo "Creating VAPI_PHONE_NUMBER_ID secret..."
echo -n "Enter VAPI_PHONE_NUMBER_ID: "
read -s VAPI_PHONE_NUMBER_ID
echo "${VAPI_PHONE_NUMBER_ID}" | gcloud secrets create zol-vapi-phone-id --data-file=-
echo " ✅"

echo "Creating VAPI_ASSISTANT_ID secret..."
echo -n "Enter VAPI_ASSISTANT_ID: "
read -s VAPI_ASSISTANT_ID
echo "${VAPI_ASSISTANT_ID}" | gcloud secrets create zol-vapi-assistant-id --data-file=-
echo " ✅"

echo "Creating OPENAI_API_KEY secret..."
echo -n "Enter OPENAI_API_KEY: "
read -s OPENAI_API_KEY
echo "${OPENAI_API_KEY}" | gcloud secrets create zol-openai-api-key --data-file=-
echo " ✅"

echo ""
echo "=========================================="
echo "✅ All secrets created!"
echo "=========================================="
echo ""
echo "Now run gcp-deploy.sh to deploy the services."
