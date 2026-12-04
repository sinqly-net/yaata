ALTER TABLE collection
    ADD COLUMN environments JSONB NOT NULL DEFAULT '[]'::jsonb;