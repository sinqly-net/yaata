import unittest
import uuid
from datetime import datetime
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException
from models.folder import Folder
from models.request import Request
from models.user import User
from router.folder import link_openapi, sync_openapi, unlink_openapi
from schemas.folder import OpenApiLinkDTO, OpenApiOperationDTO, OpenApiSyncDTO


class TestOpenApiSync(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.permission_patch = patch("router.folder.require_folder_access", new_callable=AsyncMock)
        self.require_access = self.permission_patch.start()
        self.addCleanup(self.permission_patch.stop)
        self.lock_patch = patch("router.folder._ensure_folder_tree_unlocked", new_callable=AsyncMock)
        self.ensure_unlocked = self.lock_patch.start()
        self.addCleanup(self.lock_patch.stop)
        self.user = User(id=uuid.uuid4(), email="test@example.com", name="Test", created_at=datetime.now())
        self.root = Folder(
            id=uuid.uuid4(),
            name="API",
            openapi_url="https://api.example.test/openapi.json",
            openapi_source_url="https://api.example.test/openapi.json",
            created_at=datetime.now(),
        )
        self.db = AsyncMock()
        self.db.add = MagicMock()

    async def test_link_and_unlink_preserve_folder_content(self):
        self.root.openapi_url = None
        self.root.openapi_source_url = None
        self.db.get.return_value = self.root

        linked = await link_openapi(
            self.root.id,
            OpenApiLinkDTO(url="https://api.example.test/spec.json"),
            self.user,
            self.db,
        )
        self.assertEqual(linked.openapi_url, "https://api.example.test/spec.json")
        self.assertEqual(linked.openapi_source_url, "https://api.example.test/spec.json")

        self.root.openapi_tag = "Pets"
        unlinked = await unlink_openapi(self.root.id, self.user, self.db)
        self.assertIsNone(unlinked.openapi_url)
        self.assertEqual(unlinked.openapi_source_url, "https://api.example.test/spec.json")
        self.assertEqual(unlinked.openapi_tag, "Pets")
        self.db.delete.assert_not_awaited()
        self.assertEqual(self.db.commit.await_count, 2)

    async def test_changing_link_clears_only_sync_metadata(self):
        child = Folder(
            id=uuid.uuid4(),
            name="Pets",
            parent_id=self.root.id,
            openapi_tag="Pets",
            created_at=datetime.now(),
        )
        request = Request(
            id=uuid.uuid4(),
            name="listPets",
            method="GET",
            folder_id=child.id,
            openapi_key="old-key",
            created_at=datetime.now(),
        )
        folder_result = MagicMock()
        folder_result.scalars.return_value.all.return_value = [child]
        request_result = MagicMock()
        request_result.scalars.return_value.all.return_value = [request]
        self.db.get.return_value = self.root
        self.db.execute.side_effect = [folder_result, request_result]
        self.root.openapi_url = None

        with patch("router.folder._get_descendant_folder_ids", new_callable=AsyncMock, return_value={self.root.id, child.id}):
            await link_openapi(
                self.root.id,
                OpenApiLinkDTO(url="https://new.example.test/openapi.json"),
                self.user,
                self.db,
            )

        self.assertIsNone(child.openapi_tag)
        self.assertIsNone(request.openapi_key)
        self.assertEqual(request.name, "listPets")
        self.db.delete.assert_not_awaited()

    async def test_link_rejects_non_http_or_credentials_url(self):
        self.db.get.return_value = self.root
        for url in ("file:///tmp/openapi.json", "https://user:pass@example.test/spec.json", "http://example.test:99999/spec.json"):
            with self.subTest(url=url), self.assertRaises(HTTPException):
                await link_openapi(self.root.id, OpenApiLinkDTO(url=url), self.user, self.db)

        self.db.commit.assert_not_awaited()

    async def test_link_requires_folder_write_access(self):
        self.db.get.return_value = self.root
        self.require_access.side_effect = HTTPException(status_code=403)

        with self.assertRaises(HTTPException) as error:
            await link_openapi(
                self.root.id,
                OpenApiLinkDTO(url="https://api.example.test/spec.json"),
                self.user,
                self.db,
            )

        self.assertEqual(error.exception.status_code, 403)
        self.db.commit.assert_not_awaited()

    async def test_sync_creates_tag_folders_and_is_idempotent(self):
        operation = OpenApiOperationDTO(
            method="GET",
            path="/pets",
            tags=["Pets"],
            name="listPets",
            url="https://api.example.test/pets",
            headers=[],
            query_params=[],
        )
        sync_data = OpenApiSyncDTO(operations=[operation])
        self.db.get.return_value = self.root
        empty_result = MagicMock()
        empty_result.scalars.return_value.all.return_value = []
        empty_result.scalars.return_value.first.return_value = None
        self.db.execute.return_value = empty_result

        with patch("router.folder._get_descendant_folder_ids", new_callable=AsyncMock, return_value={self.root.id}):
            first = await sync_openapi(self.root.id, sync_data, self.user, self.db)
            created_folder = next(value.args[0] for value in self.db.add.call_args_list if isinstance(value.args[0], Folder))
            created_request = next(value.args[0] for value in self.db.add.call_args_list if isinstance(value.args[0], Request))
            self.assertEqual(first, {"created": 1, "updated": 0, "unchanged": 0})
            self.assertEqual(created_request.folder_id, created_folder.id)
            self.assertIsNotNone(created_request.openapi_key)

            self.db.add.reset_mock()
            existing_result = MagicMock()
            existing_result.scalars.return_value.all.return_value = [created_request]
            folder_result = MagicMock()
            folder_result.scalars.return_value.first.return_value = created_folder
            self.db.execute.side_effect = [existing_result, folder_result]

            second = await sync_openapi(self.root.id, sync_data, self.user, self.db)

        self.assertEqual(second, {"created": 0, "updated": 0, "unchanged": 1})
        self.db.add.assert_not_called()

    async def test_sync_updates_matching_operations_without_deleting_missing_ones(self):
        existing = Request(
            id=uuid.uuid4(),
            name="Old name",
            url="https://old.example.test/items",
            method="GET",
            headers=[],
            query_params=[],
            body=None,
            openapi_key="key",
            folder_id=self.root.id,
            created_at=datetime.now(),
        )
        tag_folder = Folder(id=uuid.uuid4(), name="Items", parent_id=self.root.id, openapi_tag="Items", created_at=datetime.now())
        self.db.get.return_value = self.root
        existing_result = MagicMock()
        existing_result.scalars.return_value.all.return_value = [existing]
        folder_result = MagicMock()
        folder_result.scalars.return_value.first.return_value = tag_folder
        self.db.execute.side_effect = [existing_result, folder_result]
        operation = OpenApiOperationDTO(
            method="GET",
            path="/items",
            tags=["Items"],
            name="listItems",
            url="https://api.example.test/items",
            headers=[],
            query_params=[],
        )

        with patch("router.folder._get_descendant_folder_ids", new_callable=AsyncMock, return_value={self.root.id}), patch(
            "router.folder._openapi_key", return_value="key"
        ):
            result = await sync_openapi(self.root.id, OpenApiSyncDTO(operations=[operation]), self.user, self.db)

        self.assertEqual(result, {"created": 0, "updated": 1, "unchanged": 0})
        self.assertEqual(existing.name, "listItems")
        self.assertEqual(existing.url, "https://api.example.test/items")
        self.db.delete.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()