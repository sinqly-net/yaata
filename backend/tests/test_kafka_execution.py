import asyncio
import json
import ssl
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException

from router import kafka as kafka_router
from schemas.kafka import KafkaExecutionDTO
from services.kafka_execution_service import KafkaClientSettings, KafkaExecutionService, PreparedKafkaRequest


class FakeProducer:
    def __init__(self, **options):
        self.options = options
        self.started = False
        self.stopped = False
        self.send_error = None

    async def start(self):
        self.started = True

    async def send_and_wait(self, topic, value):
        if self.send_error:
            raise self.send_error
        self.topic = topic
        self.value = value
        return SimpleNamespace(topic=topic, partition=2, offset=13)

    async def stop(self):
        self.stopped = True


class FakeConsumer:
    def __init__(self, *topics, **options):
        self.topics = topics
        self.topic = topics[0] if topics else None
        self.options = options
        self.started = False
        self.stopped = False
        self.assigned = []
        self.seeked_to = None

    async def start(self):
        self.started = True

    async def stop(self):
        self.stopped = True

    async def partitions_for_topic(self, _topic):
        return {0, 1}

    def assign(self, partitions):
        self.assigned = partitions

    async def seek_to_beginning(self, *partitions):
        self.seeked_to = ("earliest", partitions)

    async def seek_to_end(self, *partitions):
        self.seeked_to = ("latest", partitions)


class TestKafkaExecution(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.user_id = uuid.uuid4()
        self.request_id = uuid.uuid4()
        self.request = SimpleNamespace(
            id=self.request_id,
            folder_id=uuid.uuid4(),
            request_type="kafka",
            kafka_config={
                "broker": "localhost:9092",
                "topic": "events",
                "action": "publish",
                "consumer_group": "",
                "offset": "latest",
                "payload": "hello",
            },
        )
        self.db = AsyncMock()
        self.db.get.return_value = self.request
        self.access_patch = patch("services.kafka_execution_service.require_folder_access", new_callable=AsyncMock)
        self.require_access = self.access_patch.start()
        self.addCleanup(self.access_patch.stop)
        self.previous_producer_factory = KafkaExecutionService.producer_factory
        self.previous_consumer_factory = KafkaExecutionService.consumer_factory
        self.addCleanup(setattr, KafkaExecutionService, "producer_factory", self.previous_producer_factory)
        self.addCleanup(setattr, KafkaExecutionService, "consumer_factory", self.previous_consumer_factory)

    async def test_prepares_saved_request_with_direct_bootstrap_server_and_write_permission(self):
        prepared = await KafkaExecutionService.prepare_request(
            KafkaExecutionDTO(id=self.request_id), self.db, self.user_id
        )

        self.require_access.assert_awaited_once_with(self.request.folder_id, self.user_id, self.db, write=True)
        self.assertEqual(prepared.topic, "events")
        self.assertEqual(prepared.settings.bootstrap_servers, ["localhost:9092"])
        self.assertEqual(prepared.settings.security_protocol, "PLAINTEXT")
        self.assertEqual(prepared.payload, "hello")

    async def test_resolves_topic_and_payload_from_the_callers_collection_environment(self):
        collection_id = uuid.uuid4()
        environment_id = uuid.uuid4()
        environment = SimpleNamespace(variables={
            "KAFKA_TOPIC": "events.from.environment",
            "MESSAGE": "environment payload",
            "BOOTSTRAP": "broker-two.example.test:9093",
            "KAFKA_USER": "environment-user",
            "KAFKA_PASSWORD": "environment-password",
        })
        result = MagicMock()
        result.scalar_one_or_none.return_value = environment
        self.db.execute.return_value = result
        self.request.kafka_config.update({"topic": "${env.KAFKA_TOPIC}", "payload": "${env.MESSAGE}"})
        collection_patch = patch(
            "services.kafka_execution_service.get_collection_id_for_folder",
            new=AsyncMock(return_value=collection_id),
        )
        collection_patch.start()
        self.addCleanup(collection_patch.stop)

        prepared = await KafkaExecutionService.prepare_request(
            KafkaExecutionDTO(id=self.request_id, environment_id=environment_id), self.db, self.user_id
        )

        self.assertEqual(prepared.topic, "events.from.environment")
        self.assertEqual(prepared.payload, "environment payload")
        query = self.db.execute.await_args.args[0]
        self.assertIn(environment_id, query.compile().params.values())
        self.assertIn(collection_id, query.compile().params.values())
        self.assertIn(self.user_id, query.compile().params.values())

    async def test_resolves_bootstrap_addresses_and_sasl_credentials_from_environment(self):
        collection_id = uuid.uuid4()
        environment_id = uuid.uuid4()
        result = MagicMock()
        result.scalar_one_or_none.return_value = SimpleNamespace(variables={
            "BOOTSTRAP": "broker-two.example.test:9093",
            "KAFKA_USER": "environment-user",
            "KAFKA_PASSWORD": "environment-password",
        })
        self.db.execute.return_value = result
        self.request.kafka_config.update({
            "broker": "broker-one.example.test:9092, ${env.BOOTSTRAP}",
            "security_protocol": "SASL_SSL",
            "sasl_mechanism": "SCRAM-SHA-512",
            "sasl_plain_username": "${env.KAFKA_USER}",
            "sasl_plain_password": "${env.KAFKA_PASSWORD}",
        })
        collection_patch = patch(
            "services.kafka_execution_service.get_collection_id_for_folder",
            new=AsyncMock(return_value=collection_id),
        )
        collection_patch.start()
        self.addCleanup(collection_patch.stop)

        prepared = await KafkaExecutionService.prepare_request(
            KafkaExecutionDTO(id=self.request_id, environment_id=environment_id), self.db, self.user_id
        )

        self.assertEqual(prepared.settings.bootstrap_servers, [
            "broker-one.example.test:9092", "broker-two.example.test:9093",
        ])
        self.assertEqual(prepared.settings.sasl_plain_username, "environment-user")
        self.assertEqual(prepared.settings.sasl_plain_password, "environment-password")
        options = KafkaExecutionService._client_options(prepared.settings)
        self.assertEqual(options["sasl_mechanism"], "SCRAM-SHA-512")
        self.assertTrue(options["ssl_context"].check_hostname)
        self.assertEqual(options["ssl_context"].verify_mode, ssl.CERT_REQUIRED)

    async def test_rejects_non_kafka_request_and_profile_names_instead_of_addresses(self):
        self.request.request_type = "http"
        with self.assertRaises(HTTPException) as error:
            await KafkaExecutionService.prepare_request(KafkaExecutionDTO(id=self.request_id), self.db, self.user_id)
        self.assertEqual(error.exception.status_code, 400)

        self.request.request_type = "kafka"
        self.request.kafka_config["broker"] = "unconfigured-profile"
        with self.assertRaises(HTTPException) as error:
            await KafkaExecutionService.prepare_request(KafkaExecutionDTO(id=self.request_id), self.db, self.user_id)
        self.assertEqual(error.exception.status_code, 400)
        self.assertIn("host:port", error.exception.detail)

        for invalid_address in ("broker.example.test:0", "broker.example.test:65536", "http://broker.example.test:9092"):
            with self.subTest(address=invalid_address):
                self.request.kafka_config["broker"] = invalid_address
                with self.assertRaises(HTTPException):
                    await KafkaExecutionService.prepare_request(KafkaExecutionDTO(id=self.request_id), self.db, self.user_id)

    async def test_rejects_invalid_topic_before_connecting(self):
        self.request.kafka_config["topic"] = "../private"
        with self.assertRaises(HTTPException) as error:
            await KafkaExecutionService.prepare_request(KafkaExecutionDTO(id=self.request_id), self.db, self.user_id)
        self.assertEqual(error.exception.status_code, 400)

    async def test_publish_sends_text_payload_and_stops_producer(self):
        producer = FakeProducer()
        KafkaExecutionService.producer_factory = lambda **options: setattr(producer, "options", options) or producer
        prepared = await KafkaExecutionService.prepare_request(
            KafkaExecutionDTO(id=self.request_id), self.db, self.user_id
        )

        result = await KafkaExecutionService.publish(prepared)

        self.assertTrue(producer.started)
        self.assertTrue(producer.stopped)
        self.assertEqual(producer.options["bootstrap_servers"], ["localhost:9092"])
        self.assertEqual(producer.value, b"hello")
        self.assertEqual(result, {"topic": "events", "partition": 2, "offset": 13})

    async def test_publish_sanitizes_broker_error_and_still_stops_producer(self):
        producer = FakeProducer()
        producer.send_error = RuntimeError("credential=do-not-return")
        KafkaExecutionService.producer_factory = lambda **options: setattr(producer, "options", options) or producer
        prepared = PreparedKafkaRequest(KafkaClientSettings(["localhost:9092"], "PLAINTEXT", None, None, None), "events", "publish", "", "latest", "hello")

        with self.assertRaises(HTTPException) as error:
            await KafkaExecutionService.publish(prepared)

        self.assertEqual(error.exception.status_code, 502)
        self.assertNotIn("credential", error.exception.detail)
        self.assertTrue(producer.stopped)

    async def test_consumer_uses_group_and_offset_without_auto_committing(self):
        consumer = FakeConsumer("events")
        KafkaExecutionService.consumer_factory = lambda topic, **options: setattr(consumer, "options", options) or consumer
        prepared = PreparedKafkaRequest(KafkaClientSettings(["localhost:9092"], "PLAINTEXT", None, None, None), "events", "consume", "yaata-test", "earliest", "")

        started = await KafkaExecutionService.start_consumer(prepared)

        self.assertIs(started, consumer)
        self.assertTrue(consumer.started)
        self.assertEqual(consumer.options["group_id"], "yaata-test")
        self.assertEqual(consumer.options["auto_offset_reset"], "earliest")
        self.assertFalse(consumer.options["enable_auto_commit"])

    async def test_consumer_without_group_manually_assigns_partitions_and_seeks(self):
        consumer = FakeConsumer()
        KafkaExecutionService.consumer_factory = lambda *topics, **options: setattr(consumer, "topics", topics) or setattr(consumer, "options", options) or consumer
        prepared = PreparedKafkaRequest(KafkaClientSettings(["localhost:9092"], "PLAINTEXT", None, None, None), "events", "consume", "", "earliest", "")

        await KafkaExecutionService.start_consumer(prepared)

        self.assertEqual(consumer.topics, ())
        self.assertEqual(len(consumer.assigned), 2)
        self.assertEqual(consumer.seeked_to[0], "earliest")
        self.assertTrue(consumer.started)

    async def test_consume_stream_closes_consumer_and_releases_slot_on_cancel(self):
        consumer = FakeConsumer("events")
        prepared = PreparedKafkaRequest(KafkaClientSettings(["localhost:9092"], "PLAINTEXT", None, None, None), "events", "consume", "", "latest", "")
        start_patch = patch.object(KafkaExecutionService, "prepare_request", new=AsyncMock(return_value=prepared))
        start_patch.start()
        self.addCleanup(start_patch.stop)
        consumer_patch = patch.object(KafkaExecutionService, "start_consumer", new=AsyncMock(return_value=consumer))
        consumer_patch.start()
        self.addCleanup(consumer_patch.stop)

        async def records(_consumer):
            yield {"type": "message", "value": "received", "partition": 0, "offset": 3}
            await asyncio.Event().wait()

        records_patch = patch.object(KafkaExecutionService, "consume_records", side_effect=records)
        records_patch.start()
        self.addCleanup(records_patch.stop)

        response = await kafka_router.consume_messages(
            KafkaExecutionDTO(id=self.request_id), SimpleNamespace(id=self.user_id), self.db
        )
        iterator = response.body_iterator
        self.assertEqual(json.loads((await anext(iterator)).decode()), {"type": "start", "topic": "events"})
        self.assertEqual(json.loads((await anext(iterator)).decode())["value"], "received")
        self.assertEqual(kafka_router.active_consumers, 1)

        await iterator.aclose()

        self.assertTrue(consumer.stopped)
        self.assertEqual(kafka_router.active_consumers, 0)


if __name__ == "__main__":
    unittest.main()