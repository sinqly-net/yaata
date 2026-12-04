ALTER TABLE request
    ADD COLUMN request_type VARCHAR NOT NULL DEFAULT 'http';

ALTER TABLE request
    ADD CONSTRAINT request_request_type_check
        CHECK (request_type IN ('http', 'websocket'));