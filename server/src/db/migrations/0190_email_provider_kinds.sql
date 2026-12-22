ALTER TABLE "email_providers" ADD COLUMN "provider_type" varchar(32) DEFAULT 'smtp' NOT NULL;--> statement-breakpoint
ALTER TABLE "email_providers" ADD COLUMN "api_domain" varchar(255);--> statement-breakpoint
ALTER TABLE "email_providers" ADD COLUMN "api_region" varchar(64);