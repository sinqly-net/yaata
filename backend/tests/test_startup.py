import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from httpx import ASGITransport, AsyncClient

SRC_PATH = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC_PATH))

CONFIG = """\
version: 1.0
host: http://localhost:5000
oidc:
  issuer: https://identity.example/
  client_id: startup-test
  client_secret: startup-test-secret
db:
  user: postgres
  password: postgres
  host: localhost
  port: 5432
  database: postgres
  schema: public
"""


class BackendStartupTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.config_directory = tempfile.TemporaryDirectory()
        cls.config_path = Path(cls.config_directory.name) / "config.yaml"
        cls.config_path.write_text(CONFIG)
        cls.config_environment = patch.dict(
            os.environ, {"CONFIG_PATH": str(cls.config_path)}
        )
        cls.config_environment.start()
        cls.main = importlib.import_module("main")

    @classmethod
    def tearDownClass(cls):
        cls.config_environment.stop()
        cls.config_directory.cleanup()

    async def test_app_startup_loads_router_and_asyncpg_engine(self):
        with patch.object(
            self.main, "check_database_connection", new=AsyncMock()
        ) as check_database_connection:
            async with self.main.lifespan(self.main.app):
                db_module = importlib.import_module("models.db")
                self.assertEqual(
                    db_module.engine.url.drivername, "postgresql+asyncpg"
                )

        check_database_connection.assert_awaited_once()

    async def test_unauthenticated_routes_return_401_and_close_db_session(self):
        with patch.object(
            self.main, "check_database_connection", new=AsyncMock()
        ):
            async with self.main.lifespan(self.main.app):
                async with AsyncClient(
                    transport=ASGITransport(app=self.main.app), base_url="http://test"
                ) as client:
                    auth_response = await client.get("/auth/me")
                    workspace_response = await client.get("/workspace/access")

        self.assertEqual(auth_response.status_code, 401)
        self.assertEqual(workspace_response.status_code, 401)

    async def test_database_connection_check_executes_query(self):
        connection = AsyncMock()
        connection_context = AsyncMock()
        connection_context.__aenter__.return_value = connection

        engine = Mock()
        engine.connect.return_value = connection_context
        with patch.object(self.main, "engine", engine):
            await self.main.check_database_connection()

        engine.connect.assert_called_once_with()
        connection.execute.assert_awaited_once()
        self.assertEqual(str(connection.execute.await_args.args[0]), "SELECT 1")

    async def test_database_connection_failure_prevents_startup(self):
        connection_context = AsyncMock()
        connection_error = OSError("database unavailable")
        connection_context.__aenter__.side_effect = connection_error

        engine = Mock()
        engine.connect.return_value = connection_context
        with patch.object(self.main, "load_router"), patch.object(
            self.main, "engine", engine
        ):
            with self.assertRaisesRegex(
                RuntimeError, "Couldn't connect to Database!"
            ) as error:
                async with self.main.lifespan(self.main.app):
                    self.fail("Application startup continued without a database")

        self.assertIs(error.exception.__cause__, connection_error)

    async def test_database_query_failure_prevents_startup(self):
        connection = AsyncMock()
        connection_error = OSError("database query failed")
        connection.execute.side_effect = connection_error
        connection_context = AsyncMock()
        connection_context.__aenter__.return_value = connection

        engine = Mock()
        engine.connect.return_value = connection_context
        with patch.object(self.main, "engine", engine):
            with self.assertRaisesRegex(
                RuntimeError, "Couldn't connect to Database!"
            ) as error:
                await self.main.check_database_connection()

        self.assertIs(error.exception.__cause__, connection_error)


if __name__ == "__main__":
    unittest.main()
