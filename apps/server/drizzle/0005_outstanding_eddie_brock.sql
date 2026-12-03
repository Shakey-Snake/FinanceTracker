CREATE TABLE `budget_amounts` (
	`budget_id` integer NOT NULL,
	`from_month` text NOT NULL,
	`amount_cents` integer NOT NULL,
	PRIMARY KEY(`budget_id`, `from_month`),
	FOREIGN KEY (`budget_id`) REFERENCES `budgets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `recurring_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`frequency` text NOT NULL,
	`anchor_date` text NOT NULL,
	`end_date` text,
	`category_id` integer,
	`account_id` integer,
	`match_key` text,
	`is_active` integer DEFAULT true NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `transactions` ADD `transfer_source` text;--> statement-breakpoint
ALTER TABLE `transactions` ADD `transfer_pair_id` integer;--> statement-breakpoint
-- Backfill: every existing budget's current amount applies from its start month.
INSERT INTO `budget_amounts` (`budget_id`, `from_month`, `amount_cents`)
SELECT `id`, `start_month`, `amount_cents` FROM `budgets`;--> statement-breakpoint
-- Transactions already marked as transfers were marked by the user.
UPDATE `transactions` SET `transfer_source` = 'manual' WHERE `is_transfer` = 1;
