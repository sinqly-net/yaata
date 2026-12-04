import unittest
import uuid
from datetime import datetime
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from models.collection import Collection
from models.collection_environment import CollectionEnvironment
from models.request import Request
from models.user import User
from router.collection import get_collection_environments, update_collection_environments
from schemas.collection import CollectionEnvironmentDTO, CollectionEnvironmentsUpdateDTO
from schemas.request_execute import RequestExecuteDTO
from services.request_execution_service import RequestExecutionService


class TestCollectionEnvironments(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.collection_id = uuid.uuid4()
        self.collection = Collection(
            id=self.collection_id,
            name="API",
            workspace_id=uuid.uuid4(),
        )
        self.user = User(
            id=uuid.uuid4(),
            email="test@example.com",
            name="Test User",
            created_at=datetime.now(),
        )
        self.db = AsyncMock()
        self.db.add = MagicMock()
        self.access_patch = patch(
            "router.collection.require_collection_access",
            new_callable=AsyncMock,
            return_value=self.collection,
        )
        self.require_access = self.access_patch.start()
        self.addCleanup(self.access_patch.stop)

    @staticmethod
    def query_result(rows):
        result = MagicMock()
        result.scalars.return_value.all.return_value = rows
        result.scalar_one_or_none.return_value = rows[0] if rows else None
        return result

    def test_user_foreign_key_resolves_and_environment_can_be_committed(self):
        user_foreign_key = next(iter(CollectionEnvironment.__table__.c.user_id.foreign_keys))
        self.assertIs(user_foreign_key.column, User.__table__.c.id)

        engine = create_engine("sqlite://")
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql(
                    """
                    CREATE TABLE collection_environment (
                        id CHAR(32) PRIMARY KEY NOT NULL,
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME,
                        collection_id CHAR(32) NOT NULL,
                        user_id CHAR(32) NOT NULL,
                        name VARCHAR NOT NULL,
                        variables TEXT NOT NULL
                    )
                    """
                )

            with Session(engine) as session:
                session.add(CollectionEnvironment(
                    collection_id=self.collection_id,
                    user_id=self.user.id,
                    name="Personal",
                    variables="{}",
                ))
                session.commit()
        finally:
            engine.dispose()

    async def test_updates_only_the_current_users_environments(self):
        environment_id = uuid.uuid4()
        self.db.execute.side_effect = [self.query_result([]), self.query_result([])]
        update = CollectionEnvironmentsUpdateDTO(environments=[
            CollectionEnvironmentDTO(
                id=environment_id,
                name="Development",
                variables={"BASE_URL": "https://dev.example.test", "TOKEN": "secret"},
            )
        ])

        result = await update_collection_environments(self.collection_id, update, self.user, self.db)

        self.assertEqual(result["environments"][0]["id"], environment_id)
        saved_environment = self.db.add.call_args.args[0]
        self.assertEqual(saved_environment.user_id, self.user.id)
        self.assertEqual(saved_environment.collection_id, self.collection_id)
        self.assertEqual(saved_environment.variables["TOKEN"], "secret")
        self.require_access.assert_awaited_once_with(self.collection_id, self.user.id, self.db)
        self.db.commit.assert_awaited_once()

    async def test_cannot_update_another_users_environment(self):
        foreign_environment_id = uuid.uuid4()
        self.db.execute.side_effect = [self.query_result([]), self.query_result([foreign_environment_id])]
        update = CollectionEnvironmentsUpdateDTO(environments=[
            CollectionEnvironmentDTO(id=foreign_environment_id, name="Foreign", variables={})
        ])

        with self.assertRaises(HTTPException) as error:
            await update_collection_environments(self.collection_id, update, self.user, self.db)

        self.assertEqual(error.exception.status_code, 400)
        self.db.add.assert_not_called()
        self.db.commit.assert_not_awaited()

    async def test_get_returns_only_the_current_users_environments(self):
        environment = CollectionEnvironment(
            id=uuid.uuid4(),
            collection_id=self.collection_id,
            user_id=self.user.id,
            name="Personal",
            variables={"TOKEN": "secret"},
        )
        self.db.execute.return_value = self.query_result([environment])

        result = await get_collection_environments(self.collection_id, self.user, self.db)

        self.assertEqual(result["environments"][0]["name"], "Personal")
        query = self.db.execute.call_args.args[0]
        self.assertIn(self.user.id, query.compile().params.values())
        self.require_access.assert_awaited_once_with(self.collection_id, self.user.id, self.db)

    async def test_environment_update_requires_collection_access(self):
        self.require_access.side_effect = HTTPException(status_code=403)
        update = CollectionEnvironmentsUpdateDTO(environments=[])

        with self.assertRaises(HTTPException) as error:
            await update_collection_environments(self.collection_id, update, self.user, self.db)

        self.assertEqual(error.exception.status_code, 403)
        self.db.commit.assert_not_awaited()

    def test_environment_names_and_variable_keys_are_validated(self):
        with self.assertRaises(ValueError):
            CollectionEnvironmentDTO(id=uuid.uuid4(), name="  ", variables={})
        with self.assertRaises(ValueError):
            CollectionEnvironmentDTO(id=uuid.uuid4(), name="Development", variables={"bad-key": "value"})

    def test_duplicate_environment_ids_and_names_are_rejected(self):
        environment_id = uuid.uuid4()
        environments = [
            CollectionEnvironmentDTO(id=environment_id, name="Development", variables={}),
            CollectionEnvironmentDTO(id=environment_id, name="development", variables={}),
        ]

        with self.assertRaises(ValueError):
            CollectionEnvironmentsUpdateDTO(environments=environments)

    async def test_execution_rejects_environment_from_another_collection(self):
        request = Request(
            id=uuid.uuid4(),
            name="Fetch",
            folder_id=uuid.uuid4(),
            method="GET",
            created_at=datetime.now(),
        )
        self.db.get = AsyncMock(side_effect=[request, self.collection])
        environment_id = uuid.uuid4()

        with patch("services.request_execution_service.require_folder_access", new_callable=AsyncMock), patch(
            "services.request_execution_service.get_collection_id_for_folder",
            new_callable=AsyncMock,
            return_value=self.collection_id,
        ):
            self.db.execute.return_value = self.query_result([])
            with self.assertRaises(HTTPException) as error:
                await RequestExecutionService.execute_request(
                    RequestExecuteDTO(id=request.id, environment_id=environment_id, url="https://example.test"),
                    self.db,
                    self.user.id,
                )

        self.assertEqual(error.exception.status_code, 400)
        query = self.db.execute.call_args.args[0]
        self.assertIn(self.user.id, query.compile().params.values())
        self.db.commit.assert_not_awaited()

if __name__ == "__main__":
    unittest.main()