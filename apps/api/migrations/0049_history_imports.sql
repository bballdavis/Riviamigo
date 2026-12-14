-- History imports (issue #156): history Riviamigo did not collect itself,
-- brought in from Home Assistant or a documented CSV/JSON file.
--
-- Imported rows live in timeseries.telemetry so every chart and rollup shows
-- them. `import_id` keeps them apart from collected rows: NULL means
-- Riviamigo collected the row, a value names the import that wrote it. The
-- column is nullable with no default, so adding it does not rewrite the
-- hypertable. Undo deletes by (vehicle_id, ts) range and import_id, which the
-- existing unique (vehicle_id, ts) index serves, so no new index is needed.
-- Native ingestion replaces an imported row it writes into (see
-- ingestion::worker::write_telemetry), so a row is never part imported.

ALTER TABLE timeseries.telemetry
    ADD COLUMN IF NOT EXISTS import_id uuid;

CREATE TABLE riviamigo.history_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    vehicle_id uuid NOT NULL REFERENCES riviamigo.vehicles(id) ON DELETE CASCADE,
    created_by uuid REFERENCES riviamigo.users(id) ON DELETE SET NULL,
    source text NOT NULL,
    -- Home Assistant host or file name. Never a token or a full URL with
    -- credentials.
    source_label text NOT NULL,
    mode text NOT NULL,
    metrics text[] NOT NULL,
    options jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'running' NOT NULL,
    phase text,
    progress_done integer DEFAULT 0 NOT NULL,
    progress_total integer DEFAULT 0 NOT NULL,
    samples_read bigint DEFAULT 0 NOT NULL,
    rows_written bigint DEFAULT 0 NOT NULL,
    samples_skipped bigint DEFAULT 0 NOT NULL,
    metric_counts jsonb DEFAULT '{}'::jsonb NOT NULL,
    -- The time range this import may have written. Each insert batch widens
    -- it in the same transaction that writes the rows, so undo always covers
    -- every committed row, even after a crash.
    range_start timestamp with time zone,
    range_end timestamp with time zone,
    -- The rollups over range_start..range_end still need refreshing: set with
    -- every write or undo, cleared once a refresh finishes. An interrupted
    -- import keeps it, and the refresh is retried after it stops.
    rollups_pending boolean DEFAULT false NOT NULL,
    -- Bumped every time rollups_pending is set. A retried refresh clears the
    -- mark only if no write or undo happened while it ran.
    rollups_generation bigint DEFAULT 0 NOT NULL,
    -- A process that is retrying the refresh holds this lease (renewed while
    -- it works), so only one refreshes an import at a time. An expired lease
    -- belongs to a process that died.
    rollups_claimed_until timestamp with time zone,
    error text,
    cancel_requested boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    undone_at timestamp with time zone,
    CONSTRAINT history_imports_source_check
        CHECK (source = ANY (ARRAY['home_assistant'::text, 'file'::text])),
    CONSTRAINT history_imports_mode_check
        CHECK (mode = ANY (ARRAY['before_native'::text, 'fill_gaps'::text])),
    CONSTRAINT history_imports_status_check
        CHECK (status = ANY (ARRAY[
            'running'::text, 'completed'::text, 'failed'::text, 'cancelled'::text,
            'undoing'::text, 'undone'::text
        ])),
    CONSTRAINT history_imports_progress_check
        CHECK (progress_done >= 0 AND progress_total >= 0)
);

CREATE INDEX idx_history_imports_vehicle_created
    ON riviamigo.history_imports (vehicle_id, created_at DESC);

-- One import or undo at a time per vehicle.
CREATE UNIQUE INDEX history_imports_one_active_per_vehicle
    ON riviamigo.history_imports (vehicle_id)
    WHERE status = ANY (ARRAY['running'::text, 'undoing'::text]);
