CREATE TABLE workspace_edit_lock (
    id UUID PRIMARY KEY,
    workspace_id UUID NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    resource_type VARCHAR(16) NOT NULL CHECK (resource_type IN ('request', 'folder', 'collection')),
    resource_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    connection_id UUID NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP,
    UNIQUE (resource_type, resource_id)
);

CREATE INDEX ix_workspace_edit_lock_workspace ON workspace_edit_lock(workspace_id, expires_at);

CREATE TABLE workspace_revision (
    workspace_id UUID PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
    revision BIGINT NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION get_workspace_id_for_folder(folder_key UUID)
RETURNS UUID
LANGUAGE SQL
STABLE
AS $$
    WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, collection_id
        FROM folder
        WHERE id = folder_key
        UNION ALL
        SELECT parent.id, parent.parent_id, parent.collection_id
        FROM folder parent
        JOIN ancestors child ON parent.id = child.parent_id
    )
    SELECT collection.workspace_id
    FROM ancestors
    JOIN collection ON collection.id = ancestors.collection_id
    LIMIT 1
$$;

CREATE OR REPLACE FUNCTION increment_workspace_revision(workspace_key UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    IF workspace_key IS NOT NULL AND EXISTS (SELECT 1 FROM workspace WHERE id = workspace_key) THEN
        INSERT INTO workspace_revision (workspace_id, revision)
        VALUES (workspace_key, 1)
        ON CONFLICT (workspace_id)
        DO UPDATE SET revision = workspace_revision.revision + 1;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION track_collection_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM increment_workspace_revision(OLD.workspace_id);
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
        PERFORM increment_workspace_revision(OLD.workspace_id);
    END IF;
    PERFORM increment_workspace_revision(NEW.workspace_id);
    RETURN NEW;
END;
$$;

CREATE TRIGGER collection_revision_trigger
AFTER INSERT OR UPDATE OR DELETE ON collection
FOR EACH ROW EXECUTE FUNCTION track_collection_revision();

CREATE OR REPLACE FUNCTION track_folder_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    old_workspace UUID;
    new_workspace UUID;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        old_workspace := CASE
            WHEN OLD.collection_id IS NOT NULL THEN (SELECT workspace_id FROM collection WHERE id = OLD.collection_id)
            ELSE get_workspace_id_for_folder(OLD.parent_id)
        END;
        PERFORM increment_workspace_revision(old_workspace);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        new_workspace := CASE
            WHEN NEW.collection_id IS NOT NULL THEN (SELECT workspace_id FROM collection WHERE id = NEW.collection_id)
            ELSE get_workspace_id_for_folder(NEW.parent_id)
        END;
        IF new_workspace IS DISTINCT FROM old_workspace THEN
            PERFORM increment_workspace_revision(new_workspace);
        ELSIF TG_OP = 'INSERT' THEN
            PERFORM increment_workspace_revision(new_workspace);
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER folder_revision_trigger
BEFORE INSERT OR UPDATE OR DELETE ON folder
FOR EACH ROW EXECUTE FUNCTION track_folder_revision();

CREATE OR REPLACE FUNCTION track_request_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    old_workspace UUID;
    new_workspace UUID;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        old_workspace := get_workspace_id_for_folder(OLD.folder_id);
        PERFORM increment_workspace_revision(old_workspace);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        new_workspace := get_workspace_id_for_folder(NEW.folder_id);
        IF new_workspace IS DISTINCT FROM old_workspace THEN
            PERFORM increment_workspace_revision(new_workspace);
        ELSIF TG_OP = 'INSERT' THEN
            PERFORM increment_workspace_revision(new_workspace);
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER request_revision_trigger
BEFORE INSERT OR UPDATE OR DELETE ON request
FOR EACH ROW EXECUTE FUNCTION track_request_revision();