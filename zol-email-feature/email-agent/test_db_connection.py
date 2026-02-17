"""
Quick test script to verify database connection and query for email agent.
Run: python test_db_connection.py
"""
import os
import psycopg2
from psycopg2.extras import RealDictCursor

# Load from environment or use default
DATABASE_URL = os.getenv("DATABASE_URL")

if not DATABASE_URL:
    print("❌ DATABASE_URL not set!")
    print("   Set it with: export DATABASE_URL='your_neon_connection_string'")
    exit(1)

print("🔌 Connecting to database...")
try:
    conn = psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)
    print("✅ Connected!")
    
    with conn.cursor() as cur:
        # Query for leads needing email
        cur.execute("""
            SELECT id, name, email, state, email_sent
            FROM leads
            WHERE state = 'no_answer'
              AND email IS NOT NULL
              AND email_sent = false
        """)
        leads = cur.fetchall()
        
        if leads:
            print(f"\n📋 Found {len(leads)} leads needing email:")
            for lead in leads:
                print(f"   - {lead['name']} ({lead['email']})")
        else:
            print("\n📭 No leads currently need email (state=no_answer, has email, not sent)")
            
        # Show all leads with email
        cur.execute("""
            SELECT name, email, state, email_sent
            FROM leads
            WHERE email IS NOT NULL
            LIMIT 10
        """)
        all_leads = cur.fetchall()
        
        if all_leads:
            print(f"\n📊 All leads with email (up to 10):")
            for lead in all_leads:
                print(f"   - {lead['name']}: {lead['email']} | state={lead['state']} | email_sent={lead['email_sent']}")
    
    conn.close()
    print("\n✅ Database test complete!")
    
except Exception as e:
    print(f"❌ Error: {e}")
