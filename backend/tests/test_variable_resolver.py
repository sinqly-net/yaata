import unittest
from datetime import datetime
from uuid import uuid4
from unittest.mock import AsyncMock, MagicMock, patch

from models.request import Request as DBRequest
from models.request_history import RequestHistory
from services.variable_resolver import VariableResolver, _traverse_json, _traverse_xml


class TestVariableResolver(unittest.IsolatedAsyncioTestCase):
    def test_json_traversal(self):
        data = {
            "token": "secret123",
            "data": {
                "user": {
                    "id": 101,
                    "name": "Alice"
                },
                "items": [
                    {"name": "item1"},
                    {"name": "item2"}
                ]
            }
        }

        self.assertEqual(_traverse_json(data, ["token"]), "secret123")
        self.assertEqual(_traverse_json(data, ["data", "user", "name"]), "Alice")
        self.assertEqual(_traverse_json(data, ["data", "items", "1", "name"]), "item2")
        self.assertEqual(_traverse_json(data, ["data", "items[0]", "name"]), "item1")
        self.assertIsNone(_traverse_json(data, ["nonexistent"]))

    def test_xml_traversal(self):
        xml_str = """<?xml version="1.0" encoding="UTF-8"?>
        <response>
            <status>success</status>
            <auth_token>xml_token_789</auth_token>
            <user id="42">
                <name>Felix</name>
                <roles>
                    <role>admin</role>
                    <role>developer</role>
                </roles>
            </user>
        </response>
        """

        self.assertEqual(_traverse_xml(xml_str, ["auth_token"]), "xml_token_789")
        self.assertEqual(_traverse_xml(xml_str, ["response", "auth_token"]), "xml_token_789")
        self.assertEqual(_traverse_xml(xml_str, ["user", "name"]), "Felix")
        self.assertEqual(_traverse_xml(xml_str, ["user", "@id"]), "42")
        self.assertEqual(_traverse_xml(xml_str, ["user", "id"]), "42")
        self.assertEqual(_traverse_xml(xml_str, ["user", "roles", "role[1]"]), "developer")

    async def test_resolve_from_history_json(self):
        history = RequestHistory(
            id=uuid4(),
            ok=True,
            status=200,
            status_text="OK",
            headers={"Authorization": "Bearer abc", "Content-Type": "application/json"},
            body={"access_token": "jwt_token_123", "user": {"id": "usr_99"}},
            request_data={},
            duration_ms=45,
            request_id=uuid4(),
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "access_token"), "jwt_token_123")
        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "body.user.id"), "usr_99")
        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "status"), 200)
        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "headers.authorization"), "Bearer abc")
        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "duration_ms"), 45)

    async def test_resolve_from_history_xml(self):
        xml_str = "<auth><token>xml_secret_key</token></auth>"
        history = RequestHistory(
            id=uuid4(),
            ok=True,
            status=201,
            status_text="Created",
            headers={"Content-Type": "application/xml"},
            body=xml_str,
            request_data={},
            duration_ms=60,
            request_id=uuid4(),
            created_at=datetime.now(),
            updated_at=datetime.now()
        )

        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "token"), "xml_secret_key")
        self.assertEqual(await VariableResolver.resolve_value_from_history(history, "auth.token"), "xml_secret_key")

    async def test_resolve_environment_namespace_without_reprocessing_inserted_values(self):
        original = "https://${env.HOST}/?token=${env.TOKEN}&unknown=${env.MISSING}"
        resolved = await VariableResolver.resolve_text(
            original,
            AsyncMock(),
            environment_variables={
                "HOST": "api.example.test",
                "TOKEN": "${env.SECRET}",
                "SECRET": "should-not-be-expanded",
            },
        )

        self.assertEqual(
            resolved,
            "https://api.example.test/?token=${env.SECRET}&unknown=${env.MISSING}",
        )

    async def test_resolve_request_history_and_environment_variables_together(self):
        history = RequestHistory(
            id=uuid4(),
            ok=True,
            status=200,
            status_text="OK",
            headers={},
            body={"token": "response-token"},
            request_data={},
            duration_ms=10,
            request_id=uuid4(),
            created_at=datetime.now(),
        )
        resolver = AsyncMock(return_value=history)
        with patch.object(VariableResolver, "_get_latest_history_for_ref", resolver):
            resolved = await VariableResolver.resolve_text(
                "${Get Token.token}:${env.HOST}",
                AsyncMock(),
                user_id=uuid4(),
                environment_variables={"HOST": "api.example.test"},
            )

        self.assertEqual(resolved, "response-token:api.example.test")

    async def test_resolve_environment_variables_in_nested_request_structure(self):
        resolved = await VariableResolver.resolve_structure(
            {
                "Authorization": "Bearer ${env.TOKEN}",
                "query": [{"key": "host", "value": "${env.HOST}"}],
                "body": {"token": "${env.TOKEN}"},
            },
            AsyncMock(),
            environment_variables={"TOKEN": "secret", "HOST": "api.example.test"},
        )

        self.assertEqual(resolved["Authorization"], "Bearer secret")
        self.assertEqual(resolved["query"][0]["value"], "api.example.test")
        self.assertEqual(resolved["body"]["token"], "secret")

    async def test_environment_values_can_reference_request_history_in_url_headers_and_body(self):
        token_history = RequestHistory(
            id=uuid4(),
            ok=True,
            status=200,
            status_text="OK",
            headers={},
            body={"token": "response-token"},
            request_data={},
            duration_ms=10,
            request_id=uuid4(),
            created_at=datetime.now(),
        )
        host_history = RequestHistory(
            id=uuid4(),
            ok=True,
            status=200,
            status_text="OK",
            headers={},
            body={"host": "api.example.test"},
            request_data={},
            duration_ms=10,
            request_id=uuid4(),
            created_at=datetime.now(),
        )
        cache = {}
        with patch.object(
            VariableResolver,
            "_get_latest_history_for_ref",
            new_callable=AsyncMock,
            side_effect=[token_history, host_history],
        ):
            environment_variables = await VariableResolver.resolve_environment_variables(
                {
                    "TOKEN": "${Get Token.token}",
                    "BASE_URL": "https://${Get Host.host}",
                    "UNRESOLVED": "${env.TOKEN}",
                },
                AsyncMock(),
                cache,
                uuid4(),
            )

        self.assertEqual(environment_variables, {
            "TOKEN": "response-token",
            "BASE_URL": "https://api.example.test",
            "UNRESOLVED": "${env.TOKEN}",
        })
        db = AsyncMock()
        resolved_url = await VariableResolver.resolve_text(
            "${env.BASE_URL}/resource", db, cache, environment_variables=environment_variables
        )
        resolved_values = await VariableResolver.resolve_structure(
            {
                "headers": {"Authorization": "Bearer ${env.TOKEN}"},
                "body": {"token": "${env.TOKEN}"},
            },
            db,
            cache,
            environment_variables=environment_variables,
        )

        self.assertEqual(resolved_url, "https://api.example.test/resource")
        self.assertEqual(resolved_values["headers"]["Authorization"], "Bearer response-token")
        self.assertEqual(resolved_values["body"]["token"], "response-token")


if __name__ == '__main__':
    unittest.main()
