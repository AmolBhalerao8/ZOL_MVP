"""
ZOL Email Agent - Simple Version (SMTP)
Uses SMTP instead of Gmail API for easier setup.
Connects to Neon PostgreSQL to find leads with no_answer state and sends emails.

Setup:
1. Set DATABASE_URL environment variable
2. Set EMAIL_ADDRESS and EMAIL_PASSWORD (use Gmail App Password)
3. Run: python email_agent_simple.py
"""

import os
import smtplib
import time
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from datetime import datetime, timedelta, timezone

import psycopg2
from psycopg2.extras import RealDictCursor

# =====================
# CONFIG
# =====================
DATABASE_URL = os.getenv("DATABASE_URL")
EMAIL_ADDRESS = os.getenv("EMAIL_ADDRESS")  # Your Gmail address
EMAIL_PASSWORD = os.getenv("EMAIL_PASSWORD")  # Gmail App Password (not regular password)
SMTP_SERVER = "smtp.gmail.com"
SMTP_PORT = 587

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


def get_leads_waiting_for_followup():
    """Find leads waiting for follow-up"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT id, name, email, preferred_car,
                       email_sent_at, email_followups, email_state
                FROM leads
                WHERE email_state = 'waiting'
                  AND email IS NOT NULL
            """)
            return cur.fetchall()
    finally:
        conn.close()


def update_lead_email_sent(lead_id):
    """Mark lead as email sent"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                UPDATE leads
                SET email_sent = true,
                    email_sent_at = %s,
                    email_state = 'waiting',
                    updated_at = NOW()
                WHERE id = %s
            """, (datetime.now(timezone.utc), lead_id))
        conn.commit()
    finally:
        conn.close()


def update_lead_followup(lead_id, followup_count):
    """Update lead after sending a follow-up"""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                UPDATE leads
                SET email_followups = %s,
                    updated_at = NOW()
                WHERE id = %s
            """, (followup_count, lead_id))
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
# EMAIL (SMTP)
# =====================
def send_email_smtp(to_email, subject, body):
    """Send email via SMTP (Gmail)"""
    msg = MIMEMultipart()
    msg['From'] = EMAIL_ADDRESS
    msg['To'] = to_email
    msg['Subject'] = subject
    msg.attach(MIMEText(body, 'plain'))

    with smtplib.SMTP(SMTP_SERVER, SMTP_PORT) as server:
        server.starttls()
        server.login(EMAIL_ADDRESS, EMAIL_PASSWORD)
        server.send_message(msg)
    
    return True


# =====================
# CORE LOGIC
# =====================
def send_initial_email(lead):
    """Send initial outreach email to a lead"""
    name = lead['name']
    email = lead['email']
    preferred_car = lead.get('preferred_car') or 'vehicle'
    
    subject = f"Following up on your {preferred_car} inquiry"
    body = f"""Hi {name},

I tried calling you earlier about the {preferred_car} you were interested in, but wasn't able to reach you.

I'd love to help you find the perfect vehicle. Would you be open to a quick chat? I can answer any questions you have about pricing, availability, or scheduling a test drive.

Just reply to this email or let me know a good time to call.

Best,
ZOL Motors Team
"""
    
    try:
        send_email_smtp(email, subject, body)
        update_lead_email_sent(lead['id'])
        print(f"✅ Initial email sent to {name} ({email})")
        return True
    except Exception as e:
        print(f"❌ Failed to send email to {name}: {e}")
        return False


def send_followup_email(lead, followup_num):
    """Send follow-up email"""
    name = lead['name']
    email = lead['email']
    preferred_car = lead.get('preferred_car') or 'vehicle'
    
    subject = f"Re: Following up on your {preferred_car} inquiry"
    body = f"""Hi {name},

Just following up on my previous email about the {preferred_car} you were interested in.

I'm happy to answer any questions or help schedule a test drive at your convenience.

Let me know if you'd like to chat!

Best,
ZOL Motors Team
"""
    
    try:
        send_email_smtp(email, subject, body)
        update_lead_followup(lead['id'], followup_num)
        print(f"📤 Follow-up #{followup_num} sent to {name} ({email})")
        return True
    except Exception as e:
        print(f"❌ Failed to send follow-up to {name}: {e}")
        return False


def process_followups():
    """Send follow-up emails to leads who haven't replied"""
    leads = get_leads_waiting_for_followup()
    now = datetime.now(timezone.utc)
    
    for lead in leads:
        try:
            sent_at = lead.get('email_sent_at')
            if not sent_at:
                continue
                
            # Make sure sent_at is timezone-aware
            if sent_at.tzinfo is None:
                sent_at = sent_at.replace(tzinfo=timezone.utc)
                
            followups_sent = lead.get('email_followups') or 0
            
            # Check if we've sent all follow-ups
            if followups_sent >= len(FOLLOW_UP_HOURS):
                mark_lead_email_done(lead['id'])
                print(f"📭 Max follow-ups reached for {lead['name']}, marking done")
                continue
            
            # Check if it's time for next follow-up
            hours_since_sent = (now - sent_at).total_seconds() / 3600
            
            if hours_since_sent >= FOLLOW_UP_HOURS[followups_sent]:
                send_followup_email(lead, followups_sent + 1)
                
        except Exception as e:
            print(f"⚠️ Error processing follow-up for {lead['name']}: {e}")


# =====================
# MAIN LOOP
# =====================
def main():
    """Main agent loop"""
    if not DATABASE_URL:
        print("❌ DATABASE_URL environment variable not set!")
        return
        
    if not EMAIL_ADDRESS or not EMAIL_PASSWORD:
        print("❌ EMAIL_ADDRESS and EMAIL_PASSWORD environment variables not set!")
        print("   For Gmail, use an App Password: https://myaccount.google.com/apppasswords")
        return
    
    print("🔌 Connecting to database...")
    try:
        conn = get_db_connection()
        conn.close()
        print("✅ Database connected")
    except Exception as e:
        print(f"❌ Database connection failed: {e}")
        return
    
    print(f"📧 Email configured: {EMAIL_ADDRESS}")
    print(f"\n📡 Email agent running... (polling every {POLL_INTERVAL_SECONDS}s)")
    print("   Press Ctrl+C to stop\n")

    while True:
        try:
            # 1. Find leads that need initial email
            leads_to_email = get_leads_needing_email()
            
            if leads_to_email:
                print(f"\n📋 Found {len(leads_to_email)} leads needing email...")
                for lead in leads_to_email:
                    send_initial_email(lead)

            # 2. Send follow-ups
            process_followups()

            time.sleep(POLL_INTERVAL_SECONDS)

        except KeyboardInterrupt:
            print("\n🛑 Agent stopped.")
            break

        except Exception as e:
            print(f"⚠️ Error: {e}")
            time.sleep(5)


if __name__ == "__main__":
    main()
