import asyncio
import base64
import binascii
import secrets
import time
from dataclasses import dataclass
from typing import List, Optional

from redis.asyncio import Redis
from redis.backoff import NoBackoff
from redis.exceptions import (
    AuthenticationError,
    RedisError,
    ResponseError,
    TimeoutError as RedisTimeoutError,
)
from redis.retry import Retry

from schemas.key_value_store import (
    KeyValueEncoding,
    KeyValueOperationResult,
    KeyValueStoreCapabilities,
    KeyValueStoreKind,
    RedisInstanceSettings,
    validate_relative_store_path,
)
from services.key_value_store import (
    MAX_CONCURRENT_OPERATIONS_PER_INSTANCE,
    KeyValueStoreError,
)

MAX_VALUE_BYTES = 512 * 1024
MAX_PENDING_KEYS = 10_000
MAX_PENDING_BYTES = 512 * 1024
MAX_CURSOR_STATES = 1_000
MAX_CURSOR_BUFFER_BYTES = 10 * 1024 * 1024
CURSOR_TTL_SECONDS = 300
MAX_SCAN_CALLS_PER_PAGE = 16


@dataclass
class RedisScanState:
    scope: str
    redis_cursor: int
    pending_keys: List[str]
    expires_at: float

    @property
    def pending_bytes(self) -> int:
        return sum(len(key.encode("utf-8")) for key in self.pending_keys)


class RedisScanCursorStore:
    """Short-lived opaque cursors and bounded SCAN overflow buffers."""

    def __init__(self):
        self._states: dict[str, RedisScanState] = {}
        self._lock = asyncio.Lock()
        self._buffered_bytes = 0

    def _remove(self, token: str) -> None:
        state = self._states.pop(token, None)
        if state is not None:
            self._buffered_bytes -= state.pending_bytes

    def _expire(self) -> None:
        now = time.monotonic()
        for token, state in list(self._states.items()):
            if state.expires_at <= now:
                self._remove(token)

    async def get(self, token: str, scope: str) -> RedisScanState:
        async with self._lock:
            self._expire()
            state = self._states.get(token)
            if state is None or state.scope != scope:
                raise KeyValueStoreError(
                    "invalid_request", "The list cursor is invalid or expired.", 400
                )
            return RedisScanState(
                state.scope,
                state.redis_cursor,
                list(state.pending_keys),
                state.expires_at,
            )

    async def save(
        self,
        state: RedisScanState,
        *,
        previous_token: Optional[str] = None,
    ) -> str:
        pending_bytes = state.pending_bytes
        if (
            len(state.pending_keys) > MAX_PENDING_KEYS
            or pending_bytes > MAX_PENDING_BYTES
        ):
            raise KeyValueStoreError(
                "provider_response_too_large",
                "The provider response exceeds the configured limit.",
                502,
            )
        async with self._lock:
            self._expire()
            previous = self._states.get(previous_token) if previous_token else None
            existing_bytes = previous.pending_bytes if previous else 0
            if len(self._states) >= MAX_CURSOR_STATES and previous is None:
                raise KeyValueStoreError(
                    "capacity_exceeded", "The store service is at capacity.", 503
                )
            if (
                self._buffered_bytes - existing_bytes + pending_bytes
                > MAX_CURSOR_BUFFER_BYTES
            ):
                raise KeyValueStoreError(
                    "capacity_exceeded", "The store service is at capacity.", 503
                )
            token = secrets.token_urlsafe(24)
            state.expires_at = time.monotonic() + CURSOR_TTL_SECONDS
            self._states[token] = state
            self._buffered_bytes += pending_bytes
            if previous_token:
                self._remove(previous_token)
            return token

    async def delete(self, token: str) -> None:
        async with self._lock:
            self._remove(token)

    async def clear(self) -> None:
        async with self._lock:
            self._states.clear()
            self._buffered_bytes = 0


class RedisKeyValueStoreAdapter:
    provider_id = "redis"

    def __init__(
        self,
        settings: RedisInstanceSettings,
        password: Optional[str] = None,
        *,
        client=None,
        limiter: Optional[asyncio.Semaphore] = None,
        global_limiter: Optional[asyncio.Semaphore] = None,
        cursor_store: Optional[RedisScanCursorStore] = None,
    ):
        self.settings = settings
        self.limiter = limiter
        self.global_limiter = global_limiter
        self.cursor_store = cursor_store or RedisScanCursorStore()
        self.client = client or self._create_client(password)
        self.capabilities = KeyValueStoreCapabilities(
            get=True,
            set=True,
            delete=True,
            exists=True,
            list=True,
            health=True,
            ttl=True,
            versions=False,
            conditionalWrite=False,
            binaryValues=True,
            storeKind=KeyValueStoreKind.KV,
        )

    def _create_client(self, password: Optional[str]) -> Redis:
        connection_options = {
            "host": self.settings.host,
            "port": self.settings.port,
            "db": self.settings.database,
            "username": self.settings.username,
            "password": password,
            "socket_connect_timeout": self.settings.timeout_seconds,
            "socket_timeout": self.settings.timeout_seconds,
            "max_connections": MAX_CONCURRENT_OPERATIONS_PER_INSTANCE,
            "decode_responses": False,
            "retry": Retry(NoBackoff(), retries=0),
            "retry_on_timeout": False,
            "ssl": self.settings.tls,
        }
        if self.settings.tls:
            connection_options.update(
                ssl_cert_reqs="required",
                ssl_check_hostname=True,
            )
        return Redis(**connection_options)

    async def _command(self, method: str, *args, **kwargs):
        try:
            if self.global_limiter is not None:
                async with self.global_limiter:
                    return await self._command_with_instance_limit(
                        method, *args, **kwargs
                    )
            return await self._command_with_instance_limit(method, *args, **kwargs)
        except AuthenticationError as error:
            raise KeyValueStoreError(
                "provider_forbidden", "The provider denied this operation.", 403
            ) from error
        except (TimeoutError, asyncio.TimeoutError, RedisTimeoutError) as error:
            raise KeyValueStoreError(
                "timeout", "The provider operation timed out.", 504
            ) from error
        except ResponseError as error:
            raise KeyValueStoreError(
                "invalid_request", "The provider rejected the operation.", 400
            ) from error
        except RedisError as error:
            raise KeyValueStoreError(
                "provider_unavailable", "The provider is unavailable.", 502
            ) from error

    async def _command_with_instance_limit(self, method: str, *args, **kwargs):
        if self.limiter is not None:
            async with self.limiter:
                return await getattr(self.client, method)(*args, **kwargs)
        return await getattr(self.client, method)(*args, **kwargs)

    async def health(self) -> KeyValueOperationResult:
        return KeyValueOperationResult(healthy=bool(await self._command("ping")))

    async def get(self, key: str, options) -> KeyValueOperationResult:
        value = await self._command("get", key)
        if value is None:
            return KeyValueOperationResult(found=False)
        if len(value) > MAX_VALUE_BYTES:
            raise KeyValueStoreError(
                "value_too_large",
                "The provider response exceeds the configured limit.",
                502,
            )
        if options.encoding == KeyValueEncoding.BASE64:
            result = base64.b64encode(value).decode("ascii")
        else:
            try:
                result = value.decode("utf-8")
            except UnicodeDecodeError as error:
                raise KeyValueStoreError(
                    "provider_response_invalid",
                    "The provider returned an invalid response.",
                    502,
                ) from error
        return KeyValueOperationResult(
            found=True,
            value=result,
            encoding=options.encoding,
        )

    async def set(self, key: str, value: str, options) -> KeyValueOperationResult:
        ttl_seconds = options.ttl_seconds
        if ttl_seconds is not None and (
            type(ttl_seconds) is not int or not 1 <= ttl_seconds <= 31_536_000
        ):
            raise KeyValueStoreError(
                "invalid_request", "The expiration time is invalid.", 400
            )
        if options.encoding == KeyValueEncoding.BASE64:
            try:
                content = base64.b64decode(value, validate=True)
            except (binascii.Error, ValueError) as error:
                raise KeyValueStoreError(
                    "invalid_request", "The value encoding is invalid.", 400
                ) from error
        else:
            content = value.encode("utf-8")
        if len(content) > MAX_VALUE_BYTES:
            raise KeyValueStoreError(
                "value_too_large", "The value exceeds the configured limit.", 413
            )
        set_options = {"ex": ttl_seconds} if ttl_seconds is not None else {}
        stored = await self._command("set", key, content, **set_options)
        return KeyValueOperationResult(found=bool(stored))

    async def delete(self, key: str, options) -> KeyValueOperationResult:
        deleted = await self._command("delete", key)
        return KeyValueOperationResult(deleted=bool(deleted))

    async def exists(self, key: str, options) -> KeyValueOperationResult:
        found = await self._command("exists", key)
        return KeyValueOperationResult(exists=bool(found))

    @staticmethod
    def _escape_glob_prefix(prefix: str) -> bytes:
        escaped = "".join(
            "\\" + character if character in "\\*?[]" else character
            for character in prefix
        )
        return f"{escaped}*".encode("utf-8")

    @staticmethod
    def _relative_key(key: bytes, scope_prefix: bytes) -> Optional[str]:
        if not key.startswith(scope_prefix):
            return None
        relative = key[len(scope_prefix) :]
        try:
            decoded = relative.decode("utf-8")
            validate_relative_store_path(decoded)
        except (UnicodeDecodeError, ValueError):
            return None
        return decoded

    async def list(
        self,
        prefix: str,
        cursor: Optional[str],
        limit: int,
        *,
        scope_prefix: str,
        cursor_scope: str,
    ) -> KeyValueOperationResult:
        if not prefix or not prefix.startswith(scope_prefix):
            raise KeyValueStoreError(
                "invalid_request", "A relative list prefix is required.", 400
            )
        try:
            validate_relative_store_path(prefix)
            validate_relative_store_path(scope_prefix, allow_empty=True)
        except ValueError as error:
            raise KeyValueStoreError(
                "invalid_request", "The list prefix is invalid.", 400
            ) from error
        state = await self.cursor_store.get(cursor, cursor_scope) if cursor else None
        redis_cursor = state.redis_cursor if state else 0
        scan_complete = state is not None and redis_cursor == 0
        pending = list(state.pending_keys) if state else []
        old_cursor = cursor
        result: List[str] = []
        result_bytes = 0
        scan_calls = 0
        scope_bytes = scope_prefix.encode("utf-8")
        match = self._escape_glob_prefix(prefix)
        pending_bytes = sum(len(key.encode("utf-8")) for key in pending)

        while len(result) < limit and scan_calls < MAX_SCAN_CALLS_PER_PAGE:
            while pending and len(result) < limit:
                key = pending.pop(0)
                result.append(key)
                result_bytes += len(key.encode("utf-8"))
            if len(result) >= limit or scan_complete:
                break
            next_cursor, keys = await self._command(
                "scan",
                cursor=redis_cursor,
                match=match,
                count=max(1, limit - len(result)),
            )
            scan_calls += 1
            try:
                redis_cursor = int(next_cursor)
                if redis_cursor < 0:
                    raise ValueError("negative Redis cursor")
            except (TypeError, ValueError) as error:
                raise KeyValueStoreError(
                    "provider_response_invalid",
                    "The provider returned an invalid response.",
                    502,
                ) from error
            scan_complete = redis_cursor == 0
            for key in keys:
                raw_key = key.encode("utf-8") if isinstance(key, str) else bytes(key)
                relative = self._relative_key(raw_key, scope_bytes)
                if relative is not None and raw_key.startswith(prefix.encode("utf-8")):
                    relative_bytes = len(relative.encode("utf-8"))
                    if len(result) < limit:
                        result.append(relative)
                        result_bytes += relative_bytes
                    else:
                        pending.append(relative)
                        pending_bytes += relative_bytes
                        if (
                            len(pending) > MAX_PENDING_KEYS
                            or pending_bytes > MAX_PENDING_BYTES
                        ):
                            raise KeyValueStoreError(
                                "provider_response_too_large",
                                "The provider response exceeds the configured limit.",
                                502,
                            )
            if result_bytes > MAX_VALUE_BYTES:
                raise KeyValueStoreError(
                    "provider_response_too_large",
                    "The provider response exceeds the configured limit.",
                    502,
                )

        if redis_cursor != 0 or pending:
            next_token = await self.cursor_store.save(
                RedisScanState(cursor_scope, redis_cursor, pending, 0),
                previous_token=old_cursor,
            )
        else:
            next_token = None
            if old_cursor:
                await self.cursor_store.delete(old_cursor)
        return KeyValueOperationResult(keys=result, nextCursor=next_token)

    async def aclose(self) -> None:
        close = getattr(self.client, "aclose", None)
        if close is not None:
            await close()
