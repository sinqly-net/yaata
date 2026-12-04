ALTER TABLE folder
    ADD COLUMN sort_order INTEGER;

ALTER TABLE request
    ADD COLUMN sort_order INTEGER;