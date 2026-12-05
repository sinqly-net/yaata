import unittest
from datetime import datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from models.user import User
from models.workspace import Workspace
from models.workspace_access import WorkspaceAccess
from router.workspace import get_workspaces_with_access
from schemas.workspace import WorkspaceAccessDTO


class WorkspaceAccessSerializationTests(unittest.IsolatedAsyncioTestCase):
    async def test_creation_user_is_loaded_before_response_serialization(self):
        now = datetime.now()
        creator = User(
            id=uuid4(),
            email="creator@example.com",
            name="Creator",
            created_at=now,
            updated_at=now,
        )
        reader = User(
            id=uuid4(),
            email="reader@example.com",
            name="Reader",
            created_at=now,
            updated_at=now,
        )
        workspace = Workspace(
            id=uuid4(),
            name="Shared workspace",
            created_by=creator.id,
            collections=[],
            created_at=now,
            updated_at=now,
        )
        access = WorkspaceAccess(
            id=uuid4(),
            user_id=reader.id,
            workspace_id=workspace.id,
            workspace=workspace,
            permissions="read",
            created_at=now,
            updated_at=now,
        )
        reader.workspaces = [access]
        loaded_relationships = []

        class AwaitableAttributes:
            def __getattr__(self, relationship_name):
                async def load_relationship():
                    loaded_relationships.append(relationship_name)
                    setattr(workspace, relationship_name, creator)

                return load_relationship()

        with patch.object(
            Workspace,
            "awaitable_attrs",
            property(lambda _workspace: AwaitableAttributes()),
        ):
            result = await get_workspaces_with_access(user=reader, db=AsyncMock())
            serialized = [
                WorkspaceAccessDTO.model_validate(item, from_attributes=True)
                for item in result
            ]

        self.assertEqual(loaded_relationships, ["creation_user"])
        self.assertEqual(
            serialized[0].workspace.creation_user.email, "creator@example.com"
        )
        self.assertEqual(serialized[0].permissions.value, "read")


if __name__ == "__main__":
    unittest.main()
