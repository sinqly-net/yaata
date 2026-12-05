ALTER TABLE collection
    DROP CONSTRAINT collection_workspace_id_fkey,
    ADD CONSTRAINT collection_workspace_id_fkey
        FOREIGN KEY (workspace_id) REFERENCES workspace (id) ON DELETE CASCADE;

ALTER TABLE workspaceaccess
    DROP CONSTRAINT workspaceaccess_workspace_id_fkey,
    ADD CONSTRAINT workspaceaccess_workspace_id_fkey
        FOREIGN KEY (workspace_id) REFERENCES workspace (id) ON DELETE CASCADE;

ALTER TABLE folder
    DROP CONSTRAINT folder_parent_id_fkey,
    ADD CONSTRAINT folder_parent_id_fkey
        FOREIGN KEY (parent_id) REFERENCES folder (id) ON DELETE CASCADE;

ALTER TABLE folder
    DROP CONSTRAINT folder_collection_id_fkey,
    ADD CONSTRAINT folder_collection_id_fkey
        FOREIGN KEY (collection_id) REFERENCES collection (id) ON DELETE CASCADE;

ALTER TABLE request
    DROP CONSTRAINT request_folder_id_fkey,
    ADD CONSTRAINT request_folder_id_fkey
        FOREIGN KEY (folder_id) REFERENCES folder (id) ON DELETE CASCADE;

ALTER TABLE request_history
    DROP CONSTRAINT request_history_request_id_fkey,
    ADD CONSTRAINT request_history_request_id_fkey
        FOREIGN KEY (request_id) REFERENCES request (id) ON DELETE CASCADE;