# Email Provider Integrations Design

## Intent

BookOrbit can only send mail through generic SMTP today. Users who want a hosted email
service (SendGrid, SMTP2GO, Resend, Brevo, ...) must dig through that provider's docs to
find the SMTP host, port, security mode and username convention, and nothing in the app
tells them what the service offers or where to sign up.

This design widens the mailer to API-based providers, keeps SMTP as the universal
fallback, and gives every supported service a catalog entry with its free tier, an
account-creation link and a help link. The goal is that a user can open the email
server editor, pick a service, read what it costs, click through to create an account,
paste one API key (or the SMTP credentials) and send.

## Goals

- A shared provider catalog consumed by both server and client: kind, mode (SMTP or
  API), SMTP defaults where applicable, free-tier summary, signup URL, help URL,
  pricing URL.
- Native HTTP API transports for the nine providers in scope, behind one
  transport interface that the existing send orchestrator can use.
- Keep all existing SMTP behaviour and stored providers working unchanged.
- Per-provider info visible in the UI and in a new `docs/EMAIL.md`.
- API keys stored with the same AES-256-GCM encryption as SMTP passwords, never
  returned by the API, never logged.

## Non-Goals

- Receiving mail, webhooks, bounce processing or unsubscribe management.
- OAuth flows for providers (API key / SMTP credentials only).
- Per-provider template rendering; BookOrbit renders its own templates.
- A generic "bring your own API" adapter. Custom services stay on SMTP.

## Anti-Goals

- A provider dropdown that silently changes what fields mean without telling the user.
- One adapter per provider copy-pasted into the orchestrator. The orchestrator must
  not know provider names.
- Shipping the catalog with stale "free tier" claims presented as facts. The text is a
  snapshot with a date and a pricing link.

## Current State

- `email_providers` (server/src/db/schema/email-providers.ts) stores SMTP fields only:
  host, port, username, password_enc, auth, ssl, start_tls, tls_reject_unauthorized,
  from name/address, sharing/default/system flags, last test result.
- `EmailProviderResolver` turns a provider row into `SmtpConfig`;
  `EmailTransportService` builds a nodemailer SMTP transporter and verifies it;
  `EmailSendOrchestratorService` sends, classifies SMTP errors and records dispatch
  phases; `SystemMailService` sends system mail the same way.
- `EmailServerEditor.vue` offers four SMTP presets (Gmail, Outlook, iCloud, Fastmail).
- Secrets are encrypted by `EmailEncryptionService` with `EMAIL_ENCRYPTION_KEY`
  (falls back to plaintext when unset, existing behaviour).

## Market Research (December 2026 snapshots, from vendor pricing pages)

| Service                                  | Modes      | Free tier                                      | First paid step   | Signup                                                            | Help / docs                                              |
| ---------------------------------------- | ---------- | ---------------------------------------------- | ----------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| SMTP (custom)                            | SMTP       | n/a                                            | n/a               | n/a                                                               | n/a                                                      |
| SendGrid                                 | API + SMTP | 60-day trial, 100/day (no permanent free plan) | $19.95/mo         | https://signup.sendgrid.com                                       | https://docs.sendgrid.com                                |
| SMTP2GO                                  | API + SMTP | 1,000/mo, permanent                            | $10/mo for 10,000 | https://www.smtp2go.com                                           | https://support.smtp2go.com                              |
| Resend                                   | API + SMTP | 3,000/mo (100/day)                             | $20/mo for 50,000 | https://resend.com/signup                                         | https://resend.com/docs                                  |
| Brevo                                    | API + SMTP | 300/day after approval                         | $9/mo for 5,000   | https://app.brevo.com/account/register                            | https://help.brevo.com                                   |
| Mailgun                                  | API + SMTP | 100/day, 1 domain                              | $15/mo for 10,000 | https://signup.mailgun.com                                        | https://documentation.mailgun.com                        |
| Postmark                                 | API + SMTP | 100/mo, non-expiring                           | $15/mo for 10,000 | https://account.postmarkapp.com/sign_up                           | https://postmarkapp.com/developer                        |
| MailerSend                               | API + SMTP | 500/mo                                         | $7/mo for 5,000   | https://www.mailersend.com/signup                                 | https://developers.mailersend.com                        |
| Mailjet                                  | API + SMTP | 6,000/mo, 200/day                              | $15/mo            | https://app.mailjet.com/signup                                    | https://dev.mailjet.com                                  |
| Amazon SES                               | API + SMTP | none for new accounts since July 2026          | ~$0.10/1,000      | https://aws.amazon.com/ses                                        | https://docs.aws.amazon.com/ses                          |
| SendPulse (SMTP only)                    | SMTP       | 12,000/mo                                      | varies            | https://sendpulse.com                                             | https://sendpulse.com/support                            |
| Elastic Email (SMTP only)                | SMTP       | 100/day                                        | varies            | https://elasticemail.com                                          | https://support.elasticemail.com                         |
| SparkPost (SMTP only)                    | SMTP       | 500/mo                                         | varies            | https://www.sparkpost.com                                         | https://developers.sparkpost.com                         |
| Azure Communication Services (SMTP only) | SMTP       | 100 emails/mo via Azure free grant             | pay as you go     | https://azure.microsoft.com/en-us/products/communication-services | https://learn.microsoft.com/azure/communication-services |
| Scaleway TEM (SMTP only)                 | SMTP       | 300 emails/mo                                  | pay as you go     | https://www.scaleway.com/en/product/transactional-email           | https://developers.scaleway.com                          |

Free tiers change often. The catalog stores a short snapshot string plus a pricing URL
so the UI can always link to the current numbers.

## Approaches Considered

**A. Catalog only (SMTP presets for every service).** No transport work: every service
above offers SMTP, so prefilling host/port/security plus links delivers most of the
value immediately. It trades off API keys (some providers restrict SMTP, and API
responses give structured errors and message ids) and leaves the user setting up an
SMTP username convention that differs per provider.

**B. Catalog plus native API adapters (chosen).** A adds real HTTP transports for the
nine in-scope providers, a shared transport interface, and per-adapter error
classification. Each adapter is a small pure function (endpoint, auth header, payload
mapping) with its own tests, so the cost is bounded and the orchestrator stays
provider-agnostic. This is what the user picked.

**C. "All" providers.** B plus every other service with a public API. Unbounded, and
several have awkward auth (SigV4 variants, OAuth, regional endpoints) or no usable
public API. Rejected: the catalog already gives those services a home via SMTP.

## Design

### 1. Shared catalog (`packages/types/src/email-providers.ts`)

```ts
export const EMAIL_PROVIDER_KINDS = [
  "smtp",
  "sendgrid",
  "smtp2go",
  "resend",
  "brevo",
  "mailgun",
  "postmark",
  "mailersend",
  "mailjet",
  "ses",
  "sendpulse",
  "elasticemail",
  "sparkpost",
  "azure-acs",
  "scaleway-tem",
] as const;
export type EmailProviderKind = (typeof EMAIL_PROVIDER_KINDS)[number];

export interface EmailProviderCatalogEntry {
  kind: EmailProviderKind;
  label: string; // "SendGrid"
  mode: "smtp" | "api" | "both"; // API adapters exist for 'api' and 'both'
  smtp?: { host: string; port: number; security: "starttls" | "ssl" | "none" };
  freeTier: string; // snapshot, e.g. "3,000 emails/month (100/day)"
  signupUrl: string;
  helpUrl: string;
  pricingUrl: string;
  /** Fields the API adapter needs besides the key. */
  apiFields?: Array<"domain" | "region">;
}

export const EMAIL_PROVIDER_CATALOG: EmailProviderCatalogEntry[];
export function catalogEntry(
  kind: EmailProviderKind,
): EmailProviderCatalogEntry;
export function isApiProviderKind(kind: EmailProviderKind): boolean;
```

`isApiProviderKind` is true for kinds with a native adapter (`both` and `api` modes,
excluding pure SMTP entries). SES is `both`; SendGrid, SMTP2GO, Resend, Brevo, Mailgun,
Postmark, MailerSend and Mailjet are `both`; the five SMTP-only services are `smtp`.
`ses` uses `mode: 'api'` in the sense that the adapter is native, but its SMTP preset is
still offered: represent it as `mode: 'both'` with `apiFields: ['region']`.

SMTP presets (to be confirmed against each provider's docs during implementation):

```text
sendgrid     smtp.sendgrid.net:587        starttls  (username "apikey")
smtp2go      mail.smtp2go.com:587         starttls
resend       smtp.resend.com:465         ssl
brevo        smtp-relay.brevo.com:587    starttls
mailgun      smtp.mailgun.org:587        starttls
postmark     smtp.postmarkapp.com:587    starttls
mailersend   smtp.mailersend.com:587     starttls
mailjet      in-v3.mailjet.com:587       starttls
ses          email-smtp.<region>.amazonaws.com:587  starttls
```

### 2. Database

One generated Drizzle migration adding to `email_providers`:

- `provider_type varchar(32) not null default 'smtp'`
- `api_domain varchar(255)` - Mailgun sending domain
- `api_region varchar(64)` - SES region

The secret (SMTP password or API key) is stored in the existing `password_enc` column.
One secret column keeps the encryption, masking (`hasPassword`) and update semantics
("empty password removes it") identical for both modes. `username` carries the second
half of a two-part credential where a provider needs one (SES access key id, Mailjet
API key id) and is otherwise unused for API providers.

For API rows `host` may be the empty string (the column stays NOT NULL; only the
service's SMTP validation requires a real host) and `port` defaults to 587. The SES
catalog SMTP preset uses a `{region}` placeholder resolved when a user selects it.
No other schema change to existing columns.

### 3. API and DTOs

`EmailProvider` (shared type) gains `providerType: EmailProviderKind`, `apiDomain:
string | null`, `apiRegion: string | null`. `EmailProviderCreateRequest` gains
`providerType?: EmailProviderKind` (default `smtp`), `apiDomain?`, `apiRegion?`.
`host`/`port` become optional in the create DTO and are filled from the catalog when
omitted for a known kind; for `smtp` they stay required (service-level validation,
`BadRequestException` otherwise).

Service-level validation by kind:

- `smtp`: host and port required; secret and username optional.
- API kinds: a secret is required on create (or already stored on update) in
  `password`; `fromAddress` is required; `mailgun` requires `apiDomain`;
  `ses` requires `apiRegion`, with the access key id in `username` and the secret
  access key in `password`; `mailjet` uses `username` for the API key id and
  `password` for the secret.
- `providerType` is mutable, but changing it clears `password_enc`, `username`,
  `apiDomain` and `apiRegion` (an old secret cannot be reused), with a confirmation in
  the UI.
- `auth`, `ssl`, `startTls` and `tlsRejectUnauthorized` become optional in the create
  DTO; server defaults are true / false / true / true, and they are ignored for API
  kinds.
- `@IsIn(EMAIL_PROVIDER_KINDS)` on the DTO field; cross-field rules live in
  `EmailProviderService`.

Response mapping keeps `hasPassword` (true for a stored API key too) and adds the new
fields. The raw key is never returned.

### 4. Transport abstraction (`server/src/modules/email/transports/`)

```ts
export interface OutboundMailMessage {
  from: { name?: string | null; address: string };
  to: string;
  subject: string;
  text: string;
  /** Kept because system mail (password reset) sends styled HTML today. */
  html?: string;
  attachments?: Array<{
    filename: string;
    contentType?: string;
    open(): Promise<Readable>;
  }>;
}

export interface MailSendResult {
  messageId: string | null;
  /** Human-readable provider summary for the send log. */
  providerResponse: string | null;
}

export interface MailTransport {
  readonly kind: EmailProviderKind;
  send(message: OutboundMailMessage): Promise<MailSendResult>;
  verify(): Promise<void>;
}
```

`MailTransportError extends Error` carries `retryable: boolean` and
`indeterminate: boolean`; the SMTP wrapper keeps the nodemailer error's `command`
and response code on the wrapped error so the orchestrator's classification stays
exactly as today (checked against the code): pre-handoff failures are final;
indeterminate outcomes (accepted, or DATA with no determinate response) are final to
avoid duplicate sends; determinate post-handoff errors, including 5xx, are retried
with backoff; `BadRequestException`/`ForbiddenException` are final. API adapters set:
explicit 4xx except 408/429 -> final; 408/429/5xx and network errors -> retryable; a
timeout after the request was sent -> indeterminate and final. This deliberately does
not retry 401/403 for API providers, since a credential rejection cannot succeed on
retry; SMTP keeps its historical behaviour unchanged.

Attachments stay lazy: `open()` returns a stream. The SMTP wrapper pipes it into
nodemailer exactly as today (no buffering). API adapters consume the stream once,
enforce a message-size cap before encoding (default 25 MB total, overridable per
adapter), and throw a permanent `MailTransportError` with a clear message when over.
Only one attachment is buffered at a time, so memory stays bounded. `html` is mapped
by every adapter; `text` remains required.

`EmailTransportService.createTransport(provider)` becomes the factory:

- `smtp`: nodemailer transporter wrapped in `SmtpMailTransport` (today's options,
  unchanged).
- API kinds: `createApiTransport(config)` from a registry object keyed by kind.

Adapters are pure modules (no Nest DI), each exporting
`create<Kind>Transport(config): MailTransport`, using global `fetch` with
`AbortSignal.timeout(requestTimeoutMs)`. A shared `postJson` helper builds headers,
base64-encodes attachments and sanitizes error bodies (slice to 300 chars, collapse
whitespace, never include the key).

### 5. Adapter mapping (confirm endpoints against provider docs while implementing)

| Kind       | Endpoint                                          | Auth                      | Notes                                                                                                                                                                     |
| ---------- | ------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sendgrid   | POST https://api.sendgrid.com/v3/mail/send        | `Authorization: Bearer`   | 202 accepted; errors `{ errors: [{ message }] }`                                                                                                                          |
| smtp2go    | POST https://api.smtp2go.com/v3/email/send        | `X-Smtp2go-Api-Key`       | HTTP 200 can still fail; check `data.succeeded`/`data.error`                                                                                                              |
| resend     | POST https://api.resend.com/emails                | `Authorization: Bearer`   | `{ from, to, subject, text, attachments }`                                                                                                                                |
| brevo      | POST https://api.brevo.com/v3/smtp/email          | `api-key`                 | `sender`, `to[]`, `textContent`, `attachment[]`                                                                                                                           |
| mailgun    | POST https://api.mailgun.net/v3/{domain}/messages | Basic `api:<key>`         | `FormData` with attachments; `apiRegion` 'us' (default) or 'eu' selects api.eu.mailgun.net                                                                                |
| postmark   | POST https://api.postmarkapp.com/email            | `X-Postmark-Server-Token` | `From`, `To`, `Subject`, `TextBody`, `HtmlBody`, `Attachments[]`                                                                                                          |
| mailersend | POST https://api.mailersend.com/v1/email          | `Authorization: Bearer`   | `from`, `to[]`, `subject`, `text`, `html`, `attachments[]`                                                                                                                |
| mailjet    | POST https://api.mailjet.com/v3.1/send            | Basic `<key>:<secret>`    | `Messages[]`; key id in username, secret in password                                                                                                                      |
| ses        | `@aws-sdk/client-sesv2` `SendEmailCommand`        | AWS SigV4 via SDK         | region from `apiRegion`, access key id `username`, secret `password`; credentials come only from the provider row, never the process AWS env chain (multi-user isolation) |

`ses` is the only adapter that needs a new dependency (`@aws-sdk/client-sesv2`).
Alternative if the dependency is unwanted: SES stays SMTP-only. Call: include the SDK.

### 6. Verification ("Test" button)

`MailTransport.verify()`:

- SMTP: nodemailer `verify()` (unchanged).
- API: an authenticated cheap probe where the provider documents one: SendGrid
  `GET /v3/scopes`, Resend `GET /domains`, Brevo `GET /v3/account`, Mailgun
  `GET /v3/domains`, Postmark `GET /server`, MailerSend `GET /v1/domains`, Mailjet
  `GET /v3/REST/apikey`, SES `GetAccountCommand`. SMTP2GO: no documented cheap probe;
  verify reports "key saved, not tested" and the design accepts that gap. A 401/403
  from a probe is a failed test with the provider message; a 5xx or network failure is
  "could not verify", not a failed credential.

  To represent that third state, `EmailTestResult` gains `tested?: boolean` (false =
  no probe possible or provider unreachable); the service then stores `lastTestOk =
null` via `recordTestResult`. The client shows a neutral "Key saved, connection not
  tested" message instead of a failure toast, and `ConnectionHealth` renders the null
  state as unknown rather than red.

### 7. Orchestrator and system mail

- `EmailProviderResolver` resolves to a `ResolvedEmailTransport` `{ providerId,
kind, fromName, fromAddress, ...providerConfig }` instead of `SmtpConfig`.
- `EmailSendOrchestratorService` builds the message once as `OutboundMailMessage`,
  obtains a `MailTransport` from `EmailTransportService`, and keeps its retry,
  send-log and notification flow. Dispatch phases keep their existing persisted
  values (`smtp_started`, `smtp_accepted`) for log-history compatibility, treated as
  transport-agnostic labels ("handed to transport", "provider accepted"); a code
  comment states this so nobody "fixes" it into a rename.
- `SystemMailService` uses the same factory.
- Redelivery/queue behaviour is unchanged.

### 8. Client

- `EmailServerEditor.vue`: a new "Service" select at the top, driven by
  `EMAIL_PROVIDER_CATALOG` (grouped: SMTP, API providers). Selecting a kind:
  - SMTP kinds prefill host/port/security and keep today's fields.
  - API kinds hide host/port/security, show "API key" (secret input), "Domain"
    (Mailgun), "Region" (SES), and keep from name/address.
  - An info card shows the free-tier snapshot with a "Pricing" link, plus "Create
    account" (signup) and "Help / docs" links opening in a new tab with
    `rel="noopener noreferrer"`.
  - Switching kind on an existing provider warns that the stored secret is cleared.
- `EmailServerRow.vue` shows the catalog label as a badge.
- i18n: catalog labels/free-tier text are English data from the shared catalog; field
  labels and the info card copy use new `email.provider.*` keys in `en.json`. Other
  locales fall back to English until Crowdin translates them (existing fallback
  behaviour).

### 9. Docs

New `docs/EMAIL.md`: how sending works, SMTP vs API, the provider table above, setup
walkthroughs (API key, Mailgun domain, SES region + IAM SMTP/API credentials), the
encryption key note, and troubleshooting by provider error code.

### 10. Testing

- Per-adapter unit tests with a mocked `fetch` (vitest `vi.stubGlobal`): payload shape,
  auth header, attachment base64, success message id, 401/403 permanent, 429/5xx
  retryable, timeout, malformed body.
- SMTP2GO's HTTP-200-with-error case.
- `email-provider.service` kind validation: SMTP requires host/port, API requires a
  key, Mailgun requires a domain, SES requires a region, changing the kind clears the
  secret.
- Resolver/factory: each kind returns the right transport class.
- Orchestrator: an API provider goes through the same retry classification.
- Client: editor shows the right fields and links per kind; catalog snapshot test so a
  provider entry cannot lose its URLs.

## Rollout

Additive migration with defaults; existing providers become `provider_type = 'smtp'`
and behave exactly as today. No env var changes. The catalog's free-tier strings carry
a "checked December 2026" note in the UI tooltip and in docs.

## Decisions Left to the Builder

- Exact verify probe endpoints where the table above says to confirm.
- Final naming of the transport factory files and the shared `postJson` helper.
- How the "untested" test state is worded in each locale (English first, others fall
  back).
- Whether the editor's personal SMTP presets stay a separate group (yes: Gmail,
  Outlook, iCloud and Fastmail are not catalog entries).
