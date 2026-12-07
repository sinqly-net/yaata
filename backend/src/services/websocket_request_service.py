import asyncio
import ipaddress
import json
import socket
from typing import Any, Awaitable, Callable, Dict, Iterable, Optional
from urllib.parse import urlsplit

from fastapi import WebSocket, WebSocketDisconnect
from websockets.asyncio.client import ClientConnection, connect


MAX_MESSAGE_SIZE = 1024 * 1024
MAX_ACTIVE_CONNECTIONS = 32
_active_connections = asyncio.Semaphore(MAX_ACTIVE_CONNECTIONS)
_RESERVED_HEADERS = {
    "connection",
    "host",
    "origin",
    "sec-websocket-accept",
    "sec-websocket-extensions",
    "sec-websocket-key",
    "sec-websocket-protocol",
    "sec-websocket-version",
    "upgrade",
}


def _normalized_origin(
    value: Optional[str], *, allow_path: bool = False
) -> Optional[str]:
    if not value:
        return None
    try:
        parsed = urlsplit(value)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return None

    if (
        scheme not in {"http", "https"}
        or not hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or "?" in value
        or "#" in value
        or (not allow_path and parsed.path not in {"", "/"})
    ):
        return None

    hostname = hostname.lower()
    if ":" in hostname:
        hostname = f"[{hostname}]"
    if port == (80 if scheme == "http" else 443):
        port = None
    authority = hostname if port is None else f"{hostname}:{port}"
    return f"{scheme}://{authority}"


def is_allowed_origin(
    origin: Optional[str],
    allowed_origins: Iterable[str],
    public_host: Optional[str] = None,
) -> bool:
    if not origin:
        return False
    normalized_origin = _normalized_origin(origin)
    if normalized_origin is None:
        return False

    configured_origins = {
        normalized
        for allowed in allowed_origins
        if (normalized := _normalized_origin(allowed)) is not None
    }
    public_host_origin = _normalized_origin(public_host, allow_path=True)
    if public_host_origin:
        configured_origins.add(public_host_origin)
    return normalized_origin in configured_origins


def websocket_headers(value: Any) -> Dict[str, str]:
    headers: Dict[str, str] = {}
    entries = value.items() if isinstance(value, dict) else (
        (item.get("key", ""), item.get("value", ""))
        for item in value or []
        if isinstance(item, dict) and not item.get("disabled", False) and item.get("active", True) is not False
    )
    for key, header_value in entries:
        name = str(key).strip()
        if name and name.lower() not in _RESERVED_HEADERS and "\r" not in name and "\n" not in name:
            safe_value = str(header_value)
            if "\r" not in safe_value and "\n" not in safe_value:
                headers[name] = safe_value
    return headers


async def resolve_websocket_target(url: str, allowed_hosts: Iterable[str]) -> tuple[str, list[str], int]:
    try:
        parsed = urlsplit(url)
        port = parsed.port if parsed.port is not None else (443 if parsed.scheme.lower() == "wss" else 80)
    except ValueError as error:
        raise ValueError("Invalid WebSocket URL.") from error

    if parsed.scheme.lower() not in {"ws", "wss"} or not parsed.hostname:
        raise ValueError("Please enter a valid ws:// or wss:// URL.")
    if port < 1 or port > 65535:
        raise ValueError("Invalid WebSocket port.")
    if parsed.username or parsed.password or parsed.fragment:
        raise ValueError("Credentials and fragments are not allowed in WebSocket URLs.")

    hostname = parsed.hostname.rstrip(".").lower()
    host_allowlist = {host.rstrip(".").lower() for host in allowed_hosts}
    explicitly_allowed = hostname in host_allowlist

    try:
        addresses = await asyncio.get_running_loop().getaddrinfo(
            hostname,
            port,
            type=socket.SOCK_STREAM,
        )
    except OSError as error:
        raise ValueError("Target server could not be resolved.") from error
    if not addresses:
        raise ValueError("Target server could not be resolved.")

    resolved_addresses = []
    for address in addresses:
        ip_address = ipaddress.ip_address(address[4][0].split("%", 1)[0])
        if not explicitly_allowed and not ip_address.is_global:
            raise ValueError("Private and local WebSocket targets are not allowed.")
        resolved_addresses.append((address[0], str(ip_address)))

    # Pin the validated DNS result; the TLS server name and WebSocket Host remain the URL hostname.
    ordered_addresses = sorted(set(resolved_addresses), key=lambda address: address[0] != socket.AF_INET)
    return url, [address for _, address in ordered_addresses[:4]], port


async def open_upstream(url: str, resolved_ip: str, port: int, headers: Dict[str, str]) -> ClientConnection:
    parsed = urlsplit(url)
    connection_options: Dict[str, Any] = {
        "host": resolved_ip,
        "port": port,
    }
    if parsed.scheme.lower() == "wss":
        connection_options["server_hostname"] = parsed.hostname
    return await connect(
        url,
        additional_headers=headers,
        proxy=None,
        open_timeout=10,
        close_timeout=5,
        ping_interval=20,
        ping_timeout=20,
        max_size=MAX_MESSAGE_SIZE,
        max_queue=16,
        **connection_options,
    )


async def relay_messages(
    client: WebSocket,
    upstream: ClientConnection,
    resolve_message: Optional[Callable[[str], Awaitable[str]]] = None,
) -> None:
    send_lock = asyncio.Lock()

    async def send_event(event: Dict[str, Any]) -> None:
        async with send_lock:
            await client.send_json(event)

    async def browser_to_upstream() -> None:
        try:
            while True:
                raw_message = await client.receive_text()
                if len(raw_message.encode("utf-8")) > MAX_MESSAGE_SIZE:
                    await send_event({"type": "error", "message": "Messages are limited to 1 MiB."})
                    continue
                try:
                    event = json.loads(raw_message)
                except json.JSONDecodeError:
                    await send_event({"type": "error", "message": "Invalid message format."})
                    continue
                if not isinstance(event, dict) or event.get("type") != "send" or not isinstance(event.get("message"), str):
                    await send_event({"type": "error", "message": "Only text messages are supported."})
                    continue
                message = event["message"]
                if resolve_message:
                    message = await resolve_message(message)
                await upstream.send(message)
        except (WebSocketDisconnect, RuntimeError):
            return

    async def upstream_to_browser() -> None:
        try:
            async for message in upstream:
                if isinstance(message, bytes):
                    await send_event({"type": "error", "message": "Binary messages are not supported."})
                    continue
                await send_event({"type": "message", "message": message})
            await send_event({
                "type": "closed",
                "code": upstream.close_code,
                "reason": (upstream.close_reason or "")[:256],
            })
        except Exception:
            await send_event({"type": "error", "message": "Connection to the target server was interrupted."})

    tasks = set()
    try:
        await send_event({"type": "connected"})
        browser_task = asyncio.create_task(browser_to_upstream())
        upstream_task = asyncio.create_task(upstream_to_browser())
        tasks = {browser_task, upstream_task}
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            try:
                task.result()
            except Exception:
                pass
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        try:
            await upstream.close()
        except Exception:
            pass