import base64
import json
import os
import time
from datetime import datetime, timedelta, timezone

from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from google_auth_oauthlib.flow import InstalledAppFlow
from google.auth.transport.requests import Request

import openai

# =====================
# CONFIG
# =====================
SCOPES = ["https://www.googleapis.com/auth/gmail.modify"]
DB_FILE = "leads.json"

openai.api_key = os.getenv("OPENAI_API_KEY")

FOLLOW_UP_HOURS = [48, 96]
POLL_INTERVAL_SECONDS = 15

# =====================
# AUTH
# =====================
def gmail_service():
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
# DB
# =====================
def load_db():
    if not os.path.exists(DB_FILE):
        with open(DB_FILE, "w") as f:
            json.dump({"leads": []}, f, indent=2)
    with open(DB_FILE, "r") as f:
        return json.load(f)


def save_db(db):
    with open(DB_FILE, "w") as f:
        json.dump(db, f, indent=2)


# =====================
# EMAIL UTILS
# =====================
def create_message(to, subject, body, thread_id=None, message_id=None):
    headers = ""
    if message_id:
        headers += f"In-Reply-To: {message_id}\nReferences: {message_id}\n"

    raw = f"To: {to}\nSubject: {subject}\n{headers}\n{body}"
    return {
        "raw": base64.urlsafe_b64encode(raw.encode()).decode(),
        "threadId": thread_id,
    }

def send_email(service, message):
    return service.users().messages().send(userId="me", body=message).execute()

# =====================
# LLM
# =====================
def classify_intent(text):
    prompt = f"""
Classify the email reply into ONE label:
Interested, Question, Objection, Not Interested

Reply text:
{text}

Return only the label.
"""
    resp = openai.ChatCompletion.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": prompt}],
        temperature=0
    )
    return resp.choices[0].message.content.strip()

def generate_reply(intent, text):
    system = "You are a friendly, professional sales assistant. Keep replies short."
    prompt = f"""
Lead intent: {intent}
Lead message: {text}

Write the best possible reply.
"""
    resp = openai.ChatCompletion.create(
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
def send_initial_email(service, email, name):
    body = f"""Hi {name},

Just reaching out quickly — happy to share how we help teams respond to leads faster and book more appointments automatically.

Let me know if you're open to a quick chat.

Best,
ZOL
"""
    msg = create_message(email, "Quick intro", body)
    sent = send_email(service, msg)

    return {
        "email": email,
        "name": name,
        "thread_id": sent["threadId"],
        "last_message_id": sent["id"],
        "last_seen_message_id": None,
        "state": "waiting",
        "sent_at": datetime.now(timezone.utc).isoformat(),
        "followups_sent": 0
    }

def check_replies(service, db):
    for lead in db["leads"]:
        if lead["state"] != "waiting":
            continue

        results = service.users().messages().list(
            userId="me",
            q=f"threadId:{lead['thread_id']}"
        ).execute()

        messages = results.get("messages", [])
        if len(messages) <= 1:
            continue

        msg_id = messages[-1]["id"]
        # prevent double-processing the same incoming message
        if msg_id == lead.get("last_seen_message_id"):
            continue
        lead["last_seen_message_id"] = msg_id
        msg = service.users().messages().get(userId="me", id=msg_id, format="full").execute()

        headers = msg["payload"]["headers"]
        from_header = next(h["value"] for h in headers if h["name"] == "From")

        if "me" in from_header.lower():
            continue

        body = msg.get("snippet", "")
        intent = classify_intent(body)

        if intent == "Not Interested":
            lead["state"] = "done"
            continue

        reply = generate_reply(intent, body)
        reply_msg = create_message(
            lead["email"],
            "Re: Quick intro",
            reply,
            lead["thread_id"],
            msg["id"]
        )
        sent = send_email(service, reply_msg)

        lead["last_message_id"] = sent["id"]
        lead["state"] = "waiting"

def send_followups(service, db):
    now = datetime.now(timezone.utc)
    for lead in db["leads"]:
        if lead["state"] != "waiting":
            continue

        sent_time = datetime.fromisoformat(lead["sent_at"])
        idx = lead["followups_sent"]

        if idx >= len(FOLLOW_UP_HOURS):
            lead["state"] = "done"
            continue

        if now - sent_time > timedelta(hours=FOLLOW_UP_HOURS[idx]):
            body = "Just following up here — happy to share more if helpful."
            msg = create_message(
                lead["email"],
                "Re: Quick intro",
                body,
                lead["thread_id"],
                lead["last_message_id"]
            )
            sent = send_email(service, msg)
            lead["followups_sent"] += 1
            lead["last_message_id"] = sent["id"]

# =====================
# RUN LOOP
# =====================
def main():
    service = gmail_service()

    print("📡 Email agent running... (Ctrl+C to stop)")

    while True:
        try:
            db = load_db()

            # Send initial email if none exist
            if not db["leads"]:
                db["leads"].append(send_initial_email(
                    service,
                    "test@example.com",
                    "Test"
                ))
                save_db(db)
                print("✅ Initial email sent.")

            # Instant replies
            check_replies(service, db)

            # Follow-ups when time is reached
            send_followups(service, db)

            save_db(db)

            time.sleep(POLL_INTERVAL_SECONDS)

        except KeyboardInterrupt:
            print("\n🛑 Agent stopped.")
            break

        except Exception as e:
            print("⚠️ Error:", e)
            time.sleep(5)

if __name__ == "__main__":
    main()
