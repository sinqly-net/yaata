ALTER TABLE folder
    ADD COLUMN openapi_url VARCHAR,
    ADD COLUMN openapi_source_url VARCHAR,
    ADD COLUMN openapi_tag VARCHAR;

ALTER TABLE request
    ADD COLUMN openapi_key VARCHAR;

CREATE INDEX ix_request_openapi_key ON request (openapi_key);