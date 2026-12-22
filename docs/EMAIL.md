# Email

BookOrbit sends mail (password resets, Send-to-Kindle, book request notifications) through a provider you configure under **Settings → Email**. A provider is either a plain SMTP server or one of the mail services with a native API adapter.

## How sending works

1. The resolver picks the provider for the send: the one requested by the caller, else the user's default, else a shared or system provider.
2. The stored secret (SMTP password or API key) is decrypted with `EmailEncryptionService`.
3. The transport factory builds a `MailTransport`: the SMTP wrapper (nodemailer) for `smtp` and SMTP-only service kinds, a native adapter for API kinds.
4. The orchestrator sends the message, records the dispatch phase, retries what is safe to retry, and writes the send log.

Retries follow the outcome:

- Transient failures (connection errors, 429, 5xx) are retried.
- Final failures (bad credentials, rejected sender, unsupported format) are not.
- An indeterminate result (the request was sent but no answer arrived) is never retried, because a retry could deliver the mail twice.

## SMTP vs API

- **SMTP** works with any mail server, including the SMTP endpoints of services without a native adapter (SendPulse, Elastic Email, SparkPost, Azure Communication Services, Scaleway TEM).
- **API** providers use their HTTP API with an API key. There are no SMTP credentials to manage, and provider errors come back as structured status codes.

Both go through the same transport interface, so retry, logging and the Jobs area behave the same.

## Providers

Free tier figures are snapshots checked in December 2026. Always confirm on the provider's pricing page.

| Service                      | Sending     | Free tier                                      | Sign up                                                           | Help                                                     | Pricing                                                                  |
| ---------------------------- | ----------- | ---------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| SMTP                         | SMTP        | Your own mail server                           |                                                                   |                                                          |                                                                          |
| SendGrid                     | SMTP or API | 60-day trial, 100/day (no permanent free plan) | https://signup.sendgrid.com                                       | https://docs.sendgrid.com                                | https://sendgrid.com/pricing                                             |
| SMTP2GO                      | SMTP or API | 1,000 emails/month, permanent                  | https://www.smtp2go.com                                           | https://support.smtp2go.com                              | https://www.smtp2go.com/pricing                                          |
| Resend                       | SMTP or API | 3,000 emails/month (100/day)                   | https://resend.com/signup                                         | https://resend.com/docs                                  | https://resend.com/pricing                                               |
| Brevo                        | SMTP or API | 300/day after approval                         | https://app.brevo.com/account/register                            | https://help.brevo.com                                   | https://www.brevo.com/pricing                                            |
| Mailgun                      | SMTP or API | 100/day, 1 domain                              | https://signup.mailgun.com                                        | https://documentation.mailgun.com                        | https://www.mailgun.com/pricing                                          |
| Postmark                     | SMTP or API | 100/month, non-expiring                        | https://account.postmarkapp.com/sign_up                           | https://postmarkapp.com/developer                        | https://postmarkapp.com/pricing                                          |
| MailerSend                   | SMTP or API | 500/month                                      | https://www.mailersend.com/signup                                 | https://developers.mailersend.com                        | https://www.mailersend.com/pricing                                       |
| Mailjet                      | SMTP or API | 6,000/month (200/day)                          | https://app.mailjet.com/signup                                    | https://dev.mailjet.com                                  | https://www.mailjet.com/pricing                                          |
| Amazon SES                   | SMTP or API | No free tier for new accounts since July 2026  | https://aws.amazon.com/ses                                        | https://docs.aws.amazon.com/ses                          | https://aws.amazon.com/ses/pricing                                       |
| SendPulse                    | SMTP        | 12,000/month                                   | https://sendpulse.com                                             | https://sendpulse.com/support                            | https://sendpulse.com/pricing                                            |
| Elastic Email                | SMTP        | 100/day                                        | https://elasticemail.com                                          | https://support.elasticemail.com                         | https://elasticemail.com/pricing                                         |
| SparkPost                    | SMTP        | 500/month                                      | https://www.sparkpost.com                                         | https://developers.sparkpost.com                         | https://www.sparkpost.com/pricing                                        |
| Azure Communication Services | SMTP        | 100 emails/month via Azure free grant          | https://azure.microsoft.com/en-us/products/communication-services | https://learn.microsoft.com/azure/communication-services | https://azure.microsoft.com/en-us/pricing/details/communication-services |
| Scaleway TEM                 | SMTP        | 300 emails/month                               | https://www.scaleway.com/en/product/transactional-email           | https://developers.scaleway.com                          | https://www.scaleway.com/en/pricing/transactional-email                  |

## Setting up a provider

Open **Settings → Email**, add a server and pick the service. The editor shows the free tier, the links above, and only the fields the service needs.

### Any API provider

1. Create an account from the sign up link.
2. Verify your sending address or domain in the provider dashboard. Most providers reject unverified senders.
3. Generate an API key and paste it into the API key field.
4. Set the sender address and save.
5. Press **Test** to verify the credentials.

For SES and Mailjet, the second half of the credential goes in the Username field: the SES access key id, or the Mailjet API key id. The secret goes in the API key field.

### Mailgun

Mailgun sends per domain. Add and verify your domain in Mailgun, then enter it in the Domain field. For the EU region set Region to `eu` (it uses `api.eu.mailgun.net`).

### Amazon SES

1. Verify the sender identity (email or domain) in the SES console for your region.
2. Create an IAM user with permission to send (`ses:SendEmail`).
3. Enter the region (for example `eu-west-1`), the access key id in Username and the secret access key in the API key field.
4. New SES accounts start in the sandbox: request production access before sending to arbitrary recipients.

### SMTP-only services

Pick the service to prefill its SMTP host and port, then paste the SMTP credentials from the provider dashboard. The security mode (STARTTLS or SSL) and the port come from the preset and can be adjusted.

### Custom SMTP

Choose **SMTP** and enter host, port, security mode and credentials yourself. Leave the username empty for servers without authentication.

## The encryption key

Provider secrets are encrypted at rest with `EMAIL_ENCRYPTION_KEY`. Keep it stable and share the same value across instances: if it changes or is lost, every stored credential must be entered again. It is never returned by the API and never logged.

## Troubleshooting

Use the **Test** button first, then check the send log and the server logs (`[email.send]` entries).

| Symptom                                | Likely cause                                                       | Fix                                                                           |
| -------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| 401 or 403 from an API provider        | Wrong or revoked API key                                           | Generate a new key and paste it again                                         |
| 400 or 422 with a provider message     | Rejected sender, invalid recipient, malformed domain               | Verify the sender or domain at the provider, check the address                |
| 404 or "domain not found" (Mailgun)    | Missing or unverified sending domain                               | Add the domain in Mailgun and fill the Domain field                           |
| "Sender not verified" with SMTP2GO     | Provider refused the sender                                        | Verify the sender in SMTP2GO                                                  |
| 413 or "Attachment is larger than ..." | Attachment over the transport cap (25 MB per attachment)           | Use a smaller file or a download link                                         |
| 429                                    | Rate limit or trial quota exhausted                                | Wait, or upgrade the provider plan                                            |
| 5xx                                    | Provider outage                                                    | Retried automatically, check the provider status page                         |
| Timeout after sending                  | Indeterminate outcome                                              | Not retried on purpose (avoids duplicates); check the provider's activity log |
| SES AccessDenied or MessageRejected    | Missing IAM permission, unverified identity or sandbox restriction | Grant `ses:SendEmail`, verify the identity, request production access         |
| Connection refused or timeout on SMTP  | Wrong host, port or firewall                                       | Check the preset, the port and the security mode                              |
