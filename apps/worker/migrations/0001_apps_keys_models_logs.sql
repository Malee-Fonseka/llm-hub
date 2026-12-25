CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`app_id` text NOT NULL,
	`name` text NOT NULL,
	`key_id` text NOT NULL,
	`secret_hmac` text NOT NULL,
	`last4` text NOT NULL,
	`allowed_models` text,
	`rpm_limit` integer DEFAULT 20 NOT NULL,
	`monthly_token_quota` integer,
	`expires_at` integer,
	`revoked_at` integer,
	`last_used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_key_id_unique` ON `api_keys` (`key_id`);--> statement-breakpoint
CREATE INDEX `api_keys_app_id_idx` ON `api_keys` (`app_id`);--> statement-breakpoint
CREATE TABLE `applications` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `applications_name_unique` ON `applications` (`name`);--> statement-breakpoint
CREATE TABLE `key_usage_monthly` (
	`api_key_id` text NOT NULL,
	`month` text NOT NULL,
	`requests` integer NOT NULL,
	`tokens` integer NOT NULL,
	PRIMARY KEY(`api_key_id`, `month`),
	FOREIGN KEY (`api_key_id`) REFERENCES `api_keys`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `model_aliases` (
	`alias` text PRIMARY KEY NOT NULL,
	`model_name` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`model_name`) REFERENCES `models`(`name`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `models` (
	`name` text PRIMARY KEY NOT NULL,
	`installed` integer NOT NULL,
	`exposed` integer DEFAULT false NOT NULL,
	`display_name` text,
	`family` text,
	`parameter_size` text,
	`quantization` text,
	`size_bytes` integer,
	`context_length` integer DEFAULT 4096 NOT NULL,
	`max_output_tokens` integer DEFAULT 1024 NOT NULL,
	`default_params` text DEFAULT '{}' NOT NULL,
	`system_prompt` text,
	`capabilities` text,
	`last_seen_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `request_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`source` text NOT NULL,
	`app_id` text,
	`api_key_id` text,
	`requested_model` text NOT NULL,
	`model` text,
	`stream` integer NOT NULL,
	`status` text NOT NULL,
	`error_code` text,
	`http_status` integer NOT NULL,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`queue_ms` integer,
	`ttft_ms` integer,
	`total_ms` integer,
	`load_ms` integer,
	`eval_ms` integer,
	`tokens_per_sec` real
);
--> statement-breakpoint
CREATE INDEX `request_logs_at_idx` ON `request_logs` (`at`);--> statement-breakpoint
CREATE INDEX `request_logs_app_id_at_idx` ON `request_logs` (`app_id`,`at`);--> statement-breakpoint
CREATE INDEX `request_logs_model_at_idx` ON `request_logs` (`model`,`at`);--> statement-breakpoint
CREATE INDEX `request_logs_status_at_idx` ON `request_logs` (`status`,`at`);