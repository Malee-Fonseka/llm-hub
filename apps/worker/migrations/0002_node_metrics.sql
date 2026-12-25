CREATE TABLE `node_metrics` (
	`at` integer PRIMARY KEY NOT NULL,
	`gpu_util_pct` integer,
	`vram_used_mb` integer,
	`vram_total_mb` integer,
	`temp_c` integer,
	`power_w` integer,
	`loaded_models` text NOT NULL
);
