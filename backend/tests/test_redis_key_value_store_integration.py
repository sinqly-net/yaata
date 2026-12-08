import asyncio
import ipaddress
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from redis import Redis as SyncRedis

from config import config
from schemas.key_value_store import KeyValueOperationOptions, RedisInstanceSettings
from services.key_value_store import KeyValueStoreError, KeyValueStoreRegistry

RUN_INTEGRATION = os.environ.get("RUN_REDIS_STORE_INTEGRATION") == "1"
REDIS_IMAGE = "redis:7.4.2"
REDIS_PASSWORD = "yaata-redis-integration-test-password"
DOCKER_LABEL = "yaata.redis-store.integration-test"
BACKEND_ROOT = Path(__file__).resolve().parents[1]


def create_ca(directory: Path, name: str):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=2))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=False,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=None,
                decipher_only=None,
            ),
            critical=True,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(key.public_key()),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    certificate_path = directory / f"{name.replace(' ', '-').lower()}.crt"
    certificate_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    return key, certificate, certificate_path


def write_tls_files(directory: Path):
    ca_key, ca_certificate, ca_path = create_ca(directory, "YAATA Redis Test CA")
    server_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    server_certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(ca_certificate.subject)
        .public_key(server_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=2))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
            ),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
            critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )
    certificate_path = directory / "server.crt"
    key_path = directory / "server.key"
    certificate_path.write_bytes(
        server_certificate.public_bytes(serialization.Encoding.PEM)
    )
    key_path.write_bytes(
        server_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    certificate_path.chmod(0o644)
    key_path.chmod(0o644)
    ca_path.chmod(0o644)
    return ca_path, certificate_path, key_path


@unittest.skipUnless(
    RUN_INTEGRATION and shutil.which("docker"),
    "Set RUN_REDIS_STORE_INTEGRATION=1 and install Docker to run the isolated Redis test.",
)
class RedisDockerIntegrationTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.containers = []
        cls.temp_directory = tempfile.TemporaryDirectory(
            prefix=".redis-integration-", dir=BACKEND_ROOT
        )
        cls.tls_directory = Path(cls.temp_directory.name)
        try:
            cls.ca_certificate, cls.server_certificate, cls.server_key = (
                write_tls_files(cls.tls_directory)
            )
            _, _, cls.untrusted_ca = create_ca(
                cls.tls_directory, "Untrusted Redis Test CA"
            )
            cls.redis_port = cls._start_container(
                f"yaata-redis-{uuid4().hex[:12]}",
                [
                    "redis-server",
                    "--databases",
                    "2",
                    "--requirepass",
                    REDIS_PASSWORD,
                ],
            )
            cls.redis_tls_port = cls._start_container(
                f"yaata-redis-tls-{uuid4().hex[:12]}",
                [
                    "redis-server",
                    "--port",
                    "0",
                    "--tls-port",
                    "6379",
                    "--tls-cert-file",
                    "/tls/server.crt",
                    "--tls-key-file",
                    "/tls/server.key",
                    "--tls-ca-cert-file",
                    "/tls/yaata-redis-test-ca.crt",
                    "--tls-auth-clients",
                    "no",
                ],
                mount_directory=cls.tls_directory,
            )
            cls._wait_for_redis(cls.redis_port, password=REDIS_PASSWORD)
            cls._wait_for_redis(
                cls.redis_tls_port,
                tls=True,
                ca_certificate=cls.ca_certificate,
            )
        except Exception:
            cls._stop_containers()
            cls.temp_directory.cleanup()
            raise

    @classmethod
    def tearDownClass(cls):
        cls._stop_containers()
        cls.temp_directory.cleanup()

    @classmethod
    def _start_container(cls, name, command, mount_directory=None):
        docker_command = [
            "docker",
            "run",
            "--detach",
            "--rm",
            "--name",
            name,
            "--label",
            f"{DOCKER_LABEL}=true",
            "--publish",
            "127.0.0.1::6379/tcp",
        ]
        if mount_directory is not None:
            docker_command.extend(["--volume", f"{mount_directory}:/tls:ro"])
        docker_command.extend([REDIS_IMAGE, *command])
        result = subprocess.run(
            docker_command,
            check=True,
            capture_output=True,
            text=True,
            timeout=120,
        )
        container_id = result.stdout.strip()
        cls.containers.append(container_id)
        port_result = subprocess.run(
            ["docker", "port", container_id, "6379/tcp"],
            check=True,
            capture_output=True,
            text=True,
            timeout=15,
        )
        return int(port_result.stdout.strip().rsplit(":", maxsplit=1)[1])

    @classmethod
    def _wait_for_redis(cls, port, *, password=None, tls=False, ca_certificate=None):
        options = {
            "host": "127.0.0.1",
            "port": port,
            "password": password,
            "socket_connect_timeout": 1,
            "socket_timeout": 1,
        }
        if tls:
            options.update(
                ssl=True,
                ssl_cert_reqs="required",
                ssl_check_hostname=True,
                ssl_ca_certs=str(ca_certificate),
            )
        client = SyncRedis(**options)
        deadline = time.monotonic() + 30
        last_error = None
        try:
            while time.monotonic() < deadline:
                try:
                    if client.ping():
                        return
                except Exception as error:
                    last_error = error
                    time.sleep(0.25)
            raise RuntimeError(
                "The isolated Redis container did not become ready."
            ) from last_error
        finally:
            client.close()

    @classmethod
    def _stop_containers(cls):
        for container_id in reversed(getattr(cls, "containers", [])):
            subprocess.run(
                ["docker", "rm", "--force", container_id],
                check=False,
                capture_output=True,
                text=True,
                timeout=30,
            )
        cls.containers = []

    async def asyncSetUp(self):
        self.registry = KeyValueStoreRegistry()
        self.adapters = []

    async def asyncTearDown(self):
        for adapter in reversed(self.adapters):
            await adapter.aclose()
        await self.registry.close()

    async def _adapter(self, settings, password=REDIS_PASSWORD):
        with patch.object(config, "key_value_store_allowed_networks", ["127.0.0.0/8"]):
            adapter = await self.registry.create_adapter(
                "redis",
                settings,
                password,
                connection_key=f"integration-{uuid4().hex}",
            )
        self.adapters.append(adapter)
        return adapter

    @staticmethod
    def _settings(port, **overrides):
        values = {
            "host": "127.0.0.1",
            "port": port,
            "tls": False,
            "allowInsecureLoopback": True,
            "timeoutSeconds": 1,
        }
        values.update(overrides)
        return RedisInstanceSettings.model_validate(values)

    async def test_authenticated_crud_database_ttl_and_scan_pagination(self):
        adapter = await self._adapter(self._settings(self.redis_port, database=0))
        options = KeyValueOperationOptions()
        prefix = f"yaata-integration/{uuid4().hex}/"
        self.assertTrue((await adapter.health()).healthy)

        missing_key = f"{prefix}missing"
        self.assertFalse((await adapter.get(missing_key, options)).found)
        self.assertFalse((await adapter.exists(missing_key, options)).exists)

        database_key = f"{prefix}database-value"
        await adapter.set(database_key, "database-zero", options)
        database_one = await self._adapter(self._settings(self.redis_port, database=1))
        await database_one.set(database_key, "database-one", options)
        self.assertEqual(
            (await adapter.get(database_key, options)).value, "database-zero"
        )
        self.assertEqual(
            (await database_one.get(database_key, options)).value, "database-one"
        )

        binary_options = KeyValueOperationOptions(encoding="base64")
        binary_key = f"{prefix}binary"
        await adapter.set(binary_key, "AP9yZWRpcw==", binary_options)
        self.assertEqual(
            (await adapter.get(binary_key, binary_options)).value, "AP9yZWRpcw=="
        )

        expiring_key = f"{prefix}expiring"
        await adapter.set(
            expiring_key,
            "temporary",
            KeyValueOperationOptions(ttlSeconds=1),
        )
        self.assertTrue((await adapter.get(expiring_key, options)).found)
        await asyncio.sleep(1.2)
        self.assertFalse((await adapter.get(expiring_key, options)).found)

        listed_prefix = f"{prefix}page/"
        expected = {f"{listed_prefix}key-{index}" for index in range(7)}
        for key in expected:
            await adapter.set(key, "value", options)
        actual = []
        cursor = None
        pages = 0
        cursor_scope = f"integration:{uuid4().hex}"
        while True:
            page = await adapter.list(
                listed_prefix,
                cursor,
                2,
                scope_prefix="",
                cursor_scope=cursor_scope,
            )
            self.assertLessEqual(len(page.keys), 2)
            actual.extend(page.keys)
            cursor = page.next_cursor
            pages += 1
            self.assertLessEqual(pages, 20)
            if cursor is None:
                break
        self.assertEqual(set(actual), expected)
        self.assertEqual(len(actual), len(expected))

        wrong_database = await self._adapter(
            self._settings(self.redis_port, database=2)
        )
        with self.assertRaises(KeyValueStoreError) as raised:
            await wrong_database.health()
        self.assertEqual(str(raised.exception), "The provider rejected the operation.")
        self.assertNotIn("DB index", str(raised.exception))

        wrong_password = "wrong-integration-password"
        unauthenticated = await self._adapter(
            self._settings(self.redis_port), password=wrong_password
        )
        with self.assertRaises(KeyValueStoreError) as raised:
            await unauthenticated.health()
        self.assertEqual(str(raised.exception), "The provider denied this operation.")
        self.assertNotIn(wrong_password, str(raised.exception))

        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            unused_port = listener.getsockname()[1]
        unreachable = await self._adapter(
            self._settings(unused_port, timeoutSeconds=0.2)
        )
        with self.assertRaises(KeyValueStoreError) as raised:
            await unreachable.health()
        self.assertEqual(str(raised.exception), "The provider is unavailable.")

    async def test_tls_verifies_the_server_certificate_and_hostname(self):
        settings = self._settings(
            self.redis_tls_port,
            tls=True,
            allowInsecureLoopback=False,
        )
        with patch.dict(os.environ, {"SSL_CERT_FILE": str(self.ca_certificate)}):
            adapter = await self._adapter(settings, password=None)
            self.assertTrue((await adapter.health()).healthy)

        with patch.dict(os.environ, {"SSL_CERT_FILE": str(self.untrusted_ca)}):
            untrusted = await self._adapter(settings, password=None)
            with self.assertRaises(KeyValueStoreError) as raised:
                await untrusted.health()
            self.assertEqual(str(raised.exception), "The provider is unavailable.")
            self.assertNotIn(str(self.untrusted_ca), str(raised.exception))


if __name__ == "__main__":
    unittest.main()
