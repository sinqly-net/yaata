import unittest
import uuid
from datetime import datetime
from unittest.mock import AsyncMock, patch, MagicMock, call

from fastapi import HTTPException
from models.folder import Folder
from models.request import Request
from models.user import User
from schemas.folder import FolderCreateDTO, FolderUpdateDTO
from schemas.methode import HttpMethod
from schemas.request import RequestCreateDTO, RequestUpdateDTO
from router.folder import create_folder, update_folder, delete_folder, dissolve_folder
from router.request import create_request, update_request, duplicate_request, delete_request, get_request


class TestFolderAndRequestCRUD(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.permission_patches = [
            patch("router.folder.require_folder_access", new_callable=AsyncMock),
            patch("router.folder.require_collection_access", new_callable=AsyncMock),
            patch("router.request.require_folder_access", new_callable=AsyncMock),
            patch("router.folder.get_collection_id_for_folder", new_callable=AsyncMock, return_value=uuid.uuid4()),
            patch("router.request.get_collection_id_for_folder", new_callable=AsyncMock, return_value=uuid.uuid4()),
            patch("router.folder.ensure_resource_unlocked", new_callable=AsyncMock),
            patch("router.request.ensure_resource_unlocked", new_callable=AsyncMock),
            patch("router.folder._ensure_folder_tree_unlocked", new_callable=AsyncMock),
        ]
        self.permissions = [
            permission_patch.start()
            for permission_patch in self.permission_patches
        ]
        self.user = User(
            id=uuid.uuid4(),
            email="test@example.com",
            name="Test User",
            created_at=datetime.now(),
            updated_at=datetime.now()
        )
        self.mock_db = AsyncMock()
        self.mock_db.add = MagicMock()
        self.mock_db.delete = AsyncMock()

    async def asyncTearDown(self):
        for permission_patch in self.permission_patches:
            permission_patch.stop()

    async def test_create_folder(self):
        dto = FolderCreateDTO(name="New Folder", collection_id=uuid.uuid4())
        self.mock_db.get.return_value = MagicMock()
        mock_result = MagicMock()
        mock_result.scalar_one.return_value = Folder(
            id=uuid.uuid4(),
            name="New Folder",
            created_at=datetime.now()
        )
        self.mock_db.execute.return_value = mock_result

        result = await create_folder(dto, self.user, self.mock_db)
        self.assertEqual(result.name, "New Folder")
        self.mock_db.add.assert_called_once()
        self.mock_db.commit.assert_called_once()

    async def test_update_folder(self):
        folder_id = uuid.uuid4()
        folder = Folder(id=folder_id, name="Old Name", created_at=datetime.now())
        self.mock_db.get.return_value = folder

        dto = FolderUpdateDTO(name="Renamed Folder")
        result = await update_folder(folder_id, dto, self.user, self.mock_db)
        self.assertEqual(result.name, "Renamed Folder")
        self.mock_db.commit.assert_called_once()

    async def test_update_folder_denies_user_without_workspace_access(self):
        folder_id = uuid.uuid4()
        folder = Folder(id=folder_id, name="Old Name", created_at=datetime.now())
        self.mock_db.get.return_value = folder
        self.permissions[0].side_effect = HTTPException(status_code=403)

        with self.assertRaises(HTTPException) as error:
            await update_folder(
                folder_id,
                FolderUpdateDTO(name="Renamed Folder"),
                self.user,
                self.mock_db,
            )

        self.assertEqual(error.exception.status_code, 403)
        self.mock_db.commit.assert_not_awaited()

    async def test_delete_folder(self):
        folder_id = uuid.uuid4()
        folder = Folder(id=folder_id, name="To Delete", created_at=datetime.now())
        self.mock_db.get.return_value = folder

        # Mock child queries returning empty lists
        mock_res = MagicMock()
        mock_res.scalars().all.return_value = []
        self.mock_db.execute.return_value = mock_res

        result = await delete_folder(folder_id, self.user, self.mock_db)
        self.assertEqual(result["id"], folder_id)
        self.mock_db.delete.assert_called_with(folder)
        self.mock_db.commit.assert_called_once()

    async def test_create_request(self):
        folder_id = uuid.uuid4()
        self.mock_db.get.return_value = Folder(id=folder_id, name="Target Folder", created_at=datetime.now())

        dto = RequestCreateDTO(
            name="New Request",
            folder_id=folder_id,
            url="https://api.example.com",
            method=HttpMethod.POST
        )
        result = await create_request(dto, self.user, self.mock_db)
        self.assertEqual(result.name, "New Request")
        self.assertEqual(result.method, "POST")
        self.assertEqual(result.request_type, "http")
        self.mock_db.add.assert_called_once()
        self.mock_db.commit.assert_called_once()

    async def test_get_request_requires_workspace_read_access(self):
        request_id = uuid.uuid4()
        request = Request(
            id=request_id,
            name="Readable",
            folder_id=uuid.uuid4(),
            method="GET",
            created_at=datetime.now(),
        )
        self.mock_db.get.return_value = request

        result = await get_request(request_id, self.user, self.mock_db)

        self.assertIs(result, request)
        self.permissions[2].assert_awaited_once_with(request.folder_id, self.user.id, self.mock_db)

    async def test_move_request_requires_write_access_to_source_and_target(self):
        request_id = uuid.uuid4()
        source_folder_id = uuid.uuid4()
        target_folder_id = uuid.uuid4()
        request = Request(
            id=request_id,
            name="Request",
            folder_id=source_folder_id,
            method="GET",
            created_at=datetime.now(),
        )
        target_folder = Folder(
            id=target_folder_id,
            name="Target",
            created_at=datetime.now(),
        )

        async def get_entity(model, entity_id):
            if model is Request:
                return request
            if model is Folder:
                return target_folder
            return None

        self.mock_db.get.side_effect = get_entity

        await update_request(
            request_id,
            RequestUpdateDTO(folder_id=target_folder_id),
            self.user,
            self.mock_db,
        )

        self.assertEqual(request.folder_id, target_folder_id)
        self.permissions[2].assert_has_awaits(
            [
                call(source_folder_id, self.user.id, self.mock_db, write=True),
                call(target_folder_id, self.user.id, self.mock_db, write=True),
            ]
        )

    async def test_duplicate_request(self):
        req_id = uuid.uuid4()
        folder_id = uuid.uuid4()
        orig = Request(
            id=req_id,
            name="Original Req",
            url="https://api.example.com",
            method="GET",
            folder_id=folder_id,
            created_at=datetime.now()
        )
        self.mock_db.get.return_value = orig

        result = await duplicate_request(req_id, self.user, self.mock_db)
        self.assertEqual(result.name, "Original Req (Kopie)")
        self.assertEqual(result.folder_id, folder_id)
        self.assertEqual(result.request_type, "http")
        self.mock_db.add.assert_called_once()
        self.mock_db.commit.assert_called_once()

    async def test_delete_request(self):
        req_id = uuid.uuid4()
        req = Request(id=req_id, name="To Delete", folder_id=uuid.uuid4(), method="GET", created_at=datetime.now())
        self.mock_db.get.return_value = req

        mock_hist_res = MagicMock()
        mock_hist_res.scalars().all.return_value = []
        self.mock_db.execute.return_value = mock_hist_res

        result = await delete_request(req_id, self.user, self.mock_db)
        self.assertEqual(result["id"], req_id)
        self.mock_db.delete.assert_called_with(req)
        self.mock_db.commit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
