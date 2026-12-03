import unittest
import uuid
from unittest.mock import AsyncMock, MagicMock

from fastapi import HTTPException

from models.collection import Collection
from models.folder import Folder
from models.workspace import Workspace
from models.workspace_access import WorkspaceAccess
from schemas.workspace_access import WorkspaceAccessRights
from utils.workspace_permissions import (
    get_collection_id_for_folder,
    require_collection_access,
    require_folder_access,
)


class TestWorkspacePermissions(unittest.IsolatedAsyncioTestCase):
    async def test_owner_can_write_without_membership_lookup(self):
        user_id = uuid.uuid4()
        workspace_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        db = AsyncMock()
        db.get.side_effect = lambda model, entity_id: {
            Collection: Collection(id=collection_id, workspace_id=workspace_id),
            Workspace: Workspace(id=workspace_id, created_by=user_id, name="Owner workspace"),
        }.get(model)

        await require_collection_access(collection_id, user_id, db, write=True)

        db.execute.assert_not_awaited()

    async def test_read_member_can_read_but_cannot_write(self):
        user_id = uuid.uuid4()
        workspace_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        db = AsyncMock()
        db.get.side_effect = lambda model, entity_id: {
            Collection: Collection(id=collection_id, workspace_id=workspace_id),
            Workspace: Workspace(id=workspace_id, created_by=uuid.uuid4(), name="Shared workspace"),
        }.get(model)
        result = MagicMock()
        result.scalar_one_or_none.return_value = WorkspaceAccess(
            permissions=WorkspaceAccessRights.READ.value
        )
        db.execute.return_value = result

        await require_collection_access(collection_id, user_id, db)
        with self.assertRaises(HTTPException) as error:
            await require_collection_access(collection_id, user_id, db, write=True)

        self.assertEqual(error.exception.status_code, 403)

    async def test_write_member_can_write(self):
        user_id = uuid.uuid4()
        workspace_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        db = AsyncMock()
        db.get.side_effect = lambda model, entity_id: {
            Collection: Collection(id=collection_id, workspace_id=workspace_id),
            Workspace: Workspace(id=workspace_id, created_by=uuid.uuid4(), name="Shared workspace"),
        }.get(model)
        result = MagicMock()
        result.scalar_one_or_none.return_value = WorkspaceAccess(
            permissions=WorkspaceAccessRights.WRITE.value
        )
        db.execute.return_value = result

        await require_collection_access(collection_id, user_id, db, write=True)

    async def test_nested_folder_uses_ancestor_collection(self):
        user_id = uuid.uuid4()
        child_id = uuid.uuid4()
        root_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        workspace_id = uuid.uuid4()
        child = Folder(id=child_id, name="child", parent_id=root_id)
        root = Folder(id=root_id, name="root", collection_id=collection_id)
        collection = Collection(id=collection_id, workspace_id=workspace_id)
        workspace = Workspace(id=workspace_id, created_by=user_id, name="Owner workspace")
        db = AsyncMock()
        db.get.side_effect = lambda model, entity_id: {
            (Folder, child_id): child,
            (Folder, root_id): root,
            (Collection, collection_id): collection,
            (Workspace, workspace_id): workspace,
        }.get((model, entity_id))

        self.assertEqual(await get_collection_id_for_folder(child_id, db), collection_id)
        await require_folder_access(child_id, user_id, db, write=True)

    async def test_cyclic_folder_hierarchy_is_rejected(self):
        first_id = uuid.uuid4()
        second_id = uuid.uuid4()
        first = Folder(id=first_id, name="first", parent_id=second_id)
        second = Folder(id=second_id, name="second", parent_id=first_id)
        db = AsyncMock()
        db.get.side_effect = lambda model, entity_id: {
            first_id: first,
            second_id: second,
        }.get(entity_id)

        with self.assertRaises(HTTPException) as error:
            await get_collection_id_for_folder(first_id, db)

        self.assertEqual(error.exception.status_code, 400)
        db.execute.assert_not_awaited()