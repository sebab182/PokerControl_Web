CREATE TABLE "slot_spins" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "slot_spins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"table_id" text NOT NULL,
	"session_id" text NOT NULL,
	"player_id" text NOT NULL,
	"spin_no" integer NOT NULL,
	"bet" integer NOT NULL,
	"free" boolean DEFAULT false NOT NULL,
	"reels" jsonb NOT NULL,
	"hand" text,
	"joker_as" text,
	"net" integer NOT NULL,
	"pot_won" integer DEFAULT 0 NOT NULL,
	"free_left" integer DEFAULT 0 NOT NULL,
	"deltas" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_slot_spins_session_no" UNIQUE("session_id","spin_no"),
	CONSTRAINT "ck_slot_spins_bet" CHECK ("slot_spins"."bet" >= 1),
	CONSTRAINT "ck_slot_spins_free_left" CHECK ("slot_spins"."free_left" >= 0)
);
--> statement-breakpoint
ALTER TABLE "poker_tables" DROP CONSTRAINT "ck_poker_tables_game";--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "ck_sessions_game";--> statement-breakpoint
ALTER TABLE "poker_tables" ADD COLUMN "slot_min_bet" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "poker_tables" ADD COLUMN "slot_max_bet" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "poker_tables" ADD COLUMN "slot_pot_milli" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "slot_spins" ADD CONSTRAINT "slot_spins_table_id_poker_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."poker_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slot_spins" ADD CONSTRAINT "slot_spins_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_slot_spins_table" ON "slot_spins" USING btree ("table_id","id");--> statement-breakpoint
CREATE INDEX "idx_slot_spins_session_player" ON "slot_spins" USING btree ("session_id","player_id","id");--> statement-breakpoint
ALTER TABLE "poker_tables" ADD CONSTRAINT "ck_poker_tables_slot_bets" CHECK ("poker_tables"."slot_min_bet" >= 1 and "poker_tables"."slot_max_bet" >= "poker_tables"."slot_min_bet");--> statement-breakpoint
ALTER TABLE "poker_tables" ADD CONSTRAINT "ck_poker_tables_game" CHECK ("poker_tables"."game" in ('holdem', 'blackjack', 'roulette', 'slots'));--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "ck_sessions_game" CHECK ("sessions"."game" in ('poker', 'blackjack', 'roulette', 'slots'));