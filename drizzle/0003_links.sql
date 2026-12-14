CREATE TABLE "links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"keyword" text NOT NULL,
	"url" text NOT NULL,
	"url_normalized" text NOT NULL,
	"title" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"click_count" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "links_keyword_unique" UNIQUE("keyword"),
	CONSTRAINT "links_keyword_format" CHECK ("links"."keyword" ~ '^[A-Za-z0-9_-]{1,100}$'),
	CONSTRAINT "links_url_length" CHECK (char_length("links"."url") BETWEEN 1 AND 2048),
	CONSTRAINT "links_url_scheme" CHECK ("links"."url" ~* '^https?://'),
	CONSTRAINT "links_title_length" CHECK ("links"."title" IS NULL OR char_length("links"."title") <= 1000),
	CONSTRAINT "links_click_count_nonnegative" CHECK ("links"."click_count" >= 0),
	CONSTRAINT "links_updated_after_created" CHECK ("links"."updated_at" >= "links"."created_at")
);
--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "links_url_normalized_idx" ON "links" USING hash ("url_normalized");--> statement-breakpoint
CREATE INDEX "links_created_at_idx" ON "links" USING btree ("created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "links_click_count_idx" ON "links" USING btree ("click_count" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "links_created_by_idx" ON "links" USING btree ("created_by");