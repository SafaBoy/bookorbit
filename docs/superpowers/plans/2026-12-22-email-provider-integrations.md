# Email Provider Integrations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user pick a mail service (generic SMTP or one of nine native API providers) with catalog info in the UI, and deliver all mail through one transport abstraction.

**Architecture:** A shared catalog in `@bookorbit/types` drives server validation and the client editor. `MailTransport` implementations (a nodemailer SMTP wrapper plus nine fetch or SDK adapters) sit behind a factory that the provider resolver, send orchestrator and system mail service consume. The orchestrator stays provider-agnostic and keeps its retry, send-log and dispatch-phase behaviour.

**Tech Stack:** NestJS 11 + Fastify, Drizzle ORM on PostgreSQL, nodemailer 10, `@aws-sdk/client-sesv2`, Vue 3 + Tailwind v4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-email-provider-integrations-design.md`

## Global Constraints

- No em dashes anywhere in code, comments, docs, commit messages or UI copy.
- New `email_providers` columns arrive through a generated Drizzle migration (`cd server && pnpm db:generate <name>`), never hand-written SQL.
- The provider secret (SMTP password or API key) stays in `password_enc`, encrypted by `EmailEncryptionService`; it is never returned by the API and never logged.
- Dynamic values in log fields go through `sanitizeLogValue()`; logs keep the `[event] [phase] key=value` format.
- Vue template handlers are bare method references (`@click="handleFoo"`), never inline calls or arrows.
- Server tests: `pnpm --dir server exec vitest run <path>`. Client tests: `pnpm --dir client exec vitest run <path>`. Always build types first when the change touches `@bookorbit/types`: `pnpm --filter @bookorbit/types build`.
- The catalog's free-tier strings are snapshots with a pricing link, never presented as live facts.

## Review Focus

1. Switching a provider's service reuses an old secret: after `providerType` changes, the stored key or password must be cleared and never sent to the new provider.
2. Two users on a shared provider: one user's API key must never reach another user's send or response (SES included: credentials come from the provider row, never the process AWS env chain).
3. SMTP2GO answers HTTP 200 with `data.succeeded = false`: it must be a failure carrying the provider message, not a sent mail.
4. A large attachment or a stream that errors mid-read: permanent failure with a clear message, no partial send, stream destroyed.
5. A timeout after the request left the app is retried: that sends the mail twice. It must be final, while 429/5xx stay retryable.

Each line has a test pinned in the task that owns the code (Tasks 4, 6, 7, 8).

---

### Task 1: Shared provider catalog and types

**Files:**

- Create: `packages/types/src/email-providers.ts`
- Modify: `packages/types/src/email.ts`, `packages/types/src/index.ts`
- Test: `client/src/features/email/lib/__tests__/email-providers.spec.ts`

**Interfaces:**

- Produces: `EMAIL_PROVIDER_KINDS` (15 entries: `smtp`, `sendgrid`, `smtp2go`, `resend`, `brevo`, `mailgun`, `postmark`, `mailersend`, `mailjet`, `ses`, `sendpulse`, `elasticemail`, `sparkpost`, `azure-acs`, `scaleway-tem`), `type EmailProviderKind`, `interface EmailProviderCatalogEntry { kind; label; mode: 'smtp' | 'api' | 'both'; smtp?: { host: string; port: number; security: 'starttls' | 'ssl' | 'none' }; freeTier: string; signupUrl: string; helpUrl: string; pricingUrl: string; apiFields?: Array<'domain' | 'region'> }`, `EMAIL_PROVIDER_CATALOG: EmailProviderCatalogEntry[]`, `catalogEntry(kind): EmailProviderCatalogEntry`, `isApiProviderKind(kind): boolean`.
- Produces on `EmailProvider`: `providerType: EmailProviderKind`, `apiDomain: string | null`, `apiRegion: string | null`. On `EmailProviderCreateRequest`: `providerType?`, `apiDomain?`, `apiRegion?`, and `host?`, `port?`, `auth?`, `ssl?`, `startTls?`, `tlsRejectUnauthorized?` become optional. On `EmailTestResult`: `tested?: boolean`.

- [ ] **Step 1: Write the failing catalog test**

```ts
// client/src/features/email/lib/__tests__/email-providers.spec.ts
import { describe, expect, it } from "vitest";
import {
  EMAIL_PROVIDER_CATALOG,
  EMAIL_PROVIDER_KINDS,
  catalogEntry,
  isApiProviderKind,
} from "@bookorbit/types";

describe("email provider catalog", () => {
  it("has exactly one entry per kind", () => {
    expect(EMAIL_PROVIDER_CATALOG.map((e) => e.kind).sort()).toEqual(
      [...EMAIL_PROVIDER_KINDS].sort(),
    );
  });
  it("links every real service to signup, help and pricing", () => {
    for (const entry of EMAIL_PROVIDER_CATALOG.filter(
      (e) => e.kind !== "smtp",
    )) {
      expect(entry.signupUrl, entry.kind).toMatch(/^https:\/\//);
      expect(entry.helpUrl, entry.kind).toMatch(/^https:\/\//);
      expect(entry.pricingUrl, entry.kind).toMatch(/^https:\/\//);
      expect(entry.freeTier.length, entry.kind).toBeGreaterThan(0);
    }
  });
  it("treats kinds with a native adapter as API kinds", () => {
    expect(isApiProviderKind("sendgrid")).toBe(true);
    expect(isApiProviderKind("ses")).toBe(true);
    expect(isApiProviderKind("sendpulse")).toBe(false);
    expect(catalogEntry("resend").mode).toBe("both");
    expect(catalogEntry("mailgun").apiFields).toEqual(["domain"]);
    expect(catalogEntry("ses").apiFields).toEqual(["region"]);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --dir client exec vitest run src/features/email/lib/__tests__/email-providers.spec.ts`
Expected: FAIL, `EMAIL_PROVIDER_CATALOG` is not exported from `@bookorbit/types`.

- [ ] **Step 3: Create `packages/types/src/email-providers.ts`**

The catalog rows are the spec's Market Research table (labels, free-tier snapshot strings, signup/help/pricing URLs), and the SMTP presets are the spec's preset block. Modes: `smtp` for the custom SMTP entry and the five SMTP-only services; `both` for the nine API providers. `apiFields` is `['domain']` for mailgun, `['region']` for ses, absent for the rest. For the custom `smtp` entry use label `SMTP`, mode `smtp`, `freeTier: 'Use your own mail server'`, and empty URL strings. For SES the SMTP preset host is the literal `email-smtp.{region}.amazonaws.com` (the editor substitutes the region). `isApiProviderKind` returns `mode !== 'smtp'`. `catalogEntry` throws `new Error('Unknown email provider kind: ' + kind)` when missing.

- [ ] **Step 4: Extend `packages/types/src/email.ts`**

Add the three `EmailProvider` fields (after `isSystemProvider`), the optional create-request fields, and `tested?: boolean` on `EmailTestResult` with the comment `/** False when no probe exists or the provider could not be reached; the outcome is unknown, not failed. */`.

- [ ] **Step 5: Export the catalog from `packages/types/src/index.ts`** (`export * from "./email-providers";` next to the existing `./email` line) and build types

Run: `pnpm --filter @bookorbit/types build`
Expected: exit 0.

- [ ] **Step 6: Run the catalog test to verify it passes**

Run: `pnpm --dir client exec vitest run src/features/email/lib/__tests__/email-providers.spec.ts`
Expected: PASS, 3/3.

- [ ] **Step 7: Commit**

```bash
git add packages/types/src client/src/features/email/lib/__tests__
git commit -m "feat(email): add shared provider catalog and types"
```

---

### Task 2: Database columns and generated migration

**Files:**

- Modify: `server/src/db/schema/email-providers.ts`
- Generated: `server/src/db/migrations/<nnnn>_email_provider_kinds.sql` (+ `meta/` snapshot)

**Interfaces:**

- Produces: `emailProviders.providerType` (`varchar(32)` NOT NULL default `'smtp'`), `emailProviders.apiDomain` (`varchar(255)`), `emailProviders.apiRegion` (`varchar(64)`). `$inferInsert` accepts all three, so `EmailProviderRepository.insert` and `update` carry them with no signature change.

This task declares data, so it has no RED-GREEN cycle of its own: its behaviour is proven by Task 8's service tests. Its verification is that the migration generates, applies and leaves the email suite green.

- [ ] **Step 1: Add the three columns to the `emailProviders` table definition**

```ts
providerType: varchar('provider_type', { length: 32 }).notNull().default('smtp'),
apiDomain: varchar('api_domain', { length: 255 }),
apiRegion: varchar('api_region', { length: 64 }),
```

- [ ] **Step 2: Generate the migration**

Run: `cd server && pnpm db:generate email_provider_kinds`
Expected: a new SQL file containing only the three `ALTER TABLE email_providers ADD COLUMN` statements (plus the snapshot).

- [ ] **Step 3: Apply it**

Run: `cd server && pnpm db:migrate` (dev Postgres up: `docker compose -f docker-compose.dev.yml up -d --wait`)
Expected: migration applied with no error.

- [ ] **Step 4: Run the existing email suite**

Run: `pnpm --dir server exec vitest run src/modules/email`
Expected: PASS, unchanged.

- [ ] **Step 5: Commit**

```bash
git add server/src/db
git commit -m "feat(email): store provider kind, api domain and region"
```

---

### Task 3: Transport contract, SMTP wrapper and factory

**Files:**

- Create: `server/src/modules/email/transports/mail-transport.ts`, `server/src/modules/email/transports/smtp.mail-transport.ts`
- Modify: `server/src/modules/email/email-transport.service.ts`
- Test: `server/src/modules/email/transports/smtp.mail-transport.test.ts`, update `server/src/modules/email/email-transport.service.test.ts`

**Interfaces:**

- Produces (in `mail-transport.ts`):

```ts
export interface OutboundMailMessage {
  from: { name?: string | null; address: string };
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: Array<{ filename: string; contentType?: string; open(): Promise<Readable> }>;
}
export interface MailSendResult { messageId: string | null; providerResponse: string | null; }
export interface MailTransport { readonly kind: EmailProviderKind; send(message: OutboundMailMessage): Promise<MailSendResult>; verify(): Promise<void>; }
export interface TransportConfig {
  kind: EmailProviderKind;
  fromName: string | null; fromAddress: string | null;
  host: string; port: number; username: string | null; password: string | null;
  auth: boolean; ssl: boolean; startTls: boolean; tlsRejectUnauthorized: boolean;
  apiDomain: string | null; apiRegion: string | null;
}
export class MailTransportError extends Error {
  constructor(message: string, readonly options: { retryable: boolean; indeterminate?: boolean; statusCode?: number });
}
```

- `EmailTransportService` keeps `buildTransporter(config: SmtpConfig)` and `verifyTransporter(transporter)`, and gains `createTransport(config: TransportConfig): MailTransport` (SMTP only in this task, `throw new MailTransportError('No transport for ' + config.kind, { retryable: false })` otherwise).

- [ ] **Step 1: Write the failing SMTP wrapper test**

```ts
// smtp.mail-transport.test.ts
it("rethrows the nodemailer error unchanged so its command survives", async () => {
  const transporter = {
    sendMail: vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("bad"), { command: "DATA" })),
    verify: vi.fn(),
  };
  const transport = createSmtpTransport(transporter as never);
  await expect(transport.send(message)).rejects.toMatchObject({
    command: "DATA",
  });
});
it("passes from, to, subject, text and opened attachment streams to nodemailer", async () => {
  // open: vi.fn().mockResolvedValue(Readable.from('book'))
  // assert sendMail called with { from: 'Reader <r@x.dev>', to, subject, text, attachments: [{ filename, content: <stream> }] }
});
```

- [ ] **Step 2: Run it to verify it fails** (`pnpm --dir server exec vitest run src/modules/email/transports/smtp.mail-transport.test.ts`, module not found).

- [ ] **Step 3: Implement `createSmtpTransport(transporter: Transporter): MailTransport`**

`kind: 'smtp'`; `send` maps `OutboundMailMessage` to nodemailer options (from header `Name <address>` when a name exists, attachments via `await open()` for `content`), returns `{ messageId: info.messageId ?? null, providerResponse: info.response ?? null }`, and does not catch: nodemailer errors stay raw. `verify` calls `transporter.verify()`.

- [ ] **Step 4: Add `createTransport` to `EmailTransportService`** and update its existing test to go through the factory while keeping the current SMTP option assertions (secure for 465, requireTLS for 587, auth only with user and pass, `rejectUnauthorized: false` only when asked).

- [ ] **Step 5: Run both test files** (`...smtp.mail-transport.test.ts ...email-transport.service.test.ts`), Expected: PASS.

- [ ] **Step 6: Commit** `feat(email): add mail transport contract and smtp wrapper`

---

### Task 4: API adapters, SendGrid, SMTP2GO, Resend

**Files:**

- Create: `server/src/modules/email/transports/mail-transport.utils.ts`, `sendgrid.mail-transport.ts`, `smtp2go.mail-transport.ts`, `resend.mail-transport.ts`
- Test: one `.test.ts` per adapter

**Interfaces:**

- Consumes: Task 3's `MailTransport`, `MailTransportError`, `OutboundMailMessage`, `TransportConfig`.
- Produces: `createSendgridTransport(config: TransportConfig): MailTransport`, `createSmtp2goTransport(config)`, `createResendTransport(config)`; in `mail-transport.utils.ts`: `postJson({ url, headers, body, timeoutMs = 120_000 }): Promise<{ status: number; body: unknown; text: string }>` (fetch with `signal: AbortSignal.timeout(timeoutMs)`; an abort throws `MailTransportError('Provider took too long', { retryable: false, indeterminate: true })`, a network `TypeError` throws `{ retryable: true }`), `providerMessage(body: unknown, fallback: string): string` (up to 300 chars, whitespace collapsed), `readAttachmentStream(stream: Readable, maxBytes: number): Promise<Buffer>` (destroys the stream and throws `MailTransportError('Attachment is larger than ' + maxBytes + ' bytes', { retryable: false })` when over).

Endpoints and auth are the spec's adapter table: SendGrid `POST https://api.sendgrid.com/v3/mail/send` with `Authorization: Bearer`, errors at `body.errors[0].message`; SMTP2GO `POST https://api.smtp2go.com/v3/email/send` with `X-Smtp2go-Api-Key`; Resend `POST https://api.resend.com/emails` with `Authorization: Bearer`. Classification helper: 401/403/400/422 final with the provider message, 408/429/5xx retryable, 2xx success (message id from `X-Message-Id` for SendGrid, `data.email_id` for SMTP2GO, `body.id` for Resend).

- [ ] **Step 1: Write the failing utils tests** pinning Review Focus 4 and the timeout rule:

```ts
it("rejects an attachment over the cap, destroys the stream and never sends", async () => {
  const stream = Readable.from(Buffer.alloc(11));
  await expect(readAttachmentStream(stream, 10)).rejects.toMatchObject({
    options: { retryable: false },
  });
  expect(stream.destroyed).toBe(true);
});
it("marks an aborted request indeterminate and a network error retryable", async () => {
  // fetch rejects with Object.assign(new Error('aborted'), { name: 'AbortError' }) -> indeterminate, retryable false
  // fetch rejects with new TypeError('fetch failed') -> retryable true
});
```

- [ ] **Step 2: Run them, verify RED** (module missing), then implement `mail-transport.utils.ts` to GREEN.

- [ ] **Step 3: Write the failing SendGrid tests** (payload shape: `personalizations[0].to[0].email`, `from.email`, `content` text and html parts, base64 attachment; bearer header; 202 with `X-Message-Id` -> result messageId; 401 -> `MailTransportError` with `retryable: false` and the provider message; 429 -> retryable; a body that is not JSON -> final error, not a crash), then implement `sendgrid.mail-transport.ts` to GREEN.

- [ ] **Step 4: Write the failing SMTP2GO tests**, including the Review Focus 3 case:

```ts
it("fails when HTTP 200 carries a provider error", async () => {
  // fetch resolves { ok: true, status: 200, json: async () => ({ data: { succeeded: false, error: 'Sender not verified' } }) }
  await expect(transport.send(message)).rejects.toThrow("Sender not verified");
});
```

plus success message id and 401. Implement, run to GREEN.

- [ ] **Step 5: Write the failing Resend tests** (payload `{ from, to, subject, text, html?, attachments }`, bearer header, id from body, 422 final with message, 500 retryable). Implement, run to GREEN.

- [ ] **Step 6: Commit** `feat(email): add sendgrid, smtp2go and resend transports`

---

### Task 5: API adapters, Brevo, Mailgun, Postmark

**Files:**

- Create: `server/src/modules/email/transports/brevo.mail-transport.ts`, `mailgun.mail-transport.ts`, `postmark.mail-transport.ts`
- Test: one `.test.ts` per adapter

**Interfaces:**

- Consumes: Task 4's utilities.
- Produces: `createBrevoTransport(config)`, `createMailgunTransport(config)`, `createPostmarkTransport(config)`.

Per the spec table: Brevo `POST https://api.brevo.com/v3/smtp/email` with `api-key`, payload `sender`, `to[]`, `subject`, `textContent`, `htmlContent`, `attachment[]`; Mailgun `POST https://api.mailgun.net/v3/{apiDomain}/messages` (host `api.eu.mailgun.net` when `apiRegion === 'eu'`) with Basic `api:<password>`, `FormData` body and attachment Blob; Postmark `POST https://api.postmarkapp.com/email` with `X-Postmark-Server-Token`, payload `From`, `To`, `Subject`, `TextBody`, `HtmlBody`, `Attachments[]`.

- [ ] **Step 1: Write the failing Mailgun tests**, including the Review Focus case:

```ts
it("rejects a missing sending domain before calling fetch", async () => {
  const transport = createMailgunTransport({ ...config, apiDomain: null });
  await expect(transport.send(message)).rejects.toMatchObject({
    options: { retryable: false },
  });
});
```

plus the `api.eu.mailgun.net` vs `api.mailgun.net` host choice and multipart field names. Implement, run to GREEN.

- [ ] **Step 2: Write the failing Brevo tests** (payload `textContent`/`htmlContent`, `api-key` header, 400 final with `body.message`, 429 retryable). Implement, run to GREEN.

- [ ] **Step 3: Write the failing Postmark tests** (payload `TextBody`, `HtmlBody`, `Attachments[]` with `Content` base64 and `ContentType`, 401 final with `body.Message`, 503 retryable). Implement, run to GREEN.

- [ ] **Step 4: Commit** `feat(email): add brevo, mailgun and postmark transports`

---

### Task 6: API adapters, MailerSend, Mailjet, SES

**Files:**

- Create: `server/src/modules/email/transports/mailersend.mail-transport.ts`, `mailjet.mail-transport.ts`, `ses.mail-transport.ts`
- Modify: `server/package.json` (add `@aws-sdk/client-sesv2`)
- Test: one `.test.ts` per adapter

**Interfaces:**

- Consumes: Task 4's utilities.
- Produces: `createMailersendTransport(config)`, `createMailjetTransport(config)`, `createSesTransport(config)`.

Per the spec table: MailerSend `POST https://api.mailersend.com/v1/email` bearer; Mailjet `POST https://api.mailjet.com/v3.1/send` Basic `<username>:<password>` with `Messages[]`; SES `SESv2Client` + `SendEmailCommand` with region `apiRegion`, `credentials: { accessKeyId: username, secretAccessKey: password }` and no other credential source.

- [ ] **Step 1: Write the failing SES test** pinning Review Focus 2:

```ts
it("builds the client from the provider row only, never the process env chain", async () => {
  process.env.AWS_ACCESS_KEY_ID = "env-key";
  const send = vi.fn().mockResolvedValue({ MessageId: "ses-1" });
  const client = vi.fn(() => ({ send }));
  const transport = createSesTransport(
    {
      ...config,
      apiRegion: "eu-west-1",
      username: "row-key",
      password: "row-secret",
    },
    client,
  );
  await transport.send(message);
  expect(client).toHaveBeenCalledWith(
    expect.objectContaining({
      region: "eu-west-1",
      credentials: { accessKeyId: "row-key", secretAccessKey: "row-secret" },
    }),
  );
});
```

(the second parameter is an optional injectable client factory so the test never touches the network). Implement, run to GREEN.

- [ ] **Step 2: Write the failing Mailjet tests** (Basic header from username and password, `Messages[0].From`, `To`, `Subject`, `TextPart`, `HTMLPart`, `Attachments[]` with `Base64Content`, 401 final). Implement, run to GREEN.

- [ ] **Step 3: Write the failing MailerSend tests** (bearer, `to[]`, `subject`, `text`, `html`, `attachments[]` with `content` base64, 422 final with message, 503 retryable). Implement, run to GREEN.

- [ ] **Step 4: Install and lock the dependency**

Run: `pnpm --filter server add @aws-sdk/client-sesv2`
Expected: `server/package.json` and `pnpm-lock.yaml` updated.

- [ ] **Step 5: Commit** `feat(email): add mailersend, mailjet and ses transports`

---

### Task 7: Factory registry, resolver, orchestrator and system mail

**Files:**

- Create: `server/src/modules/email/transports/api-transports.ts`
- Modify: `server/src/modules/email/email-transport.service.ts`, `email-provider-resolver.ts`, `email-send-orchestrator.service.ts`, `system-mail.service.ts`
- Test: update `email-provider-resolver.test.ts`, `email-send-orchestrator.service.test.ts`, `system-mail.service.test.ts`, `email-transport.service.test.ts`

**Interfaces:**

- Consumes: every adapter from Tasks 4 to 6.
- Produces: `createApiTransport(config: TransportConfig): MailTransport` (registry keyed by kind, throws `MailTransportError` for an unknown kind); `EmailProviderResolver.resolve(user, requestedProviderId?): Promise<{ providerId: number | null; config: TransportConfig }>`; `EmailTransportService.createTransport(config): MailTransport` returns the SMTP wrapper for `smtp` and `createApiTransport` otherwise.

- [ ] **Step 1: Write the failing resolver test**: a provider with `providerType: 'resend'`, `passwordEnc` decrypting to `re_test`, `fromAddress: 'books@x.dev'` resolves to `config.kind === 'resend'`, `config.password === 're_test'`, `config.apiDomain === null`; and the SMTP fields are still carried.

- [ ] **Step 2: Write the failing orchestrator tests** pinning Review Focus 5:

```ts
it("retries a 429 from an API transport", async () => {
  // transport.send rejects with new MailTransportError('rate limited', { retryable: true, statusCode: 429 });
  // expect markFailed called with retry attempt and a setTimeout retry scheduled
});
it("does not retry a timeout after the request was sent", async () => {
  // rejects with new MailTransportError('Provider took too long', { retryable: false, indeterminate: true });
  // expect markFailed called with the final attempt and no retry timer
});
```

- [ ] **Step 3: Run them, verify RED.**

- [ ] **Step 4: Implement the registry and factory**, then thread it through the resolver, `dispatchSend` and `SystemMailService`. The resolver's returned config carries `kind`, `fromName` and `fromAddress` itself (the spec's `ResolvedEmailTransport` fields live inside `TransportConfig`), so call sites keep reading `resolved.config`:

  - `dispatchSend` builds `const transport = this.transportService.createTransport(config)` and sends one `OutboundMailMessage` (from header from `buildFromHeader`, `text`, attachment `{ filename, open: () => openDeliveryStream(artifact) }` or `createReadStream(path)`).
  - The classification keeps today's SMTP formula but consults the wrapper error first:

```ts
const transportError = error instanceof MailTransportError ? error : null;
const indeterminate =
  accepted ||
  transportError?.indeterminate === true ||
  (smtpStarted && (!transportCommand || transportCommand === "DATA"));
const permanent = transportError
  ? !transportError.retryable || transportError.indeterminate
  : !smtpStarted ||
    indeterminate ||
    error instanceof BadRequestException ||
    error instanceof ForbiddenException;
```

- Persisted dispatch phases stay `smtp_started` / `smtp_accepted`; add the comment `// Phase names are persisted history: treat smtp_* as "handed to transport" / "provider accepted".`

- [ ] **Step 5: Run the four suites**, Expected: PASS.

- [ ] **Step 6: Commit** `feat(email): route every send through the transport factory`

---

### Task 8: DTOs, provider validation and the test button

**Files:**

- Modify: `server/src/modules/email/dto/create-email-provider.dto.ts`, `dto/update-email-provider.dto.ts`, `email-provider.service.ts`, `email-provider.repository.ts`
- Test: update `email-provider.service.test.ts`, `email-provider.repository.test.ts`, `dto/email-dto-validation.test.ts`

**Interfaces:**

- Consumes: the catalog (Task 1), the columns (Task 2), the factory (Task 7).
- Produces: `EmailProviderService.testConnection(id, user): Promise<EmailTestResult>` (`tested` set per the spec: probe success true; 401/403 false; unreachable or no probe false with `tested: false`); `EmailProviderRepository.recordTestResult(id, ok: boolean | null, error: string | null)`.

DTO: `providerType?: EmailProviderKind` with `@IsIn(EMAIL_PROVIDER_KINDS)`, `apiDomain?: string` (`@MaxLength(255)`), `apiRegion?: string` (`@MaxLength(64)`), and `host`, `port`, `auth`, `ssl`, `startTls`, `tlsRejectUnauthorized` become optional.

- [ ] **Step 1: Write the failing service tests** (create):
  - `smtp` with a blank host -> `BadRequestException`.
  - `resend` without a password -> `BadRequestException`; with one -> `repo.insert` receives `providerType: 'resend'`, `host: ''`, `port: 587`, `auth: true`, `startTls: true`.
  - `mailgun` without `apiDomain` -> `BadRequestException`; `ses` without `apiRegion` -> `BadRequestException`; `resend` without `fromAddress` -> `BadRequestException`.
  - update that changes `providerType` from `smtp` to `brevo` -> `repo.update` receives `passwordEnc: null`, `username: null`, `apiDomain: null`, `apiRegion: null` (Review Focus 1).
  - `testConnection` on an API provider: probe resolves -> `{ success: true, tested: true }`; 401 -> `{ success: false, tested: true, error }`; network failure -> `{ success: false, tested: false }` and `recordTestResult` gets `null`.
- [ ] **Step 2: Run them, verify RED.**
- [ ] **Step 3: Implement the DTO fields and the service rules**

Response mapping needs no change: `sanitize()` spreads the stored row minus `passwordEnc`, so `providerType`, `apiDomain` and `apiRegion` appear automatically and `hasPassword` already covers a stored API key.

`create`: `const kind = dto.providerType ?? 'smtp'`; fill `host`/`port` from `catalogEntry(kind).smtp` when omitted and non-SMTP; defaults `auth: dto.auth ?? true`, `ssl: dto.ssl ?? false`, `startTls: dto.startTls ?? true`, `tlsRejectUnauthorized: dto.tlsRejectUnauthorized ?? true`. `validateKind(kind, values)` enforces the spec's list: SMTP host+port; API kinds need a secret (on update: `dto.password` or an already stored `passwordEnc`), `fromAddress`, mailgun domain, ses region. `update`: when `dto.providerType !== provider.providerType`, clear the four fields before applying the rest.

- [ ] **Step 4: Rework `testConnection`** to build the transport through the factory, call `verify()`, and map errors as above; make `recordTestResult` accept a nullable `ok`.
- [ ] **Step 5: Run the three suites**, Expected: PASS.
- [ ] **Step 6: Commit** `feat(email): validate provider kinds and test through the transport`

---

### Task 9: Client editor, row badge and copy

**Files:**

- Modify: `client/src/features/email/composables/useEmailProviders.ts`, `client/src/features/email/components/EmailServerEditor.vue`, `EmailServerRow.vue`, `client/src/features/settings/ConnectionHealth.vue`, `client/src/locales/en.json`
- Test: create `client/src/features/email/components/__tests__/EmailServerEditor.spec.ts`, update `__tests__/EmailServerRow.spec.ts` and `client/src/features/settings/__tests__/ConnectionHealth.spec.ts`

**Interfaces:**

- Consumes: the catalog (Task 1) and the API fields from Task 8.
- Produces: `EmailProvider` gains `providerType: string`, `apiDomain: string | null`, `apiRegion: string | null`; `EmailProviderForm` gains `providerType: string`, `apiDomain: string`, `apiRegion: string`; `testProvider(id): Promise<{ success: boolean; tested?: boolean; error?: string }>` mirrors `lastTestOk = result.tested === false ? null : result.success`.

- [ ] **Step 1: Write the failing editor tests**

```ts
it("shows the api key, the catalog links and hides host for an api service", async () => {
  const wrapper = mount(EmailServerEditor, {
    props: { open: true, provider: null, isDefault: false, isSuperuser: false },
  });
  await wrapper.find("#email-server-kind").setValue("resend");
  expect(wrapper.find("#email-server-host").exists()).toBe(false);
  expect(wrapper.find("#email-server-password").exists()).toBe(true);
  expect(
    wrapper.find('a[href="https://resend.com/signup"]').attributes("rel"),
  ).toBe("noopener noreferrer");
});
it("asks before switching the service of a saved provider", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  // provider with providerType 'smtp', set kind to 'brevo'
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("clears"));
});
```

- [ ] **Step 2: Run them, verify RED.**
- [ ] **Step 3: Implement the draft and template changes**

`Draft` gains `kind: string`, `apiDomain: string`, `apiRegion: string`; `blank()` starts on `smtp` with the Gmail preset; `fromProvider()` reads `providerType`; `toForm()` sends them. The "Service" field is a native `<select id="email-server-kind" class="settings-control">` with two `<optgroup>`s (SMTP, API providers) built from a computed over `EMAIL_PROVIDER_CATALOG`. Selecting a kind sets host/port/security from its SMTP preset (or clears host when none), and calls `window.confirm(t('email.editor.server.switchKindConfirm'))` when an existing provider's kind would change, reverting the selection on cancel. The info card renders `freeTier`, and the three links with `target="_blank" rel="noopener noreferrer"`. API kinds show the API key input (required on create), Domain when `apiFields` includes `domain`, Region when it includes `region`, and hide the host/port/security section and the auth toggle.

- [ ] **Step 4: Add the row badge** (`catalogEntry(provider.providerType).label` when not `smtp`) and the `email.provider.*` keys in `en.json` (`service`, `switchKindConfirm`, `freeTier`, `createAccount`, `helpDocs`, `pricing`, `apiKey`, `domain`, `region`, `untested`).
- [ ] **Step 5: Handle the untested state** with a failing test first in `ConnectionHealth.spec.ts` (`lastTestedAt` set, `lastTestOk: null` -> label `untested`, not `failed`) and `EmailServerEditor.spec.ts` (a `testProvider` result with `tested: false` shows the neutral `email.provider.untested` toast and leaves the row's `lastTestOk` null). Implement by returning `untested` from `ConnectionHealth` when `lastTestOk === null`, and by the `testProvider` mapping above.
- [ ] **Step 6: Run the editor, row and ConnectionHealth specs**, Expected: PASS.
- [ ] **Step 7: Commit** `feat(email): pick a mail service in the provider editor`

---

### Task 10: Docs and final verification

**Files:**

- Create: `docs/EMAIL.md`

- [ ] **Step 1: Write `docs/EMAIL.md`** from spec section 9: how sending works, SMTP vs API, the provider table with signup/help links, setup walkthroughs (API key, Mailgun domain, SES region and credentials), the encryption key note, and troubleshooting by provider error code.
- [ ] **Step 2: Run the whole feature surface**

Run: `pnpm --dir server exec vitest run src/modules/email && pnpm --dir client exec vitest run src/features/email`
Expected: PASS.

- [ ] **Step 3: Typecheck and lint**

Run: `pnpm run typecheck && pnpm run lint:check`
Expected: exit 0.

- [ ] **Step 4: Commit** `docs(email): document providers and setup`
