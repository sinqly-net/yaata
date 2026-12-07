CREATE TABLE key_value_store_instance (
    id UUID NOT NULL,
    owner_id UUID NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    provider_id VARCHAR(64) NOT NULL,
    display_name VARCHAR(128) NOT NULL,
    store_kind VARCHAR(16) NOT NULL CHECK (store_kind IN ('kv', 'secret')),
    template_id VARCHAR(128),
    settings JSONB NOT NULL,
    encrypted_credential TEXT,
    permissions JSONB NOT NULL,
    paths JSONB NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITHOUT TIME ZONE,
    PRIMARY KEY (id)
);

CREATE INDEX ix_kv_instance_owner_workspace
    ON key_value_store_instance (owner_id, workspace_id);

CREATE TABLE key_value_store_path_selection (
    id UUID NOT NULL,
    instance_id UUID NOT NULL REFERENCES key_value_store_instance (id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    selected_path_id UUID NOT NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITHOUT TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_kv_path_selection_instance_user UNIQUE (instance_id, user_id)
);