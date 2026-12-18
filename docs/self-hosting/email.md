# Email

Email is optional. Slandr works without it, and Admins hand out one-time links when someone forgets their password. With it, **Forgot password?** emails a link, new accounts can be asked to confirm their address (Control panel → Access), changing the address you sign in with confirms the new one first, and the Creator is told about changes that matter, like an update or a backup turned off.

There's nothing to set up on the machine: Slandr sends through a mail provider of yours over SMTP, set up in **Control panel → Email**. [Email](../admins/email.md) says who may change it and why a new mail server waits for the Creator.

## Pick a provider

One that sends email for your domain. Transactional services suit this best: Postmark, Resend, Amazon SES, Brevo or Mailgun, most with a free tier far above what an instance sends. A personal Gmail or Fastmail account works too, for a small instance, with an app password.

## Fill in Control panel → Email

Pick your provider to fill in the server, port and encryption, then enter the username and password it gives you, and **Send as**: the name and address people see, like `Workshop <no-reply@chat.example.com>`. Saving checks the connection first and keeps nothing if it fails.

- **Use port 587 (STARTTLS) or 465 (TLS).** Many VPS providers block outgoing port 25, and a home connection often does too.
- **The password is usually not your account password:** an API key or SMTP key (Postmark, Resend, Brevo), SMTP credentials made in the console (Amazon SES), or an app password (Gmail, Fastmail).

The password is kept encrypted with `BETTER_AUTH_SECRET` from `deploy/.env`. If that secret is changed by hand, enter it again; `deploy/slandr rotate-secret` carries it over ([Changing BETTER_AUTH_SECRET](setup.md#changing-better_auth_secret)).

## Add the DNS records

Your provider asks for a few records on the domain of the Send as address. Without them, reset links land in spam or don't arrive at all:

| Record | What it says |
|---|---|
| **SPF**, a TXT record | which servers may send email for your domain |
| **DKIM**, a TXT or CNAME record | a signature proving the email really came from you |
| **DMARC**, a TXT record at `_dmarc` | what to do with email that fails the two above; `v=DMARC1; p=none` is a safe start |

Your provider's dashboard shows the exact values and checks them for you. A domain has only one SPF record: if you already have one, for your own mailbox say, add the provider to it rather than making a second.

## Send a test

From the same page, send a test email to yourself. If it doesn't arrive within a few minutes, look in spam, then at the provider's dashboard, which says what happened to it.
