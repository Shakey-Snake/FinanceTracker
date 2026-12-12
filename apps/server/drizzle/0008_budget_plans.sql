CREATE TABLE `budget_plan_months` (
	`month` text PRIMARY KEY NOT NULL,
	`plan_id` integer NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `budget_plans`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `budget_plans` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `budget_plans_name_unique` ON `budget_plans` (`name`);--> statement-breakpoint
DROP INDEX `budgets_category_id_unique`;--> statement-breakpoint
-- Everything you had becomes the "Standard" plan (id 1), which every month uses by default.
INSERT INTO `budget_plans` (`id`, `name`, `is_default`) VALUES (1, 'Standard', 1);--> statement-breakpoint
ALTER TABLE `budgets` ADD `plan_id` integer NOT NULL DEFAULT 1;--> statement-breakpoint
CREATE UNIQUE INDEX `budgets_plan_category_uq` ON `budgets` (`plan_id`,`category_id`);