import unittest
from datetime import datetime
from uuid import uuid4
from unittest.mock import AsyncMock, MagicMock

from fastapi import HTTPException
from models.collection import Collection
from models.user import User
from models.workspace import Workspace
from models.workspace_access import WorkspaceAccess
from schemas.workspace import (
    WorkspaceAccessDTO,
    WorkspaceCreateDTO,
    WorkspaceUpdateDTO,
)
from schemas.workspace_access import ShareWorkspaceRequest, WorkspaceAccessRights
from schemas.collection import CollectionCreateDTO, CollectionDTO
from router.collection import create_collection
from router.workspace import (
    create_workspace,
    delete_workspace,
    leave_workspace,
    update_workspace,
    get_workspaces_with_access,
    share_workspace,
    list_workspace_access,
    revoke_workspace_access
)


class TestWorkspaceRouter(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.user = User(
            id=uuid4(),
            email="developer@example.com",
            name="Developer",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

    async def test_create_workspace_success(self):
        db = AsyncMock()
        db.add = MagicMock()
        data = WorkspaceCreateDTO(name="Production APIs")

        mock_access = WorkspaceAccess(
            id=uuid4(),
            user_id=self.user.id,
            workspace_id=uuid4(),
            permissions="write",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        mock_access.workspace = Workspace(
            id=mock_access.workspace_id,
            name="Production APIs",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[
                Collection(
                    id=uuid4(),
                    name="default",
                    workspace_id=mock_access.workspace_id,
                    folders=[],
                    created_at=datetime.now(),
                    updated_at=datetime.now()
                )
            ],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        res_mock = MagicMock()
        res_mock.scalar_one.return_value = mock_access
        db.execute.return_value = res_mock

        result = await create_workspace(data=data, user=self.user, db=db)
        self.assertEqual(result.workspace.name, "Production APIs")
        added_entities = [call.args[0] for call in db.add.call_args_list]
        workspaces = [
            entity for entity in added_entities if isinstance(entity, Workspace)
        ]
        collections = [
            entity for entity in added_entities if isinstance(entity, Collection)
        ]
        self.assertEqual(len(workspaces), 1)
        self.assertEqual(len(collections), 1)
        self.assertEqual(collections[0].name, "default")
        self.assertEqual(collections[0].workspace_id, workspaces[0].id)
        self.assertEqual(
            [collection.name for collection in result.workspace.collections],
            ["default"],
        )

        response = WorkspaceAccessDTO.model_validate(result, from_attributes=True)
        self.assertEqual(response.workspace.collections[0].name, "default")
        self.assertEqual(response.workspace.created_by, self.user.id)
        db.commit.assert_awaited_once()

    async def test_create_workspace_commit_failure_raises(self):
        db = AsyncMock()
        db.add = MagicMock()
        db.commit.side_effect = RuntimeError("database write failed")

        with self.assertRaisesRegex(RuntimeError, "database write failed"):
            await create_workspace(
                data=WorkspaceCreateDTO(name="Production APIs"), user=self.user, db=db
            )

        added_entities = [call.args[0] for call in db.add.call_args_list]
        self.assertEqual(
            sum(isinstance(entity, Collection) for entity in added_entities), 1
        )
        db.execute.assert_not_awaited()

    async def test_create_workspace_empty_name(self):
        db = AsyncMock()
        data = WorkspaceCreateDTO(name="   ")

        with self.assertRaises(HTTPException) as ctx:
            await create_workspace(data=data, user=self.user, db=db)
        self.assertEqual(ctx.exception.status_code, 400)

    async def test_update_workspace_success(self):
        db = AsyncMock()
        ws_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Old Name",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        access = WorkspaceAccess(
            id=uuid4(),
            user_id=self.user.id,
            workspace_id=ws_id,
            permissions="write",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        ws_res = MagicMock()
        ws_res.scalar_one_or_none.return_value = workspace

        access_res = MagicMock()
        access_res.scalar_one_or_none.return_value = access

        db.execute.side_effect = [ws_res, access_res]

        data = WorkspaceUpdateDTO(name="New Staging Workspace")
        result = await update_workspace(workspace_id=ws_id, data=data, user=self.user, db=db)

        self.assertEqual(result.name, "New Staging Workspace")
        db.commit.assert_awaited()

    async def test_update_workspace_forbidden(self):
        db = AsyncMock()
        ws_id = uuid4()
        other_user_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Protected Name",
            created_by=other_user_id,
            creation_user=None,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        access = WorkspaceAccess(
            id=uuid4(),
            user_id=self.user.id,
            workspace_id=ws_id,
            permissions="read",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        ws_res = MagicMock()
        ws_res.scalar_one_or_none.return_value = workspace

        access_res = MagicMock()
        access_res.scalar_one_or_none.return_value = access

        db.execute.side_effect = [ws_res, access_res]

        data = WorkspaceUpdateDTO(name="Unauthorized Edit")
        with self.assertRaises(HTTPException) as ctx:
            await update_workspace(workspace_id=ws_id, data=data, user=self.user, db=db)
        self.assertEqual(ctx.exception.status_code, 403)

    async def test_share_workspace_success(self):
        db = AsyncMock()
        ws_id = uuid4()
        target_user_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Team Workspace",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        target_user = User(
            id=target_user_id,
            email="colleague@example.com",
            name="Colleague",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        db.get.return_value = workspace
        access_res = MagicMock()
        access_res.scalar_one_or_none.return_value = None

        target_user_res = MagicMock()
        target_user_res.scalar_one_or_none.return_value = target_user

        target_access_res = MagicMock()
        target_access_res.scalar_one_or_none.return_value = None

        db.execute.side_effect = [access_res, target_user_res, target_access_res]
        db.add = MagicMock()

        req = ShareWorkspaceRequest(email="colleague@example.com", permissions=WorkspaceAccessRights.WRITE)
        result = await share_workspace(workspace_id=ws_id, req=req, user=self.user, db=db)

        self.assertEqual(result.user.email, "colleague@example.com")
        self.assertEqual(result.permissions, WorkspaceAccessRights.WRITE)
        db.add.assert_called()
        db.commit.assert_awaited()

    async def test_share_workspace_self_forbidden(self):
        db = AsyncMock()
        ws_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Personal Workspace",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        db.get.return_value = workspace

        access_res = MagicMock()
        access_res.scalar_one_or_none.return_value = None

        target_user_res = MagicMock()
        target_user_res.scalar_one_or_none.return_value = self.user

        db.execute.side_effect = [access_res, target_user_res]

        req = ShareWorkspaceRequest(email="developer@example.com")
        with self.assertRaises(HTTPException) as ctx:
            await share_workspace(workspace_id=ws_id, req=req, user=self.user, db=db)
        self.assertEqual(ctx.exception.status_code, 400)

    async def test_list_workspace_access(self):
        db = AsyncMock()
        ws_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Shared Workspace",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        db.get.return_value = workspace

        access_check_res = MagicMock()
        access_check_res.scalar_one_or_none.return_value = None

        mock_item = WorkspaceAccess(
            id=uuid4(),
            user_id=self.user.id,
            workspace_id=ws_id,
            permissions="write",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        mock_item.user = self.user

        access_list_res = MagicMock()
        access_list_res.scalars.return_value.all.return_value = [mock_item]

        db.execute.side_effect = [access_check_res, access_list_res]

        result = await list_workspace_access(workspace_id=ws_id, user=self.user, db=db)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].user.email, "developer@example.com")

    async def test_revoke_workspace_access_success(self):
        db = AsyncMock()
        ws_id = uuid4()
        target_user_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Shared Workspace",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        db.get.return_value = workspace

        user_access_res = MagicMock()
        user_access_res.scalar_one_or_none.return_value = None

        target_access = WorkspaceAccess(
            id=uuid4(),
            user_id=target_user_id,
            workspace_id=ws_id,
            permissions="read",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        target_access_res = MagicMock()
        target_access_res.scalar_one_or_none.return_value = target_access

        db.execute.side_effect = [user_access_res, target_access_res]

        result = await revoke_workspace_access(workspace_id=ws_id, user_id=target_user_id, user=self.user, db=db)
        self.assertEqual(result["message"], "Access revoked successfully")
        db.delete.assert_called_with(target_access)
        db.commit.assert_awaited()

    async def test_revoke_workspace_access_cannot_revoke_owner(self):
        db = AsyncMock()
        ws_id = uuid4()
        workspace = Workspace(
            id=ws_id,
            name="Shared Workspace",
            created_by=self.user.id,
            creation_user=self.user,
            collections=[],
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        db.get.return_value = workspace

        user_access_res = MagicMock()
        user_access_res.scalar_one_or_none.return_value = None
        db.execute.return_value = user_access_res

        with self.assertRaises(HTTPException) as ctx:
            await revoke_workspace_access(workspace_id=ws_id, user_id=self.user.id, user=self.user, db=db)
        self.assertEqual(ctx.exception.status_code, 400)

    async def test_creator_can_delete_workspace(self):
        db = AsyncMock()
        workspace_id = uuid4()
        db.get.return_value = Workspace(id=workspace_id, created_by=self.user.id)
        access_result = MagicMock()
        access_result.scalar_one_or_none.return_value = None
        db.execute.return_value = access_result

        result = await delete_workspace(workspace_id, self.user, db)

        self.assertEqual(result["message"], "Workspace deleted successfully")
        self.assertEqual(db.execute.await_count, 2)
        db.commit.assert_awaited_once()

    async def test_admin_can_delete_workspace(self):
        db = AsyncMock()
        workspace_id = uuid4()
        db.get.return_value = Workspace(id=workspace_id, created_by=uuid4())
        access_result = MagicMock()
        access_result.scalar_one_or_none.return_value = WorkspaceAccess(permissions="admin")
        db.execute.return_value = access_result

        result = await delete_workspace(workspace_id, self.user, db)

        self.assertEqual(result["message"], "Workspace deleted successfully")
        db.commit.assert_awaited_once()

    async def test_read_or_write_member_cannot_delete_workspace(self):
        db = AsyncMock()
        workspace_id = uuid4()
        db.get.return_value = Workspace(id=workspace_id, created_by=uuid4())
        access_result = MagicMock()
        access_result.scalar_one_or_none.return_value = WorkspaceAccess(permissions="write")
        db.execute.return_value = access_result

        with self.assertRaises(HTTPException) as error:
            await delete_workspace(workspace_id, self.user, db)

        self.assertEqual(error.exception.status_code, 403)
        db.commit.assert_not_awaited()

    async def test_read_or_write_member_can_leave_and_locks_are_cleared(self):
        db = AsyncMock()
        workspace_id = uuid4()
        db.get.return_value = Workspace(id=workspace_id, created_by=uuid4())
        access = WorkspaceAccess(permissions="read")
        access_result = MagicMock()
        access_result.scalar_one_or_none.return_value = access
        db.execute.return_value = access_result

        result = await leave_workspace(workspace_id, self.user, db)

        self.assertEqual(result["message"], "Workspace left successfully")
        self.assertEqual(db.execute.await_count, 2)
        db.delete.assert_awaited_once_with(access)
        db.commit.assert_awaited_once()

    async def test_creator_cannot_leave_workspace(self):
        db = AsyncMock()
        workspace_id = uuid4()
        db.get.return_value = Workspace(id=workspace_id, created_by=self.user.id)

        with self.assertRaises(HTTPException) as error:
            await leave_workspace(workspace_id, self.user, db)

        self.assertEqual(error.exception.status_code, 400)
        db.execute.assert_not_awaited()
        db.commit.assert_not_awaited()

    async def test_admin_cannot_leave_workspace(self):
        db = AsyncMock()
        workspace_id = uuid4()
        db.get.return_value = Workspace(id=workspace_id, created_by=uuid4())
        access_result = MagicMock()
        access_result.scalar_one_or_none.return_value = WorkspaceAccess(permissions="admin")
        db.execute.return_value = access_result

        with self.assertRaises(HTTPException) as error:
            await leave_workspace(workspace_id, self.user, db)

        self.assertEqual(error.exception.status_code, 403)
        db.commit.assert_not_awaited()


class TestCollectionCreation(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.user = User(id=uuid4(), email="test@example.com", name="Test")
        self.workspace_id = uuid4()
        self.db = AsyncMock()
        self.db.add = MagicMock()

    async def test_create_collection_for_owner(self):
        self.db.get.return_value = Workspace(id=self.workspace_id, created_by=self.user.id)
        collection = await create_collection(
            CollectionCreateDTO(name="  APIs  ", workspace_id=self.workspace_id), self.user, self.db
        )
        self.assertEqual(collection.name, "APIs")
        self.assertEqual(collection.workspace_id, self.workspace_id)
        self.assertEqual(CollectionDTO.model_validate(collection, from_attributes=True).folders, [])
        self.db.add.assert_called_once_with(collection)
        self.db.commit.assert_awaited_once()

    async def test_rejects_empty_name(self):
        with self.assertRaises(HTTPException) as error:
            await create_collection(CollectionCreateDTO(name="  ", workspace_id=self.workspace_id), self.user, self.db)
        self.assertEqual(error.exception.status_code, 400)
        self.db.commit.assert_not_awaited()

    async def test_rejects_read_only_access(self):
        self.db.get.return_value = Workspace(id=self.workspace_id, created_by=uuid4())
        access_result = MagicMock()
        access_result.scalar_one_or_none.return_value = WorkspaceAccess(permissions="read")
        self.db.execute.return_value = access_result
        with self.assertRaises(HTTPException) as error:
            await create_collection(CollectionCreateDTO(name="API", workspace_id=self.workspace_id), self.user, self.db)
        self.assertEqual(error.exception.status_code, 403)
        self.db.commit.assert_not_awaited()

    async def test_allows_workspace_write_and_admin_access(self):
        for permission in ("write", "admin"):
            with self.subTest(permission=permission):
                db = AsyncMock()
                db.add = MagicMock()
                db.get.return_value = Workspace(id=self.workspace_id, created_by=uuid4())
                result = MagicMock()
                result.scalar_one_or_none.return_value = WorkspaceAccess(permissions=permission)
                db.execute.return_value = result
                collection = await create_collection(
                    CollectionCreateDTO(name="API", workspace_id=self.workspace_id), self.user, db
                )
                self.assertEqual(collection.workspace_id, self.workspace_id)
                db.commit.assert_awaited_once()

    async def test_rejects_missing_workspace(self):
        self.db.get.return_value = None
        with self.assertRaises(HTTPException) as error:
            await create_collection(CollectionCreateDTO(name="API", workspace_id=self.workspace_id), self.user, self.db)
        self.assertEqual(error.exception.status_code, 404)
        self.db.commit.assert_not_awaited()


if __name__ == '__main__':
    unittest.main()
