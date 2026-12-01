CREATE TABLE `players` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `queue_tickets` (
  `id` text PRIMARY KEY NOT NULL,
  `player` text NOT NULL,
  `mode` text NOT NULL,
  `state` text NOT NULL,
  `joined` integer NOT NULL,
  `seen` integer NOT NULL,
  `match_id` text,
  `team` text,
  `assigned` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `queue_active_player` ON `queue_tickets` (`player`) WHERE state IN ('waiting','matched');
--> statement-breakpoint
CREATE INDEX `queue_order` ON `queue_tickets` (`mode`,`state`,`joined`);
--> statement-breakpoint
CREATE UNIQUE INDEX `queue_seat` ON `queue_tickets` (`match_id`,`team`);
--> statement-breakpoint
CREATE TABLE `duel_results` (
  `match_id` text NOT NULL,
  `round` integer NOT NULL,
  `red` text NOT NULL,
  `blue` text NOT NULL,
  `winner` text NOT NULL,
  PRIMARY KEY (`match_id`, `round`)
);
