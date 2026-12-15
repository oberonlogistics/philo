PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_conversion_sends` (
	`connection_id` integer NOT NULL,
	`lead_id` integer,
	`event_name` text NOT NULL,
	`sent_at` integer,
	`event_id` text,
	`action_source` text,
	`events_received` integer,
	`fbtrace_id` text,
	`http_status` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`connection_id`, `lead_id`, `event_name`),
	FOREIGN KEY (`connection_id`) REFERENCES `conversion_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_conversion_sends`("connection_id", "lead_id", "event_name", "sent_at", "created_at") SELECT "connection_id", "lead_id", "event_name", "sent_at", "created_at" FROM `conversion_sends`;--> statement-breakpoint
DROP TABLE `conversion_sends`;--> statement-breakpoint
ALTER TABLE `__new_conversion_sends` RENAME TO `conversion_sends`;--> statement-breakpoint
PRAGMA foreign_keys=ON;