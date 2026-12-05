import unittest
import uuid
from datetime import datetime
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException
from models.collection import Collection
from models.folder import Folder
from models.request import Request
from models.user import User
from router.collection import reorder_collection_item
from schemas.collection import CollectionReorderDTO


class TestCollectionReorder(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.collection_id = uuid.uuid4()
        self.folder_id = uuid.uuid4()
        self.user = User(
            id=uuid.uuid4(),
            email="test@example.com",
            name="Test User",
            created_at=datetime.now(),
        )
        self.collection = Collection(
            id=self.collection_id,
            name="API",
            workspace_id=uuid.uuid4(),
        )
        self.db = AsyncMock()
        self.db.execute.return_value = MagicMock()
        self.db.get = AsyncMock()
        self.db.commit = AsyncMock()
        self.access_patch = patch(
            "router.collection.require_collection_access",
            new_callable=AsyncMock,
            return_value=self.collection,
        )
        self.collection_access = self.access_patch.start()
        self.addCleanup(self.access_patch.stop)
        self.folder_access_patch = patch(
            "router.collection.get_collection_id_for_folder",
            new_callable=AsyncMock,
            return_value=self.collection_id,
        )
        self.folder_collection = self.folder_access_patch.start()
        self.addCleanup(self.folder_access_patch.stop)
        self.lock_patch = patch(
            "router.collection.ensure_resource_unlocked",
            new_callable=AsyncMock,
        )
        self.ensure_unlocked = self.lock_patch.start()
        self.addCleanup(self.lock_patch.stop)

    async def test_reorders_mixed_folders_and_requests(self):
        now = datetime.now()
        folder = Folder(
            id=uuid.uuid4(),
            name="Subfolder",
            parent_id=self.folder_id,
            sort_order=0,
            created_at=now,
        )
        first_request = Request(
            id=uuid.uuid4(),
            name="First",
            folder_id=self.folder_id,
            method="GET",
            sort_order=1,
            created_at=now,
        )
        moved_request = Request(
            id=uuid.uuid4(),
            name="Moved",
            folder_id=self.folder_id,
            method="GET",
            sort_order=2,
            created_at=now,
        )
        self.db.get.return_value = moved_request

        with patch(
            "router.collection._get_ordered_siblings",
            new_callable=AsyncMock,
            return_value=[folder, first_request, moved_request],
        ):
            result = await reorder_collection_item(
                self.collection_id,
                CollectionReorderDTO(
                    item_type="request",
                    item_id=moved_request.id,
                    target_parent_id=self.folder_id,
                    target_index=0,
                ),
                self.user,
                self.db,
            )

        self.assertEqual(result["message"], "Collection item reordered")
        self.assertEqual(moved_request.sort_order, 0)
        self.assertEqual(folder.sort_order, 1)
        self.assertEqual(first_request.sort_order, 2)
        self.db.commit.assert_awaited_once()
        self.collection_access.assert_awaited_once_with(self.collection_id, self.user.id, self.db, write=True)

    async def test_moves_request_to_another_folder_and_compacts_both_lists(self):
        source_request = Request(
            id=uuid.uuid4(),
            name="Move me",
            folder_id=self.folder_id,
            method="GET",
            sort_order=1,
            created_at=datetime.now(),
        )
        remaining_request = Request(
            id=uuid.uuid4(),
            name="Remain",
            folder_id=self.folder_id,
            method="GET",
            sort_order=0,
            created_at=datetime.now(),
        )
        target_folder_id = uuid.uuid4()
        target_request = Request(
            id=uuid.uuid4(),
            name="Target item",
            folder_id=target_folder_id,
            method="POST",
            sort_order=0,
            created_at=datetime.now(),
        )
        self.db.get.return_value = source_request

        with patch(
            "router.collection._get_ordered_siblings",
            new_callable=AsyncMock,
            side_effect=[[remaining_request, source_request], [target_request]],
        ):
            await reorder_collection_item(
                self.collection_id,
                CollectionReorderDTO(
                    item_type="request",
                    item_id=source_request.id,
                    target_parent_id=target_folder_id,
                    target_index=0,
                ),
                self.user,
                self.db,
            )

        self.assertEqual(source_request.folder_id, target_folder_id)
        self.assertEqual(source_request.sort_order, 0)
        self.assertEqual(target_request.sort_order, 1)
        self.assertEqual(remaining_request.sort_order, 0)
        self.db.commit.assert_awaited_once()

    async def test_moves_folder_into_another_folder_and_compacts_both_lists(self):
        source_folder = Folder(
            id=uuid.uuid4(),
            name="Move me",
            collection_id=self.collection_id,
            sort_order=1,
            created_at=datetime.now(),
        )
        remaining_folder = Folder(
            id=uuid.uuid4(),
            name="Remain",
            collection_id=self.collection_id,
            sort_order=0,
            created_at=datetime.now(),
        )
        target_folder_id = uuid.uuid4()
        target_request = Request(
            id=uuid.uuid4(),
            name="Target request",
            folder_id=target_folder_id,
            method="GET",
            sort_order=0,
            created_at=datetime.now(),
        )
        self.db.get.return_value = source_folder
        self.folder_collection.side_effect = [self.collection_id, self.collection_id]

        with patch(
            "router.collection._get_descendant_folder_ids",
            new_callable=AsyncMock,
            return_value={source_folder.id},
        ), patch(
            "router.collection._get_ordered_siblings",
            new_callable=AsyncMock,
            side_effect=[[source_folder, remaining_folder], [target_request]],
        ):
            await reorder_collection_item(
                self.collection_id,
                CollectionReorderDTO(
                    item_type="folder",
                    item_id=source_folder.id,
                    target_parent_id=target_folder_id,
                    target_index=1,
                ),
                self.user,
                self.db,
            )

        self.assertEqual(source_folder.parent_id, target_folder_id)
        self.assertIsNone(source_folder.collection_id)
        self.assertEqual(source_folder.sort_order, 1)
        self.assertEqual(remaining_folder.sort_order, 0)
        self.assertEqual(target_request.sort_order, 0)
        self.db.commit.assert_awaited_once()

    async def test_rejects_moving_folder_into_a_descendant(self):
        folder_id = uuid.uuid4()
        descendant_id = uuid.uuid4()
        folder = Folder(id=folder_id, name="Parent", parent_id=self.folder_id, created_at=datetime.now())
        self.db.get.return_value = folder
        self.folder_collection.side_effect = [self.collection_id, self.collection_id]

        with patch(
            "router.collection._get_descendant_folder_ids",
            new_callable=AsyncMock,
            return_value={folder_id, descendant_id},
        ):
            with self.assertRaises(HTTPException) as error:
                await reorder_collection_item(
                    self.collection_id,
                    CollectionReorderDTO(
                        item_type="folder",
                        item_id=folder_id,
                        target_parent_id=descendant_id,
                        target_index=0,
                    ),
                    self.user,
                    self.db,
                )

        self.assertEqual(error.exception.status_code, 400)
        self.db.commit.assert_not_awaited()

    async def test_requires_write_access_and_keeps_requests_in_folders(self):
        self.collection_access.side_effect = HTTPException(status_code=403)

        with self.assertRaises(HTTPException) as error:
            await reorder_collection_item(
                self.collection_id,
                CollectionReorderDTO(
                    item_type="request",
                    item_id=uuid.uuid4(),
                    target_parent_id=self.folder_id,
                    target_index=0,
                ),
                self.user,
                self.db,
            )

        self.assertEqual(error.exception.status_code, 403)
        self.db.commit.assert_not_awaited()

    async def test_rejects_moving_request_to_collection_root(self):
        request = Request(
            id=uuid.uuid4(),
            name="Request",
            folder_id=self.folder_id,
            method="GET",
            created_at=datetime.now(),
        )
        self.db.get.return_value = request

        with self.assertRaises(HTTPException) as error:
            await reorder_collection_item(
                self.collection_id,
                CollectionReorderDTO(
                    item_type="request",
                    item_id=request.id,
                    target_parent_id=None,
                    target_index=0,
                ),
                self.user,
                self.db,
            )

        self.assertEqual(error.exception.status_code, 400)
        self.db.commit.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()