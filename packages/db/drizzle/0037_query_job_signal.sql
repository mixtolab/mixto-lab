CREATE TABLE "query_job_signal" (
	"family" text PRIMARY KEY NOT NULL,
	"members" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"granted" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"last_granted" boolean DEFAULT false NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	"renewed_at" timestamp with time zone,
	CONSTRAINT "query_job_signal_family_check" CHECK ("query_job_signal"."family" in ('whole', 'async'))
);
