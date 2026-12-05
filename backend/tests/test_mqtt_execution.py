import unittest
import re
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException

from schemas.mqtt import MqttExecutionDTO
from schemas.request import MqttRequestConfig
from services.mqtt_execution_service import MqttExecutionService, PreparedMqttRequest


class FakeMessages:
    def __init__(self, messages):
        self.messages = messages

    def __aiter__(self):
        async def iterate():
            for message in self.messages:
                yield message

        return iterate()


class FakeClient:
    def __init__(self, messages=(), **options):
        self.messages = FakeMessages(messages)
        self.options = options
        self.published = []
        self.subscribed = []
        self.entered = False
        self.closed = False

    async def __aenter__(self):
        self.entered = True
        return self

    async def __aexit__(self, *_args):
        self.closed = True

    async def publish(self, topic, payload, qos):
        self.published.append((topic, payload, qos))

    async def subscribe(self, topic, qos):
        self.subscribed.append((topic, qos))


class TestMqttExecution(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.user_id = uuid.uuid4()
        self.request_id = uuid.uuid4()
        self.request = SimpleNamespace(
            id=self.request_id,
            folder_id=uuid.uuid4(),
            request_type="mqtt",
            mqtt_config={
                "host": "localhost",
                "port": 1883,
                "topic": "events/test",
                "action": "publish",
                "payload": "hello",
                "qos": 0,
                "tls": False,
                "username": None,
                "password": None,
            },
        )
        self.db = AsyncMock()
        self.db.get.return_value = self.request
        access = patch(
            "services.mqtt_execution_service.require_folder_access",
            new_callable=AsyncMock,
        )
        self.require_access = access.start()
        self.addCleanup(access.stop)
        self.previous_factory = MqttExecutionService.client_factory
        self.addCleanup(
            setattr, MqttExecutionService, "client_factory", self.previous_factory
        )

        async def resolve_text(value, _db, _cache, _user_id, environment_variables):
            return re.sub(
                r"\$\{env\.([A-Za-z_][A-Za-z0-9_]*)}",
                lambda match: environment_variables.get(match.group(1), match.group(0)),
                value,
            )

        resolve = patch(
            "services.mqtt_execution_service.VariableResolver.resolve_text",
            new=AsyncMock(side_effect=resolve_text),
        )
        resolve.start()
        self.addCleanup(resolve.stop)

    async def test_prepares_saved_mqtt_request_with_write_permission(self):
        prepared = await MqttExecutionService.prepare_request(
            MqttExecutionDTO(id=self.request_id), self.db, self.user_id
        )

        self.require_access.assert_awaited_once_with(
            self.request.folder_id, self.user_id, self.db, write=True
        )
        self.assertEqual(prepared.host, "localhost")
        self.assertEqual(prepared.port, 1883)
        self.assertEqual(prepared.topic, "events/test")
        self.assertEqual(prepared.payload, "hello")
        self.assertEqual(prepared.qos, 0)

    async def test_defaults_legacy_saved_request_to_qos_zero(self):
        self.request.mqtt_config.pop("qos")

        prepared = await MqttExecutionService.prepare_request(
            MqttExecutionDTO(id=self.request_id), self.db, self.user_id
        )

        self.assertEqual(prepared.qos, 0)

    async def test_prepares_configured_qos(self):
        self.request.mqtt_config["qos"] = 2

        prepared = await MqttExecutionService.prepare_request(
            MqttExecutionDTO(id=self.request_id), self.db, self.user_id
        )

        self.assertEqual(prepared.qos, 2)

    async def test_resolves_topic_and_payload_and_credentials_from_personal_environment(
        self,
    ):
        environment_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        environment = SimpleNamespace(
            variables={
                "BROKER": "broker.example.test",
                "TOPIC": "events.live",
                "MESSAGE": "from environment",
                "USER": "secret-user",
                "PASSWORD": "secret-password",
            }
        )
        result = MagicMock()
        result.scalar_one_or_none.return_value = environment
        self.db.execute.return_value = result
        self.request.mqtt_config.update(
            {
                "host": "${env.BROKER}",
                "topic": "${env.TOPIC}",
                "payload": "${env.MESSAGE}",
                "username": "${env.USER}",
                "password": "${env.PASSWORD}",
                "tls": True,
            }
        )
        collection = patch(
            "services.mqtt_execution_service.get_collection_id_for_folder",
            new=AsyncMock(return_value=collection_id),
        )
        collection.start()
        self.addCleanup(collection.stop)
        resolve_environment = patch(
            "services.mqtt_execution_service.VariableResolver.resolve_environment_variables",
            new=AsyncMock(return_value=environment.variables),
        )
        resolve_environment.start()
        self.addCleanup(resolve_environment.stop)

        prepared = await MqttExecutionService.prepare_request(
            MqttExecutionDTO(id=self.request_id, environment_id=environment_id),
            self.db,
            self.user_id,
        )

        self.assertEqual(prepared.host, "broker.example.test")
        self.assertEqual(prepared.topic, "events.live")
        self.assertEqual(prepared.payload, "from environment")
        self.assertEqual(prepared.display_topic, "${env.TOPIC}")
        self.assertEqual(prepared.username, "secret-user")
        self.assertEqual(prepared.password, "secret-password")
        query = self.db.execute.await_args.args[0]
        self.assertIn(environment_id, query.compile().params.values())
        self.assertIn(collection_id, query.compile().params.values())
        self.assertIn(self.user_id, query.compile().params.values())

    async def test_credentials_work_with_and_without_tls_for_publish_and_subscribe(
        self,
    ):
        environment_id = uuid.uuid4()
        collection_id = uuid.uuid4()
        environment = SimpleNamespace(
            variables={"USER": "secret-user", "PASSWORD": "secret-password"}
        )
        environment_result = MagicMock()
        environment_result.scalar_one_or_none.return_value = environment
        self.db.execute.return_value = environment_result
        collection = patch(
            "services.mqtt_execution_service.get_collection_id_for_folder",
            new=AsyncMock(return_value=collection_id),
        )
        collection.start()
        self.addCleanup(collection.stop)
        resolve_environment = patch(
            "services.mqtt_execution_service.VariableResolver.resolve_environment_variables",
            new=AsyncMock(return_value=environment.variables),
        )
        resolve_environment.start()
        self.addCleanup(resolve_environment.stop)

        for tls in (False, True):
            for action in ("publish", "subscribe"):
                with self.subTest(tls=tls, action=action):
                    self.request.mqtt_config.update(
                        {
                            "username": "${env.USER}",
                            "password": "${env.PASSWORD}",
                            "tls": tls,
                            "action": action,
                        }
                    )
                    prepared = await MqttExecutionService.prepare_request(
                        MqttExecutionDTO(
                            id=self.request_id, environment_id=environment_id
                        ),
                        self.db,
                        self.user_id,
                    )
                    client = FakeClient()
                    MqttExecutionService.client_factory = (
                        lambda **options: setattr(client, "options", options) or client
                    )

                    if action == "publish":
                        await MqttExecutionService.publish(prepared)
                    else:
                        stream = MqttExecutionService.subscribe(prepared)
                        await anext(stream)
                        await stream.aclose()

                    self.assertEqual(prepared.username, "secret-user")
                    self.assertEqual(prepared.password, "secret-password")
                    self.assertEqual(client.options["username"], "secret-user")
                    self.assertEqual(client.options["password"], "secret-password")
                    if tls:
                        self.assertIsNotNone(client.options["tls_context"])
                    else:
                        self.assertIsNone(client.options["tls_context"])

    async def test_rejects_non_mqtt_requests_and_requires_write_permission(self):
        self.request.request_type = "http"
        with self.assertRaises(HTTPException) as error:
            await MqttExecutionService.prepare_request(
                MqttExecutionDTO(id=self.request_id), self.db, self.user_id
            )
        self.assertEqual(error.exception.status_code, 400)
        self.require_access.assert_not_awaited()

        self.request.request_type = "mqtt"
        self.require_access.side_effect = HTTPException(
            status_code=403, detail="forbidden"
        )
        with self.assertRaises(HTTPException) as error:
            await MqttExecutionService.prepare_request(
                MqttExecutionDTO(id=self.request_id), self.db, self.user_id
            )
        self.assertEqual(error.exception.status_code, 403)

    async def test_requires_personal_environment_for_credentials(self):
        self.request.mqtt_config.update(
            {"username": "${env.USER}", "password": "${env.PASSWORD}"}
        )
        with self.assertRaises(HTTPException) as no_environment:
            await MqttExecutionService.prepare_request(
                MqttExecutionDTO(id=self.request_id), self.db, self.user_id
            )
        self.assertEqual(no_environment.exception.status_code, 400)
        self.assertNotIn("USER", no_environment.exception.detail)

        self.request.mqtt_config["host"] = "broker.example.test"
        collection = patch(
            "services.mqtt_execution_service.get_collection_id_for_folder",
            new=AsyncMock(return_value=uuid.uuid4()),
        )
        collection.start()
        self.addCleanup(collection.stop)
        environment_result = MagicMock()
        environment_result.scalar_one_or_none.return_value = None
        self.db.execute.return_value = environment_result
        with self.assertRaises(HTTPException) as missing_environment:
            await MqttExecutionService.prepare_request(
                MqttExecutionDTO(id=self.request_id, environment_id=uuid.uuid4()),
                self.db,
                self.user_id,
            )
        self.assertEqual(missing_environment.exception.status_code, 400)

    async def test_publish_sends_qos_zero_and_closes_client(self):
        client = FakeClient()
        MqttExecutionService.client_factory = (
            lambda **options: setattr(client, "options", options) or client
        )
        prepared = await MqttExecutionService.prepare_request(
            MqttExecutionDTO(id=self.request_id), self.db, self.user_id
        )

        result = await MqttExecutionService.publish(prepared)

        self.assertEqual(result, {"topic": "events/test", "qos": 0})
        self.assertEqual(client.published, [("events/test", b"hello", 0)])
        self.assertTrue(client.entered)
        self.assertTrue(client.closed)
        self.assertEqual(client.options["protocol"].name, "V311")
        self.assertEqual(client.options["max_queued_incoming_messages"], 100)

    async def test_publish_uses_configured_qos(self):
        for qos in (1, 2):
            with self.subTest(qos=qos):
                client = FakeClient()
                MqttExecutionService.client_factory = (
                    lambda **options: setattr(client, "options", options) or client
                )
                self.request.mqtt_config["qos"] = qos
                prepared = await MqttExecutionService.prepare_request(
                    MqttExecutionDTO(id=self.request_id), self.db, self.user_id
                )

                result = await MqttExecutionService.publish(prepared)

                self.assertEqual(result, {"topic": "events/test", "qos": qos})
                self.assertEqual(client.published, [("events/test", b"hello", qos)])

    async def test_publish_rejects_oversized_payload_before_connecting(self):
        client_factory = MagicMock()
        MqttExecutionService.client_factory = client_factory
        prepared = PreparedMqttRequest(
            "localhost",
            1883,
            "events",
            "publish",
            "x" * (1024 * 1024 + 1),
            False,
            None,
            None,
        )

        with self.assertRaises(HTTPException) as error:
            await MqttExecutionService.publish(prepared)

        self.assertEqual(error.exception.status_code, 413)
        client_factory.assert_not_called()

    async def test_subscribe_streams_messages_and_closes_client_when_cancelled(self):
        client = FakeClient(
            [
                SimpleNamespace(
                    topic="events/test", payload=b"one", qos=0, retain=False
                ),
                SimpleNamespace(
                    topic="events/test", payload=b"two", qos=0, retain=True
                ),
            ]
        )
        MqttExecutionService.client_factory = lambda **_options: client
        prepared = PreparedMqttRequest(
            "localhost", 1883, "events/#", "subscribe", "", False, None, None
        )
        stream = MqttExecutionService.subscribe(prepared)

        self.assertEqual(await anext(stream), {"type": "start", "topic": "events/#"})
        first_message = await anext(stream)
        self.assertEqual(first_message["payload"], "one")
        await stream.aclose()

        self.assertTrue(client.closed)
        self.assertEqual(client.subscribed, [("events/#", 0)])

    async def test_subscribe_uses_configured_qos(self):
        for qos in (1, 2):
            with self.subTest(qos=qos):
                client = FakeClient()
                MqttExecutionService.client_factory = lambda **_options: client
                self.request.mqtt_config.update({"action": "subscribe", "qos": qos})
                prepared = await MqttExecutionService.prepare_request(
                    MqttExecutionDTO(id=self.request_id), self.db, self.user_id
                )

                frames = [
                    frame async for frame in MqttExecutionService.subscribe(prepared)
                ]

                self.assertEqual(frames[0], {"type": "start", "topic": "events/test"})
                self.assertEqual(client.subscribed, [("events/test", qos)])
                self.assertTrue(client.closed)

    async def test_subscription_error_is_safe_and_ends_the_stream(self):
        class BrokenClient(FakeClient):
            async def __aenter__(self):
                raise RuntimeError("credential-secret-must-not-leak")

        MqttExecutionService.client_factory = lambda **_options: BrokenClient()
        prepared = PreparedMqttRequest(
            "localhost", 1883, "events/#", "subscribe", "", False, None, None
        )

        frames = [frame async for frame in MqttExecutionService.subscribe(prepared)]

        self.assertEqual(
            frames,
            [
                {
                    "type": "error",
                    "message": "MQTT broker connection or subscription failed",
                },
                {"type": "end"},
            ],
        )
        self.assertNotIn("credential-secret-must-not-leak", repr(frames))

    def test_validates_topic_names_filters_and_environment_only_credentials(self):
        self.assertTrue(
            MqttExecutionService._is_valid_topic("sensors/temperature", "publish")
        )
        self.assertFalse(MqttExecutionService._is_valid_topic("sensors/+", "publish"))
        self.assertTrue(
            MqttExecutionService._is_valid_topic("sensors/+/temperature", "subscribe")
        )
        self.assertTrue(MqttExecutionService._is_valid_topic("sensors/#", "subscribe"))
        self.assertFalse(
            MqttExecutionService._is_valid_topic("sensors/#/temperature", "subscribe")
        )
        with self.assertRaises(ValueError):
            MqttRequestConfig(username="literal-user", password="literal-password")

    def test_validates_supported_qos_levels_and_defaults_to_zero(self):
        self.assertEqual(MqttRequestConfig().qos, 0)
        for qos in (0, 1, 2):
            self.assertEqual(MqttRequestConfig(qos=qos).qos, qos)
        for qos in (-1, 3):
            with self.assertRaises(ValueError):
                MqttRequestConfig(qos=qos)
        with self.assertRaises(ValueError):
            MqttRequestConfig(username="${env.USER-NAME}", password="${env.PASSWORD}")


if __name__ == "__main__":
    unittest.main()
