CREATE TABLE "conversion_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"book_id" integer NOT NULL,
	"source_file_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"target_format" varchar(20) NOT NULL,
	"status" varchar(20) DEFAULT 'queued' NOT NULL,
	"output_path" varchar(4096),
	"output_size_bytes" bigint,
	"error_message" varchar(2000),
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversion_jobs" ADD CONSTRAINT "conversion_jobs_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversion_jobs" ADD CONSTRAINT "conversion_jobs_source_file_id_book_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversion_jobs" ADD CONSTRAINT "conversion_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversion_jobs_book_id_idx" ON "conversion_jobs" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "conversion_jobs_user_id_idx" ON "conversion_jobs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "conversion_jobs_status_created_at_idx" ON "conversion_jobs" USING btree ("status","created_at");