-- Sign-in moved to the user registry (<name>-users.db): the PIN and sessions no longer live here.
DROP TABLE `sessions`;--> statement-breakpoint
DELETE FROM `settings` WHERE `key` LIKE 'auth.%';
