#!/bin/bash
# ZOL Vapi Outbound MVP - cURL Examples
# Replace localhost:3000 with your actual server URL
# Replace YOUR_API_KEY with your actual API key

BASE_URL="http://localhost:3000"
API_KEY="YOUR_API_KEY"

echo "=== Health Check ==="
curl -s "$BASE_URL/api/health" | jq

echo -e "\n=== Get Metrics ==="
curl -s "$BASE_URL/api/metrics" | jq

echo -e "\n=== Upload CSV ==="
curl -X POST "$BASE_URL/api/upload-csv" \
  -F "file=@sample-leads.csv" | jq

echo -e "\n=== Get All Leads ==="
curl -s "$BASE_URL/api/leads?page=1&limit=10" | jq

echo -e "\n=== Get Leads by State (new) ==="
curl -s "$BASE_URL/api/leads?state=new&page=1&limit=10" | jq

echo -e "\n=== Get Single Lead (replace LEAD_ID) ==="
# curl -s "$BASE_URL/api/leads/LEAD_ID" | jq

echo -e "\n=== Update Lead State (replace LEAD_ID) ==="
# curl -X PATCH "$BASE_URL/api/leads/LEAD_ID" \
#   -H "Content-Type: application/json" \
#   -d '{"state": "booked", "appointmentNotes": "Monday 10am"}' | jq

echo -e "\n=== Get Upload Batches ==="
curl -s "$BASE_URL/api/batches" | jq

echo -e "\n=== Unsubscribe ==="
curl -X POST "$BASE_URL/api/unsubscribe" \
  -H "Content-Type: application/json" \
  -d '{"phone": "+15551234567"}' | jq

echo -e "\n=== Webhook: No Answer ==="
curl -X POST "$BASE_URL/webhooks/vapi" \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: $API_KEY" \
  -d '{
    "type": "no_answer",
    "call_id": "call_test123",
    "timestamp": "2024-01-01T12:00:00Z"
  }' | jq

echo -e "\n=== Webhook: Call Completed ==="
curl -X POST "$BASE_URL/webhooks/vapi" \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: $API_KEY" \
  -d '{
    "type": "call.completed",
    "call_id": "call_test123",
    "recording_url": "https://storage.vapi.ai/recordings/test.mp3",
    "timestamp": "2024-01-01T12:05:00Z"
  }' | jq

echo -e "\n=== Webhook: Transcript Ready ==="
curl -X POST "$BASE_URL/webhooks/vapi" \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: $API_KEY" \
  -d '{
    "type": "transcript.ready",
    "call_id": "call_test123",
    "transcript": "Agent: Hi, calling about the Toyota Camry. Customer: Yes, I would like to book an appointment for tomorrow.",
    "timestamp": "2024-01-01T12:06:00Z"
  }' | jq

echo -e "\n=== Webhook: SMS Reply ==="
curl -X POST "$BASE_URL/webhooks/vapi" \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: $API_KEY" \
  -d '{
    "type": "sms.reply",
    "from": "+15551234567",
    "message": "Yes, I am interested!",
    "timestamp": "2024-01-01T14:00:00Z"
  }' | jq

echo -e "\n=== Webhook: SMS STOP (Unsubscribe) ==="
curl -X POST "$BASE_URL/webhooks/vapi" \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: $API_KEY" \
  -d '{
    "type": "sms.reply",
    "from": "+15551234567",
    "message": "STOP",
    "timestamp": "2024-01-01T14:00:00Z"
  }' | jq

echo -e "\n=== Done ==="
