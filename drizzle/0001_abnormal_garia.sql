CREATE TABLE `activities` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`scene_id` text,
	`performed_on` text NOT NULL,
	`kind` text NOT NULL,
	`body` text,
	`delta` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`operation_id`) REFERENCES `changes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`scene_id`) REFERENCES `scenes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `activity_day` ON `activities` (`work_id`,`performed_on`);--> statement-breakpoint
CREATE UNIQUE INDEX `activities_work_id_id_unique` ON `activities` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `plan_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`group_id` text,
	`scene_id` text NOT NULL,
	`previous_id` text,
	`work_order` integer,
	`position` integer DEFAULT 0 NOT NULL,
	`closed_at` text,
	`reason` text,
	`snapshot` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`group_id`) REFERENCES `plan_groups`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`scene_id`) REFERENCES `scenes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`scene_id`,`previous_id`) REFERENCES `plan_assignments`(`work_id`,`scene_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_current_assignment` ON `plan_assignments` (`scene_id`) WHERE closed_at IS NULL AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `plan_assignments_work_id_id_unique` ON `plan_assignments` (`work_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `plan_assignments_work_id_scene_id_id_unique` ON `plan_assignments` (`work_id`,`scene_id`,`id`);--> statement-breakpoint
CREATE TABLE `beats` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`number` integer NOT NULL,
	`heading` text,
	`details` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "beat_range" CHECK("beats"."number" BETWEEN 1 AND 15)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `beats_work_id_id_unique` ON `beats` (`work_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `beats_work_id_number_unique` ON `beats` (`work_id`,`number`);--> statement-breakpoint
CREATE TABLE `changes` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`source` text NOT NULL,
	`action` text NOT NULL,
	`before_json` text,
	`after_json` text,
	`undo_of` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`undo_of`) REFERENCES `changes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `work_history` ON `changes` (`work_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `changes_work_id_id_unique` ON `changes` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `chapters` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`title` text,
	`description` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapters_work_id_id_unique` ON `chapters` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `characters` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`name` text NOT NULL,
	`reading` text,
	`aliases` text,
	`role` text,
	`profile` text,
	`memo` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "character_name" CHECK(length(trim("characters"."name"))>0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `characters_work_id_id_unique` ON `characters` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `plan_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`phase_id` text NOT NULL,
	`name` text NOT NULL,
	`start_on` text NOT NULL,
	`end_on` text NOT NULL,
	`finalized_at` text,
	`position` integer DEFAULT 0 NOT NULL,
	`baseline` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`phase_id`) REFERENCES `plan_phases`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "group_period" CHECK("plan_groups"."start_on"<="plan_groups"."end_on")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_groups_work_id_id_unique` ON `plan_groups` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `plan_phases` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`start_on` text,
	`end_on` text,
	`completed_at` text,
	`baseline` text,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "draft_end_from_work" CHECK("plan_phases"."kind"<>'draft' OR "plan_phases"."end_on" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `single_draft` ON `plan_phases` (`work_id`) WHERE kind='draft' AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `plan_phases_work_id_id_unique` ON `plan_phases` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `scene_beats` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`scene_id` text NOT NULL,
	`beat_id` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`scene_id`) REFERENCES `scenes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`beat_id`) REFERENCES `beats`(`work_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scene_beats_scene_id_beat_id_unique` ON `scene_beats` (`scene_id`,`beat_id`);--> statement-breakpoint
CREATE TABLE `scene_characters` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`scene_id` text NOT NULL,
	`character_id` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`scene_id`) REFERENCES `scenes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`character_id`) REFERENCES `characters`(`work_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scene_characters_scene_id_character_id_unique` ON `scene_characters` (`scene_id`,`character_id`);--> statement-breakpoint
CREATE TABLE `scenes` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`chapter_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`title` text,
	`synopsis` text,
	`memo` text,
	`goal` integer,
	`words` integer DEFAULT 0 NOT NULL,
	`prepared` integer DEFAULT false NOT NULL,
	`draft_done` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`chapter_id`) REFERENCES `chapters`(`work_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "scene_counts" CHECK("scenes"."words">=0 AND ("scenes"."goal" IS NULL OR "scenes"."goal">=0))
);
--> statement-breakpoint
CREATE INDEX `scene_order` ON `scenes` (`work_id`,`chapter_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `scenes_work_id_id_unique` ON `scenes` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `scene_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`scene_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`body` text NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`scene_id`) REFERENCES `scenes`(`work_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scene_steps_work_id_id_unique` ON `scene_steps` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `plan_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`work_id` text NOT NULL,
	`phase_id` text NOT NULL,
	`title` text NOT NULL,
	`due_on` text,
	`done_on` text,
	`position` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `works`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_id`,`phase_id`) REFERENCES `plan_phases`(`work_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plan_tasks_work_id_id_unique` ON `plan_tasks` (`work_id`,`id`);--> statement-breakpoint
CREATE TABLE `works` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`deleted_at` text,
	`title` text NOT NULL,
	`stage` text,
	`active` integer DEFAULT false NOT NULL,
	`archived_at` text,
	`memo` text,
	`logline` text,
	`goal` integer,
	`deadline` text,
	`deadline_title` text,
	`draft_target_on` text,
	`draft_completed_on` text,
	`completed_on` text,
	`beats_enabled` integer DEFAULT false NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	CONSTRAINT "title_required" CHECK(length(trim("works"."title"))>0),
	CONSTRAINT "positive_goal" CHECK("works"."goal">0),
	CONSTRAINT "inactive_archive" CHECK("works"."archived_at" IS NULL OR "works"."active"=0)
);
