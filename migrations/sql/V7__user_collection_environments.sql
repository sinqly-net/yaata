CREATE TABLE collection_environment (
    id UUID NOT NULL,
    collection_id UUID NOT NULL REFERENCES collection (id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    name VARCHAR NOT NULL,
    variables JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITHOUT TIME ZONE,
    PRIMARY KEY (id),
    UNIQUE (collection_id, user_id, name)
);

INSERT INTO collection_environment (id, collection_id, user_id, name, variables, created_at, updated_at)
SELECT (environment->>'id')::uuid,
       collection.id,
       workspace.created_by,
       environment->>'name',
       COALESCE(environment->'variables', '{}'::jsonb),
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP
FROM collection
JOIN workspace ON workspace.id = collection.workspace_id
CROSS JOIN LATERAL jsonb_array_elements(collection.environments) AS environments(environment);

ALTER TABLE collection DROP COLUMN environments;