-- Varias mesas por grupo: cada partida en curso tiene la suya, más una sala de espera para armar la próxima.
ALTER TABLE "poker_tables" DROP CONSTRAINT "uq_poker_tables_group";--> statement-breakpoint
CREATE INDEX "idx_poker_tables_group" ON "poker_tables" USING btree ("group_id","status");--> statement-breakpoint
-- El pozo del tragamonedas pasa al grupo (lo comparten todas sus máquinas), con lo que tenía la mesa.
ALTER TABLE "groups" ADD COLUMN "slot_pot_milli" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "groups" SET "slot_pot_milli" = t."pot" FROM (SELECT "group_id", sum("slot_pot_milli") AS "pot" FROM "poker_tables" GROUP BY "group_id") t WHERE t."group_id" = "groups"."id";--> statement-breakpoint
ALTER TABLE "poker_tables" DROP COLUMN "slot_pot_milli";
