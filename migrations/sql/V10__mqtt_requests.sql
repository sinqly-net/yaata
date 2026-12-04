ALTER TABLE request
    ADD COLUMN mqtt_config JSONB;

ALTER TABLE request
    DROP CONSTRAINT request_request_type_check;

ALTER TABLE request
    ADD CONSTRAINT request_request_type_check
        CHECK (request_type IN ('http', 'websocket', 'kafka', 'mqtt'));