import uuid
from contextlib import ExitStack
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import ANY, AsyncMock, MagicMock, patch

from fastapi import FastAPI, HTTPException, WebSocketDisconnect
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql

from router.collaboration import router as collaboration_router
from services.workspace_collaboration_service import (
    acquire_lock,
    ensure_resource_unlocked,
)


class WorkspaceCollaborationServiceTests(IsolatedAsyncioTestCase):
    async def test_conflicting_user_is_rejected_with_locked_status(self):
        owner_id = uuid.uuid4()
        db = MagicMock()
        db.execute = AsyncMock(
            side_effect=[
                MagicMock(),
                SimpleNamespace(
                    first=lambda: (SimpleNamespace(user_id=owner_id), "Alex")
                ),
            ]
        )

        with self.assertRaises(HTTPException) as error:
            await ensure_resource_unlocked("request", uuid.uuid4(), uuid.uuid4(), db)

        self.assertEqual(error.exception.status_code, 423)
        self.assertEqual(error.exception.detail["code"], "resource_locked")
        self.assertEqual(error.exception.detail["owner"], "Alex")

    async def test_owner_can_continue_writing_while_holding_the_lock(self):
        owner_id = uuid.uuid4()
        db = MagicMock()
        db.execute = AsyncMock(
            side_effect=[
                MagicMock(),
                SimpleNamespace(
                    first=lambda: (SimpleNamespace(user_id=owner_id), "Alex")
                ),
            ]
        )

        await ensure_resource_unlocked("folder", uuid.uuid4(), owner_id, db)

    async def test_lock_acquisition_uses_atomic_postgres_upsert_and_commits(self):
        lock_id = uuid.uuid4()
        db = MagicMock()
        result = MagicMock()
        result.scalar_one_or_none.return_value = lock_id
        db.execute = AsyncMock(side_effect=[MagicMock(), result])
        db.commit = AsyncMock()

        acquired = await acquire_lock(
            uuid.uuid4(), "collection", uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), db
        )

        statement = db.execute.await_args_list[1].args[0]
        compiled = str(statement.compile(dialect=postgresql.dialect()))
        self.assertTrue(acquired)
        self.assertIn("ON CONFLICT (resource_type, resource_id) DO UPDATE", compiled)
        self.assertIn("WHERE", compiled)
        db.commit.assert_awaited_once()


class WorkspaceCollaborationWebSocketTests(TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(collaboration_router)
        self.client = TestClient(self.app)
        self.workspace_id = uuid.uuid4()
        self.user_id = uuid.uuid4()
        self.state = {"locks": [], "revision": 1}
        self.config = SimpleNamespace(
            host="http://localhost:5000",
            websocket_allowed_origins=["http://localhost:4200"],
            session=SimpleNamespace(cookie_name="session_id"),
        )

    def _connection_mocks(self, *, access_error=None):
        class FakeDbContext:
            async def __aenter__(self):
                return object()

            async def __aexit__(self, *_args):
                return None

        async def send_state(websocket, workspace_id, user_id):
            await websocket.send_json({"type": "state", **self.state})
            return self.state

        access = AsyncMock(side_effect=access_error)
        return (
            patch("router.collaboration.config", self.config),
            patch(
                "router.collaboration.async_session_factory",
                return_value=FakeDbContext(),
            ),
            patch(
                "router.collaboration.get_user_for_session",
                new_callable=AsyncMock,
                return_value=SimpleNamespace(id=self.user_id),
            ),
            patch("router.collaboration.require_workspace_access", access),
            patch("router.collaboration.ensure_fresh_token", new_callable=AsyncMock),
            patch("router.collaboration._send_state", side_effect=send_state),
            patch(
                "router.collaboration.get_workspace_state",
                new_callable=AsyncMock,
                return_value=self.state,
            ),
            patch(
                "router.collaboration.release_connection_locks",
                new_callable=AsyncMock,
            ),
        )

    def test_configured_host_origin_completes_handshake_and_returns_state(self):
        with ExitStack() as stack:
            for connection_patch in self._connection_mocks():
                stack.enter_context(connection_patch)
            with self.client.websocket_connect(
                f"/workspace/{self.workspace_id}/collaboration",
                headers={
                    "origin": "http://localhost:5000",
                    "cookie": "session_id=test-session",
                },
            ) as websocket:
                self.assertEqual(
                    websocket.receive_json(), {"type": "state", **self.state}
                )

    def test_foreign_origin_is_rejected_before_authentication(self):
        with ExitStack() as stack:
            mocks = [
                stack.enter_context(connection_patch)
                for connection_patch in self._connection_mocks()
            ]
            with self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect(
                    f"/workspace/{self.workspace_id}/collaboration",
                    headers={
                        "origin": "http://attacker.example",
                        "cookie": "session_id=test-session",
                    },
                ) as websocket:
                    websocket.receive_json()
            mocks[2].assert_not_awaited()

    def test_missing_session_is_rejected(self):
        with ExitStack() as stack:
            mocks = [
                stack.enter_context(connection_patch)
                for connection_patch in self._connection_mocks()
            ]
            with self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect(
                    f"/workspace/{self.workspace_id}/collaboration",
                    headers={"origin": "http://localhost:5000"},
                ) as websocket:
                    websocket.receive_json()
            mocks[2].assert_not_awaited()

    def test_workspace_without_access_is_rejected(self):
        with ExitStack() as stack:
            mocks = [
                stack.enter_context(connection_patch)
                for connection_patch in self._connection_mocks(
                    access_error=HTTPException(status_code=403)
                )
            ]
            with self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect(
                    f"/workspace/{self.workspace_id}/collaboration",
                    headers={
                        "origin": "http://localhost:5000",
                        "cookie": "session_id=test-session",
                    },
                ) as websocket:
                    websocket.receive_json()
            mocks[3].assert_awaited_once_with(self.workspace_id, self.user_id, ANY)
