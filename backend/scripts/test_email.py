import os
import smtplib
from email.message import EmailMessage

sender_email = os.environ.get("SMTP_USER", "").strip()
app_password = "".join(os.environ.get("SMTP_APP_PASSWORD", "").split())
recipients = [
    email.strip()
    for email in os.environ.get("ALERT_RECIPIENTS", "").split(",")
    if email.strip()
]

missing = [
    name
    for name, value in (
        ("SMTP_USER", sender_email),
        ("SMTP_APP_PASSWORD", app_password),
        ("ALERT_RECIPIENTS", recipients),
    )
    if not value
]
if missing:
    raise SystemExit(f"Set the following environment variables before sending: {', '.join(missing)}")

# Create email
msg = EmailMessage()
msg["Subject"] = "Important Notice"
msg["From"] = sender_email

# Put your own email in To
# Recipients won't see each other
msg["To"] = sender_email

msg.set_content("""
Hello Everyone,

This is a test message

Regards,
RRPS4E Innovation.
""")

# Send email
smtp_host = os.environ.get("SMTP_HOST", "smtp.gmail.com")
smtp_port = int(os.environ.get("SMTP_PORT", "465"))
with smtplib.SMTP_SSL(smtp_host, smtp_port) as server:
    server.login(sender_email, app_password)

    server.send_message(
        msg,
        from_addr=sender_email,
        to_addrs=recipients
    )

print("Email sent successfully!")
