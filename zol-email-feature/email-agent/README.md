# ZOL Email Agent

Automated email outreach agent that sends follow-up emails to leads who don't answer calls.

## How It Works

1. **Polls Neon PostgreSQL** every 30 seconds for leads where:
   - `state = 'no_answer'` (call wasn't answered)
   - `email IS NOT NULL` (lead has email address)
   - `email_sent = false` (haven't sent email yet)

2. **Sends initial email** via Gmail API with personalized message

3. **Monitors for replies** using Gmail thread tracking

4. **Classifies intent** using GPT-4o-mini:
   - Interested → Send helpful reply
   - Question → Answer the question
   - Objection → Address the concern
   - Not Interested → Mark as done

5. **Sends follow-ups** at 48h and 96h if no reply

## Setup

### 1. Install Dependencies

```bash
cd email-agent
pip install -r requirements.txt
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your credentials
```

Required:
- `DATABASE_URL` - Same Neon PostgreSQL URL as ZOL MVP
- `OPENAI_API_KEY` - For intent classification and reply generation

### 3. Setup Gmail OAuth

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select existing
3. Enable Gmail API
4. Create OAuth 2.0 credentials (Desktop app)
5. Download as `credentials.json` and place in this directory

### 4. Run the Agent

```bash
python email_agent_db.py
```

On first run, it will open a browser for Gmail authentication. After that, it runs automatically.

## Integration with ZOL MVP

The email agent shares the same database as ZOL MVP:

```
ZOL MVP (Node.js)                    Email Agent (Python)
      │                                      │
      │  1. CSV Upload with emails           │
      │  2. Call attempt                     │
      │  3. No answer → state='no_answer'    │
      │                                      │
      │                              4. Polls DB every 30s
      │                              5. Finds no_answer leads
      │                              6. Sends email
      │                              7. Updates email_sent=true
```

## Database Fields Used

| Field | Description |
|-------|-------------|
| `email` | Lead's email address |
| `email_sent` | Whether initial email was sent |
| `email_thread_id` | Gmail thread ID for tracking |
| `email_last_msg_id` | Last message ID in thread |
| `email_sent_at` | When initial email was sent |
| `email_followups` | Number of follow-ups sent |
| `email_state` | waiting, replied, done |

## Files

- `email_agent_db.py` - Main agent (uses PostgreSQL)
- `email_agent.py` - Original version (uses JSON file)
- `requirements.txt` - Python dependencies
- `.env.example` - Environment template
- `credentials.json` - Gmail OAuth credentials (you create this)
- `token.json` - Gmail auth token (auto-generated)
