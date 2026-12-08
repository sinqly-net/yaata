import importlib
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pydantic import ValidationError

SRC_PATH = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC_PATH))

STARTUP_CONFIG = """\
version: 1.0
host: https://startup.example/
oidc:
  issuer: https://identity.example/
  client_id: startup-client
  client_secret: startup-secret
db:
  user: startup-user
  password: startup-password
  host: localhost
  port: 5432
  database: yaata
  schema: public
"""

_startup_directory = tempfile.TemporaryDirectory()
_startup_config_path = Path(_startup_directory.name) / "startup.yaml"
_startup_config_path.write_text(STARTUP_CONFIG)
with patch.dict(os.environ, {"CONFIG_PATH": str(_startup_config_path)}):
    config_module = importlib.import_module("config")

VALID_CONFIG = """\
version: 1.0
host: https://yaata.example/
oidc:
  issuer: https://identity.example/
  client_id: client-id
  client_secret: secret
db:
  user: user
  password: password
  host: localhost
  port: 5432
  database: yaata
  schema: public
"""


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)

    def write_config(self, content: str, name: str = "config.yaml") -> Path:
        path = Path(self.directory.name) / name
        path.write_text(content)
        return path

    def test_loads_nested_yaml_and_uses_schema_defaults(self):
        config = config_module.load_config(str(self.write_config(VALID_CONFIG)))

        self.assertEqual(config.version, 1.0)
        self.assertEqual(str(config.host), "https://yaata.example/")
        self.assertEqual(config.oidc.client_id, "client-id")
        self.assertEqual(config.oidc.scopes, ["openid", "profile", "email"])
        self.assertEqual(config.db.options, "-c search-path=public")
        self.assertEqual(config.session.cookie_name, "session_id")
        self.assertEqual(config.session.lifetime_seconds, 8 * 60 * 60)
        self.assertEqual(config.debug.level.value, "DEBUG")
        self.assertEqual(config.key_value_store_allowed_networks, [])
        self.assertEqual(config.key_value_store_templates, [])
        self.assertFalse(hasattr(config, "kafka_brokers"))

    def test_key_value_store_template_endpoint_must_be_allowlisted(self):
        invalid_config = VALID_CONFIG + """\
key_value_store_allowed_networks:
  - 10.1.0.0/16
key_value_store_templates:
  - id: shared-consul
    providerId: consul
    displayName: Shared Consul
    storeKind: kv
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    allowedUserIds:
      - 12cdcb52-9011-4d16-b752-a22f8f2f25c1
    consul:
      baseUrl: https://192.0.2.10:8501
"""

        with self.assertRaises(ValidationError):
            config_module.load_config(str(self.write_config(invalid_config)))

    def test_allowed_template_loads_with_per_user_permissions_and_environment_reference(
        self,
    ):
        valid_config = VALID_CONFIG + """\
key_value_store_allowed_networks:
  - 10.1.0.0/16
key_value_store_encryption_key: "server-key-that-is-at-least-thirty-two-characters"
key_value_store_templates:
  - id: shared-consul
    providerId: consul
    displayName: Shared Consul
    storeKind: secret
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    allowedUserIds:
      - 12cdcb52-9011-4d16-b752-a22f8f2f25c1
    permissions:
      12cdcb52-9011-4d16-b752-a22f8f2f25c1:
        - get
        - health
    tokenEnv: CONSUL_SECRET_TOKEN
    consul:
      baseUrl: https://10.1.2.3:8501
"""

        config = config_module.load_config(str(self.write_config(valid_config)))

        self.assertEqual(
            config.key_value_store_templates[0]
            .permissions.values()
            .__iter__()
            .__next__(),
            ["get", "health"],
        )
        self.assertEqual(
            config.key_value_store_templates[0].token_env, "CONSUL_SECRET_TOKEN"
        )

    def test_redis_template_requires_allowlisted_address_and_uses_password_reference(
        self,
    ):
        redis_template = VALID_CONFIG + """\
key_value_store_allowed_networks:
  - 10.1.0.0/16
key_value_store_templates:
  - id: shared-redis
    providerId: redis
    displayName: Shared Redis
    storeKind: kv
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    allowedUserIds:
      - 12cdcb52-9011-4d16-b752-a22f8f2f25c1
    passwordEnv: REDIS_PASSWORD
    redis:
      host: 10.1.2.3
      port: 6379
      database: 2
      username: yaata-user
      tls: true
"""
        config = config_module.load_config(str(self.write_config(redis_template)))
        template = config.key_value_store_templates[0]
        self.assertEqual(template.redis.host, "10.1.2.3")
        self.assertEqual(template.password_env, "REDIS_PASSWORD")

        disallowed_template = redis_template.replace("10.1.2.3", "192.0.2.10")
        with self.assertRaises(ValidationError):
            config_module.load_config(
                str(self.write_config(disallowed_template, "disallowed-redis.yaml"))
            )

    def test_invalid_key_value_store_token_environment_name_is_rejected(self):
        invalid_config = VALID_CONFIG + """\
key_value_store_allowed_networks:
  - 10.1.0.0/16
key_value_store_templates:
  - id: shared-consul
    providerId: consul
    displayName: Shared Consul
    storeKind: secret
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    tokenEnv: invalid-name
    consul:
      baseUrl: https://10.1.2.3:8501
"""

        with self.assertRaises(ValidationError):
            config_module.load_config(str(self.write_config(invalid_config)))

    def test_key_value_store_template_ids_must_be_unique(self):
        template = """\
  - id: shared-consul
    providerId: consul
    displayName: Shared Consul
    storeKind: kv
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    allowedUserIds:
      - 12cdcb52-9011-4d16-b752-a22f8f2f25c1
    consul:
      baseUrl: https://10.1.2.3:8501
"""
        invalid_config = (
            VALID_CONFIG
            + "key_value_store_allowed_networks:\n  - 10.1.0.0/16\nkey_value_store_templates:\n"
            + template
            + template
        )

        with self.assertRaises(ValidationError):
            config_module.load_config(str(self.write_config(invalid_config)))

    def test_yaml_values_override_schema_defaults(self):
        custom_config = VALID_CONFIG + """\
session:
  cookie_name: custom-session
  cookie_secure: false
  lifetime_seconds: 900
debug:
  level: INFO
  format: "%(levelname)s %(message)s"
"""
        config = config_module.load_config(str(self.write_config(custom_config)))

        self.assertEqual(config.session.cookie_name, "custom-session")
        self.assertFalse(config.session.cookie_secure)
        self.assertEqual(config.session.lifetime_seconds, 900)
        self.assertEqual(config.debug.level.value, "INFO")
        self.assertEqual(config.debug.format, "%(levelname)s %(message)s")

    def test_invalid_settings_raise_validation_error(self):
        invalid_config = VALID_CONFIG.replace("port: 5432", "port: invalid")

        with self.assertRaises(ValidationError):
            config_module.load_config(str(self.write_config(invalid_config)))

    def test_empty_yaml_content_raises_config_error(self):
        from exceptions.config_error import ConfigError

        for content in ("", "{}\n", "null\n"):
            with self.subTest(content=content):
                path = self.write_config(content, f"empty-{len(content)}.yaml")
                with self.assertRaises(ConfigError):
                    config_module.load_config(str(path))

    def test_missing_file_raises_file_not_found_error(self):
        missing_path = Path(self.directory.name) / "missing.yaml"

        with self.assertRaises(FileNotFoundError):
            config_module.load_config(str(missing_path))

    def test_explicit_paths_are_independent(self):
        first_path = self.write_config(VALID_CONFIG, "first.yaml")
        second_config = VALID_CONFIG.replace(
            "host: https://yaata.example/", "host: https://second.example/"
        )
        second_path = self.write_config(second_config, "second.yaml")

        first = config_module.load_config(str(first_path))
        second = config_module.load_config(str(second_path))

        self.assertEqual(str(first.host), "https://yaata.example/")
        self.assertEqual(str(second.host), "https://second.example/")

    def test_environment_variables_do_not_override_yaml(self):
        path = self.write_config(VALID_CONFIG)

        with patch.dict(os.environ, {"VERSION": "2.0", "DB__PORT": "9999"}):
            config = config_module.load_config(str(path))

        self.assertEqual(config.version, 1.0)
        self.assertEqual(config.db.port, 5432)

    def test_environment_selects_startup_config_path(self):
        environment = os.environ.copy()
        environment["CONFIG_PATH"] = str(_startup_config_path)
        environment["PYTHONPATH"] = str(SRC_PATH)

        result = subprocess.run(
            [
                sys.executable,
                "-c",
                "import config; print(config.config.oidc.client_id)",
            ],
            check=True,
            capture_output=True,
            text=True,
            env=environment,
        )

        self.assertEqual(result.stdout.strip(), "startup-client")


if __name__ == "__main__":
    unittest.main()
