"""
ZOL Email Agent - Database Version
Connects to Neon PostgreSQL to find leads with no_answer state and sends emails.

Flow:
1. Query DB for leads where state='no_answer' AND email IS NOT NULL AND email_sent=false
2. Send initial email via Gmail API
3. Update lead with email tracking fields
4. Poll for replies and send follow-ups
"""

import base64
import os
import time
from datetime import datetime, timedelta, timezone

import psycopg2
from psycopg2.extras import RealDictCursor
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from google_auth_oauthlib.flow import InstalledAppFlow
from google.auth.transport.requests import Request

from openai import OpenAI

# =====================
# CONFIG
# =====================
SCOPES = ["https://www.googleapis.com/auth/gmail.modify"]
DATABASE_URL = os.getenv("DATABASE_URL")
client = OpenAI(api_key=os.getenv("OPENAI_API_KEY"))

FOLLOW_UP_HOURS = [48, 96]  # Send follow-ups at 48h and 96h
POLL_INTERVAL_SECONDS = 30  # Check for new no_answer leads every 30 seconds

# =====================
# DATABASE
# =====================
def get_db_connection():
    """Connect to Neon PostgreSQL"""
    return psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)


def get_leads_needing_email():
    """Find leads that need initial email (no_answer + has email + not sent yet)"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT id, name, email, preferred_car, price_range
                FROM leads
                WHERE state = 'no_answer'
                  AND email IS NOT NULL
                  AND email_sent = false
            """)
            return cur.fetchall()
    finally:
        conn.close()


def get_leads_waiting_for_reply():
    """Find leads waiting for email reply (for follow-up checks)"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT id, name, email, email_thread_id, email_last_msg_id, 
                       email_sent_at, email_followups, email_state
                FROM leads
                WHERE email_state = 'waiting'
                  AND email IS NOT NULL
            """)
            return cur.fetchall()
    finally:
        conn.close()


def update_lead_email_sent(lead_id, thread_id, message_id):
    """Mark lead as email sent with tracking info"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                UPDATE leads
                SET email_sent = true,
                    email_thread_id = %s,
                    email_last_msg_id = %s,
                    email_sent_at = %s,
                    email_state = 'waiting',
                    updated_at = NOW()
                WHERE id = %s
            """, (thread_id, message_id, datetime.now(timezone.utc), lead_id))
        conn.commit()
    finally:
        conn.close()


def update_lead_email_reply(lead_id, message_id, new_state='waiting'):
    """Update lead after sending a reply"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                UPDATE leads
                SET email_last_msg_id = %s,
                    email_state = %s,
                    updated_at = NOW()
                WHERE id = %s
            """, (message_id, new_state, lead_id))
        conn.commit()
    finally:
        conn.close()


def update_lead_followup(lead_id, message_id, followup_count):
    """Update lead after sending a follow-up"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                UPDATE leads
                SET email_last_msg_id = %s,
                    email_followups = %s,
                    updated_at = NOW()
                WHERE id = %s
            """, (message_id, followup_count, lead_id))
        conn.commit()
    finally:
        conn.close()


def mark_lead_email_done(lead_id):
    """Mark lead email outreach as done"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                UPDATE leads
                SET email_state = 'done',
                    updated_at = NOW()
                WHERE id = %s
            """, (lead_id,))
        conn.commit()
    finally:
        conn.close()


# =====================
# GMAIL AUTH
# =====================
def gmail_service():
    """Authenticate and return Gmail API service"""
    creds = None
    if os.path.exists("token.json"):
        creds = Credentials.from_authorized_user_file("token.json", SCOPES)
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            flow = InstalledAppFlow.from_client_secrets_file(
                "credentials.json", SCOPES
            )
            creds = flow.run_local_server(port=0)
        with open("token.json", "w") as token:
            token.write(creds.to_json())
    return build("gmail", "v1", credentials=creds)


# =====================
# EMAIL UTILS
# =====================
def create_message(to, subject, body, thread_id=None, message_id=None):
    """Create email message for Gmail API"""
    headers = ""
    if message_id:
        headers += f"In-Reply-To: {message_id}\nReferences: {message_id}\n"

    raw = f"To: {to}\nSubject: {subject}\n{headers}\n{body}"
    msg = {
        "raw": base64.urlsafe_b64encode(raw.encode()).decode(),
    }
    if thread_id:
        msg["threadId"] = thread_id
    return msg


def send_email(service, message):
    """Send email via Gmail API"""
    return service.users().messages().send(userId="me", body=message).execute()


# =====================
# LLM (OpenAI)
# =====================
def classify_intent(text):
    """Classify email reply intent using GPT"""
    prompt = f"""
Classify the email reply into ONE label:
Interested, Question, Objection, Not Interested

Reply text:
{text}

Return only the label.
"""
    resp = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": prompt}],
        temperature=0
    )
    return resp.choices[0].message.content.strip()


def generate_reply(intent, text, lead_name, preferred_car):
    """Generate personalized reply using GPT"""
    system = """You are a friendly, professional sales assistant for ZOL Motors. 
Keep replies short and helpful. Reference the customer's interest when relevant."""
    
    prompt = f"""
Customer name: {lead_name}
Vehicle interest: {preferred_car}
Customer intent: {intent}
Customer message: {text}

Write a helpful, personalized reply.
"""
    resp = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[
            {"role": "system", "content": system},
            {"role": "user", "content": prompt}
        ],
        temperature=0.4
    )
    return resp.choices[0].message.content


# =====================
# CORE LOGIC
# =====================
def send_initial_email(service, lead):
    """Send initial outreach email to a lead"""
    name = lead['name']
    email = lead['email']
    preferred_car = lead.get('preferred_car', 'vehicle')
    
    body = f"""Hi {name},

I tried calling you earlier about the {preferred_car} you were interested in, but wasn't able to reach you.

I'd love to help you find the perfect vehicle. Would you be open to a quick chat? I can answer any questions you have about pricing, availability, or scheduling a test drive.

Just reply to this email or let me know a good time to call.

Best,
ZOL Motors Team
"""
    msg = create_message(email, f"Following up on your {preferred_car} inquiry", body)
    sent = send_email(service, msg)
    
    # Update database
    update_lead_email_sent(lead['id'], sent["threadId"], sent["id"])
    
    print(f"✅ Initial email sent to {name} ({email})")
    return sent


def check_replies(service):
    """Check for replies from leads and respond"""
    leads = get_leads_waiting_for_reply()
    
    for lead in leads:
        try:
            thread_id = lead['email_thread_id']
            if not thread_id:
                continue
                
            # Get all messages in the thread
            thread = service.users().threads().get(
                userId="me",
                id=thread_id
            ).execute()
            
            messages = thread.get("messages", [])
            if len(messages) <= 1:
                continue

            # Get latest message
            msg_id = messages[-1]["id"]
            
            # Skip if we've already processed this message
            if msg_id == lead.get('email_last_msg_id'):
                continue
                
            msg = service.users().messages().get(
                userId="me", id=msg_id, format="full"
            ).execute()

            headers = msg["payload"]["headers"]
            from_header = next(
                (h["value"] for h in headers if h["name"] == "From"), ""
            )

            # Skip if this is our own message
            if "me" in from_header.lower():
                continue

            body = msg.get("snippet", "")
            intent = classify_intent(body)
            
            print(f"📧 Reply from {lead['name']}: {intent}")

            if intent == "Not Interested":
                mark_lead_email_done(lead['id'])
                print(f"  → Marked as done (not interested)")
                continue

            # Generate and send reply
            reply_text = generate_reply(
                intent, body, lead['name'], lead.get('preferred_car', 'vehicle')
            )
            
            reply_msg = create_message(
                lead["email"],
                f"Re: Following up on your inquiry",
                reply_text,
                thread_id,
                msg_id
            )
            sent = send_email(service, reply_msg)
            
            update_lead_email_reply(lead['id'], sent["id"], 'waiting')
            print(f"  → Sent reply to {lead['name']}")
            
        except Exception as e:
            print(f"⚠️ Error checking replies for {lead['name']}: {e}")


def send_followups(service):
    """Send follow-up emails to leads who haven't replied"""
    leads = get_leads_waiting_for_reply()
    now = datetime.now(timezone.utc)
    
    for lead in leads:
        try:
            sent_at = lead.get('email_sent_at')
            if not sent_at:
                continue
                
            # Make sure sent_at is timezone-aware
            if sent_at.tzinfo is None:
                sent_at = sent_at.replace(tzinfo=timezone.utc)
                
            followups_sent = lead.get('email_followups', 0)
            
            # Check if we've sent all follow-ups
            if followups_sent >= len(FOLLOW_UP_HOURS):
                mark_lead_email_done(lead['id'])
                print(f"📭 Max follow-ups reached for {lead['name']}, marking done")
                continue
            
            # Check if it's time for next follow-up
            hours_since_sent = (now - sent_at).total_seconds() / 3600
            
            if hours_since_sent >= FOLLOW_UP_HOURS[followups_sent]:
                body = f"""Hi {lead['name']},

Just following up on my previous email about the {lead.get('preferred_car', 'vehicle')} you were interested in.

I'm happy to answer any questions or help schedule a test drive at your convenience.

Let me know if you'd like to chat!

Best,
ZOL Motors Team
"""
                msg = create_message(
                    lead["email"],
                    f"Re: Following up on your inquiry",
                    body,
                    lead["email_thread_id"],
                    lead["email_last_msg_id"]
                )
                sent = send_email(service, msg)
                
                update_lead_followup(lead['id'], sent["id"], followups_sent + 1)
                print(f"📤 Follow-up #{followups_sent + 1} sent to {lead['name']}")
                
        except Exception as e:
            print(f"⚠️ Error sending follow-up to {lead['name']}: {e}")


# =====================
# MAIN LOOP
# =====================
def main():
    """Main agent loop"""
    if not DATABASE_URL:
        print("❌ DATABASE_URL environment variable not set!")
        print("   Set it to your Neon PostgreSQL connection string")
        return
        
    if not os.getenv("OPENAI_API_KEY"):
        print("❌ OPENAI_API_KEY environment variable not set!")
        return
    
    print("🔌 Connecting to database...")
    try:
        conn = get_db_connection()
        conn.close()
        print("✅ Database connected")
    except Exception as e:
        print(f"❌ Database connection failed: {e}")
        return
    
    print("📧 Authenticating with Gmail...")
    service = gmail_service()
    print("✅ Gmail authenticated")
    
    print(f"\n📡 Email agent running... (polling every {POLL_INTERVAL_SECONDS}s)")
    print("   Press Ctrl+C to stop\n")

    while True:
        try:
            # 1. Find leads that need initial email
            leads_to_email = get_leads_needing_email()
            
            if leads_to_email:
                print(f"\n📋 Found {len(leads_to_email)} leads needing email...")
                for lead in leads_to_email:
                    send_initial_email(service, lead)

            # 2. Check for replies
            check_replies(service)

            # 3. Send follow-ups
            send_followups(service)

            time.sleep(POLL_INTERVAL_SECONDS)

        except KeyboardInterrupt:
            print("\n🛑 Agent stopped.")
            break

        except Exception as e:
            print(f"⚠️ Error: {e}")
            time.sleep(5)


if __name__ == "__main__":
    main()
