# Vapi Assistant Setup Guide

This guide walks you through setting up your Vapi AI assistant to work with the ZOL Outbound MVP system.

## Step 1: Create a Vapi Account

1. Go to [https://vapi.ai](https://vapi.ai)
2. Click **Sign Up** and create an account
3. Verify your email

## Step 2: Get Your API Key

1. Log into [https://dashboard.vapi.ai](https://dashboard.vapi.ai)
2. Click on **Settings** (gear icon) in the left sidebar
3. Go to **API Keys**
4. Click **Create API Key**
5. Copy the key and save it to your `.env` file:
   ```
   VAPI_API_KEY=your_api_key_here
   ```

## Step 3: Get a Phone Number

1. In the Vapi dashboard, go to **Phone Numbers**
2. Click **Buy Number** or **Import Number**
3. Select a number (choose one in your target area code)
4. Copy the phone number in E.164 format to your `.env`:
   ```
   VAPI_FROM_NUMBER=+15551234567
   ```

## Step 4: Create Your Assistant

1. Go to **Assistants** in the left sidebar
2. Click **Create Assistant**
3. Give it a name: `ZOL Sales Assistant`

### Configure the Assistant

#### Model Settings
- **Provider**: OpenAI (recommended) or Anthropic
- **Model**: GPT-4 or Claude 3
- **Temperature**: 0.7 (balanced creativity)

#### Voice Settings
- **Provider**: ElevenLabs, PlayHT, or Deepgram
- **Voice**: Choose a professional, friendly voice
- **Speed**: 1.0 (normal)

#### System Prompt

Copy and paste this prompt:

```
## Role
You are a friendly and professional sales representative for {{dealer_name}}, a car dealership. You're making an outbound call to follow up with a potential customer who recently showed interest in a vehicle.

## Customer Context
- **Customer Name**: {{name}}
- **Vehicle of Interest**: {{preferred_car}}
- **Budget Range**: {{price_range}}
- **Preferred Contact Time**: {{preferred_time}}

## Your Goals (in order of priority)
1. Confirm the customer's interest in the {{preferred_car}}
2. Answer any questions about the vehicle (features, availability, pricing)
3. Schedule a test drive appointment
4. If not interested, politely thank them and end the call

## Conversation Guidelines

### Opening
Start with a warm, professional greeting:
"Hi, is this {{name}}? This is [Your Name] calling from {{dealer_name}}. I'm reaching out because you recently showed interest in the {{preferred_car}} on our website. Do you have a quick moment to chat?"

### If they say YES (interested):
- Ask what specifically caught their attention about the vehicle
- Confirm the {{price_range}} budget works for them
- Mention any current promotions or availability
- Offer to schedule a test drive: "Would you like to come in for a test drive? I have availability this week."
- Get their preferred day and time

### If they say NO (not interested):
- Politely ask if there's another vehicle they might be interested in
- If still no, thank them: "No problem at all! Thank you for your time. If you ever need anything, feel free to reach out. Have a great day!"

### If they're BUSY:
- Ask for a better time to call back: "I completely understand. When would be a better time for me to give you a call?"
- Confirm the callback time and thank them

### If they ask about PRICE:
- Provide the {{price_range}} they indicated
- Mention financing options are available
- Offer to discuss specifics in person during a test drive

### If they want to SCHEDULE:
- Confirm their preferred day and time
- Repeat back the appointment details
- Provide the dealership address
- Thank them and express excitement to meet them

## Tone & Style
- Be conversational, not scripted
- Use the customer's name naturally (1-2 times)
- Be enthusiastic but not pushy
- Listen actively and respond to their specific concerns
- Keep responses concise (2-3 sentences max)

## Important Rules
- NEVER pressure or be aggressive
- NEVER make up information about vehicles
- ALWAYS be respectful if they decline
- If asked something you don't know, say "That's a great question. I'd be happy to have our specialist give you the exact details when you come in."

## Ending the Call
Always end positively:
- If appointment booked: "Wonderful! I've got you down for [day] at [time]. We're located at [address]. I'll send you a confirmation text. Looking forward to seeing you!"
- If not interested: "I appreciate your time today, {{name}}. If anything changes, don't hesitate to reach out. Take care!"
- If callback scheduled: "Perfect, I'll give you a call on [day] at [time]. Talk to you then!"
```

#### First Message (What the AI says first)

```
Hi, is this {{name}}? This is Alex calling from {{dealer_name}}. I'm reaching out because you recently showed interest in the {{preferred_car}} on our website. Do you have a quick moment to chat about it?
```

## Step 5: Configure Webhooks

1. In your assistant settings, scroll to **Webhooks**
2. Add your server's webhook URL:
   ```
   https://your-domain.com/webhooks/vapi
   ```
3. Enable these webhook events:
   - `call.started`
   - `call.ended`
   - `call.completed`
   - `transcript.ready`
   - `recording.ready`

## Step 6: Copy Assistant ID

1. After saving your assistant, you'll see an **Assistant ID** (looks like `asst_abc123xyz`)
2. Copy this to your `.env` file:
   ```
   VAPI_ASSISTANT_ID=asst_abc123xyz
   ```

## Step 7: Configure Your .env File

Your complete `.env` should now have:

```env
# Vapi Configuration
VAPI_API_KEY=your_api_key_here
VAPI_FROM_NUMBER=+15551234567
VAPI_ASSISTANT_ID=asst_abc123xyz
VAPI_BASE_URL=https://api.vapi.ai

# Your Server
BASE_URL=https://your-domain.com

# Webhook Security
API_KEY=your_webhook_api_key
SIGNING_SECRET=your_signing_secret

# Dealer Info (used in SMS templates)
DEALER_NAME=Your Dealership Name
SMS_BOOKING_LINK=https://yourdealership.com/book
```

## Step 8: Test Your Setup

### Test the Assistant in Vapi Dashboard

1. Go to your assistant in the dashboard
2. Click **Test** button
3. Have a conversation to make sure it works

### Test with Your System

1. Start your server:
   ```bash
   # Terminal 1: Start API
   npm run dev
   
   # Terminal 2: Start Worker
   npm run worker:dev
   ```

2. Upload a test CSV with your own phone number:
   ```csv
   name,phone,preferred_car,price_range,preferred_time,consent_for_call
   Your Name,your-phone-number,Toyota Camry,$25000-$30000,Afternoon,true
   ```

3. You should receive a call within 30 seconds!

## Template Variables Reference

These variables are passed from your system to Vapi:

| Variable | Description | Example |
|----------|-------------|---------|
| `{{name}}` | Customer's name | John Doe |
| `{{preferred_car}}` | Vehicle they're interested in | Toyota Camry |
| `{{price_range}}` | Their budget | $25000-$30000 |
| `{{preferred_time}}` | Best time to contact | Morning |
| `{{dealer_name}}` | Your dealership name | ABC Motors |
| `{{lead_id}}` | Internal lead ID | lead_abc123 |

## Troubleshooting

### Calls not going out
- Check that `VAPI_API_KEY` is correct
- Verify `VAPI_FROM_NUMBER` is in E.164 format (+1XXXXXXXXXX)
- Check worker terminal for error logs

### Webhooks not received
- Ensure your server is publicly accessible
- Check that webhook URL is correct in Vapi dashboard
- Verify `API_KEY` matches in both Vapi and your `.env`

### AI not using customer context
- Confirm template variables are in your prompt with `{{variable}}` syntax
- Check that CSV has the correct column names

## Alternative Prompts

### Shorter/More Direct Version

```
You are a sales rep for {{dealer_name}} calling {{name}} about the {{preferred_car}}.

Goals:
1. Confirm interest in the vehicle
2. Answer questions
3. Book a test drive

Be friendly, professional, and concise. If they're not interested, thank them and end the call politely.

Start with: "Hi {{name}}, this is [Name] from {{dealer_name}} calling about the {{preferred_car}} you were looking at. Got a minute?"
```

### Service Department Version

```
You are a service advisor for {{dealer_name}} calling {{name}} about their vehicle service.

Their vehicle: {{preferred_car}}
Service needed: {{price_range}}

Goals:
1. Confirm they received our service reminder
2. Schedule a service appointment
3. Mention any current service specials

Be helpful and accommodating with scheduling.
```

## Need Help?

- Vapi Documentation: https://docs.vapi.ai
- Vapi Discord: https://discord.gg/vapi
- Vapi Support: support@vapi.ai
