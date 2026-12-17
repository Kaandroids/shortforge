CREATE TABLE "click_daily" (
	"link_id" bigint NOT NULL,
	"day" date NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "click_daily_link_id_day_pk" PRIMARY KEY("link_id","day"),
	CONSTRAINT "click_daily_count_positive" CHECK ("click_daily"."count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "click_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "click_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"link_id" bigint NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"country" char(2),
	"referrer_host" text,
	"browser" text,
	"os" text,
	"device" text,
	CONSTRAINT "click_events_country_format" CHECK ("click_events"."country" IS NULL OR "click_events"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "click_events_referrer_host_format" CHECK ("click_events"."referrer_host" IS NULL OR (char_length("click_events"."referrer_host") BETWEEN 1 AND 253 AND "click_events"."referrer_host" = lower("click_events"."referrer_host"))),
	CONSTRAINT "click_events_browser_length" CHECK ("click_events"."browser" IS NULL OR char_length("click_events"."browser") BETWEEN 1 AND 64),
	CONSTRAINT "click_events_os_length" CHECK ("click_events"."os" IS NULL OR char_length("click_events"."os") BETWEEN 1 AND 64),
	CONSTRAINT "click_events_device_value" CHECK ("click_events"."device" IS NULL OR "click_events"."device" IN ('desktop', 'mobile', 'tablet', 'bot', 'other'))
);
--> statement-breakpoint
ALTER TABLE "click_daily" ADD CONSTRAINT "click_daily_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "click_events" ADD CONSTRAINT "click_events_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "click_daily_day_idx" ON "click_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "click_events_link_occurred_idx" ON "click_events" USING btree ("link_id","occurred_at");--> statement-breakpoint
CREATE INDEX "click_events_occurred_at_idx" ON "click_events" USING btree ("occurred_at");