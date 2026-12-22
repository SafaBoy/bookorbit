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
  label: string;
  /** API adapters exist for "api" and "both". */
  mode: "smtp" | "api" | "both";
  smtp?: { host: string; port: number; security: "starttls" | "ssl" | "none" };
  /** Snapshot of the vendor's free tier; the pricing URL is the live source. */
  freeTier: string;
  signupUrl: string;
  helpUrl: string;
  pricingUrl: string;
  /** Fields the API adapter needs besides the key. */
  apiFields?: Array<"domain" | "region">;
}

export const EMAIL_PROVIDER_CATALOG: EmailProviderCatalogEntry[] = [
  {
    kind: "smtp",
    label: "SMTP",
    mode: "smtp",
    freeTier: "Use your own mail server",
    signupUrl: "",
    helpUrl: "",
    pricingUrl: "",
  },
  {
    kind: "sendgrid",
    label: "SendGrid",
    mode: "both",
    smtp: { host: "smtp.sendgrid.net", port: 587, security: "starttls" },
    freeTier: "60-day trial, 100/day (no permanent free plan)",
    signupUrl: "https://signup.sendgrid.com",
    helpUrl: "https://docs.sendgrid.com",
    pricingUrl: "https://sendgrid.com/pricing",
  },
  {
    kind: "smtp2go",
    label: "SMTP2GO",
    mode: "both",
    smtp: { host: "mail.smtp2go.com", port: 587, security: "starttls" },
    freeTier: "1,000 emails/month, permanent",
    signupUrl: "https://www.smtp2go.com",
    helpUrl: "https://support.smtp2go.com",
    pricingUrl: "https://www.smtp2go.com/pricing",
  },
  {
    kind: "resend",
    label: "Resend",
    mode: "both",
    smtp: { host: "smtp.resend.com", port: 465, security: "ssl" },
    freeTier: "3,000 emails/month (100/day)",
    signupUrl: "https://resend.com/signup",
    helpUrl: "https://resend.com/docs",
    pricingUrl: "https://resend.com/pricing",
  },
  {
    kind: "brevo",
    label: "Brevo",
    mode: "both",
    smtp: { host: "smtp-relay.brevo.com", port: 587, security: "starttls" },
    freeTier: "300/day after approval",
    signupUrl: "https://app.brevo.com/account/register",
    helpUrl: "https://help.brevo.com",
    pricingUrl: "https://www.brevo.com/pricing",
  },
  {
    kind: "mailgun",
    label: "Mailgun",
    mode: "both",
    smtp: { host: "smtp.mailgun.org", port: 587, security: "starttls" },
    freeTier: "100/day, 1 domain",
    signupUrl: "https://signup.mailgun.com",
    helpUrl: "https://documentation.mailgun.com",
    pricingUrl: "https://www.mailgun.com/pricing",
    apiFields: ["domain"],
  },
  {
    kind: "postmark",
    label: "Postmark",
    mode: "both",
    smtp: { host: "smtp.postmarkapp.com", port: 587, security: "starttls" },
    freeTier: "100/month, non-expiring",
    signupUrl: "https://account.postmarkapp.com/sign_up",
    helpUrl: "https://postmarkapp.com/developer",
    pricingUrl: "https://postmarkapp.com/pricing",
  },
  {
    kind: "mailersend",
    label: "MailerSend",
    mode: "both",
    smtp: { host: "smtp.mailersend.com", port: 587, security: "starttls" },
    freeTier: "500/month",
    signupUrl: "https://www.mailersend.com/signup",
    helpUrl: "https://developers.mailersend.com",
    pricingUrl: "https://www.mailersend.com/pricing",
  },
  {
    kind: "mailjet",
    label: "Mailjet",
    mode: "both",
    smtp: { host: "in-v3.mailjet.com", port: 587, security: "starttls" },
    freeTier: "6,000/month (200/day)",
    signupUrl: "https://app.mailjet.com/signup",
    helpUrl: "https://dev.mailjet.com",
    pricingUrl: "https://www.mailjet.com/pricing",
  },
  {
    kind: "ses",
    label: "Amazon SES",
    mode: "both",
    smtp: { host: "email-smtp.{region}.amazonaws.com", port: 587, security: "starttls" },
    freeTier: "No free tier for new accounts since July 2026",
    signupUrl: "https://aws.amazon.com/ses",
    helpUrl: "https://docs.aws.amazon.com/ses",
    pricingUrl: "https://aws.amazon.com/ses/pricing",
    apiFields: ["region"],
  },
  {
    kind: "sendpulse",
    label: "SendPulse",
    mode: "smtp",
    freeTier: "12,000/month",
    signupUrl: "https://sendpulse.com",
    helpUrl: "https://sendpulse.com/support",
    pricingUrl: "https://sendpulse.com/pricing",
  },
  {
    kind: "elasticemail",
    label: "Elastic Email",
    mode: "smtp",
    freeTier: "100/day",
    signupUrl: "https://elasticemail.com",
    helpUrl: "https://support.elasticemail.com",
    pricingUrl: "https://elasticemail.com/pricing",
  },
  {
    kind: "sparkpost",
    label: "SparkPost",
    mode: "smtp",
    freeTier: "500/month",
    signupUrl: "https://www.sparkpost.com",
    helpUrl: "https://developers.sparkpost.com",
    pricingUrl: "https://www.sparkpost.com/pricing",
  },
  {
    kind: "azure-acs",
    label: "Azure Communication Services",
    mode: "smtp",
    freeTier: "100 emails/month via Azure free grant",
    signupUrl: "https://azure.microsoft.com/en-us/products/communication-services",
    helpUrl: "https://learn.microsoft.com/azure/communication-services",
    pricingUrl: "https://azure.microsoft.com/en-us/pricing/details/communication-services",
  },
  {
    kind: "scaleway-tem",
    label: "Scaleway TEM",
    mode: "smtp",
    freeTier: "300 emails/month",
    signupUrl: "https://www.scaleway.com/en/product/transactional-email",
    helpUrl: "https://developers.scaleway.com",
    pricingUrl: "https://www.scaleway.com/en/pricing/transactional-email",
  },
];

const CATALOG_BY_KIND = new Map<EmailProviderKind, EmailProviderCatalogEntry>(EMAIL_PROVIDER_CATALOG.map((entry) => [entry.kind, entry]));

export function catalogEntry(kind: EmailProviderKind): EmailProviderCatalogEntry {
  const entry = CATALOG_BY_KIND.get(kind);
  if (!entry) throw new Error("Unknown email provider kind: " + kind);
  return entry;
}

export function isApiProviderKind(kind: EmailProviderKind): boolean {
  return catalogEntry(kind).mode !== "smtp";
}
