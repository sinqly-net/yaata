import codecs
import json
import time
import uuid
from datetime import datetime
from typing import AsyncIterator, Dict, Any, List, Optional
from uuid import UUID

import anyio
import httpx
from fastapi import HTTPException
from sqlalchemy import select, desc
from sqlalchemy.ext.asyncio import AsyncSession

from models.collection_environment import CollectionEnvironment
from models.request import Request as DBRequest
from models.request_history import RequestHistory
from schemas.request_execute import RequestExecuteDTO
from schemas.request_history import RequestHistoryDTO
from services.variable_resolver import VariableResolver
from utils.workspace_permissions import get_collection_id_for_folder, require_folder_access


STREAM_REQUEST_TIMEOUT = 30.0


class RequestExecutionService:
    @staticmethod
    def _normalize_headers(headers_input: Optional[Any]) -> Dict[str, str]:
        normalized: Dict[str, str] = {}
        if not headers_input:
            return normalized

        if isinstance(headers_input, list):
            for item in headers_input:
                if isinstance(item, dict):
                    # Check if disabled is True or active is False
                    if item.get("disabled", False) is True:
                        continue
                    if item.get("active", True) is False:
                        continue
                    key = str(item.get("key", "")).strip()
                    val = str(item.get("value", ""))
                    if key:
                        normalized[key] = val
        elif isinstance(headers_input, dict):
            for k, v in headers_input.items():
                if k:
                    normalized[str(k)] = str(v)
        return normalized

    @staticmethod
    def _normalize_query_params(params_input: Optional[Any]) -> List[tuple[str, str]]:
        normalized: List[tuple[str, str]] = []
        if not params_input:
            return normalized

        if isinstance(params_input, list):
            for item in params_input:
                if isinstance(item, dict):
                    if item.get("disabled", False) is True:
                        continue
                    if item.get("active", True) is False:
                        continue
                    key = str(item.get("key", "")).strip()
                    val = str(item.get("value", ""))
                    if key:
                        normalized.append((key, val))
        elif isinstance(params_input, dict):
            for k, v in params_input.items():
                if k:
                    normalized.append((str(k), str(v)))
        return normalized

    @classmethod
    async def _prepare_request(
        cls,
        dto: RequestExecuteDTO,
        db: AsyncSession,
        user_id: Optional[UUID] = None
    ) -> tuple[DBRequest, str, str, Dict[str, Any]]:
        if not dto.id:
            raise HTTPException(status_code=400, detail="A saved request ID is required")
        if not user_id:
            raise HTTPException(status_code=403, detail="Not authorized to execute this request")

        db_req = await db.get(DBRequest, dto.id)
        if not db_req:
            raise HTTPException(status_code=404, detail="Request not found")
        if (db_req.request_type or "http") != "http":
            raise HTTPException(status_code=400, detail="Only HTTP requests can use the HTTP execution endpoint")
        await require_folder_access(db_req.folder_id, user_id, db, write=True)

        var_cache: Dict[str, Optional[RequestHistory]] = {}
        environment_variables: Dict[str, str] = {}
        if dto.environment_id:
            collection_id = await get_collection_id_for_folder(db_req.folder_id, db)
            environment_result = await db.execute(
                select(CollectionEnvironment).where(
                    CollectionEnvironment.id == dto.environment_id,
                    CollectionEnvironment.collection_id == collection_id,
                    CollectionEnvironment.user_id == user_id,
                )
            )
            environment = environment_result.scalar_one_or_none()
            if not environment:
                raise HTTPException(status_code=400, detail="Environment not found for this collection")
            environment_variables = await VariableResolver.resolve_environment_variables(
                environment.variables or {}, db, var_cache, user_id
            )

        # Dynamic variable resolution across other requests' results
        resolved_url = await VariableResolver.resolve_text(dto.url, db, var_cache, user_id, environment_variables)
        resolved_headers = await VariableResolver.resolve_structure(dto.headers, db, var_cache, user_id, environment_variables)
        resolved_params = await VariableResolver.resolve_structure(dto.query_params, db, var_cache, user_id, environment_variables)
        resolved_body = await VariableResolver.resolve_structure(dto.body, db, var_cache, user_id, environment_variables)

        url = resolved_url.strip()
        if not url.startswith("http://") and not url.startswith("https://"):
            url = f"http://{url}"

        method = dto.method.upper() if dto.method else "GET"
        headers = cls._normalize_headers(resolved_headers)
        params = cls._normalize_query_params(resolved_params)

        body_data = resolved_body
        json_payload = None
        content_payload = None

        if body_data is not None and method not in ["GET", "HEAD"]:
            if isinstance(body_data, (dict, list)):
                json_payload = body_data
            elif isinstance(body_data, str) and body_data.strip():
                try:
                    json_payload = json.loads(body_data)
                except Exception:
                    content_payload = body_data.encode("utf-8")

        req_kwargs: Dict[str, Any] = {"headers": headers, "params": params}
        if json_payload is not None:
            req_kwargs["json"] = json_payload
        elif content_payload is not None:
            req_kwargs["content"] = content_payload
        return db_req, method, url, req_kwargs

    @classmethod
    async def execute_request(
        cls,
        dto: RequestExecuteDTO,
        db: AsyncSession,
        user_id: Optional[UUID] = None
    ) -> RequestHistoryDTO:
        db_req, method, url, req_kwargs = await cls._prepare_request(dto, db, user_id)
        start_time = time.perf_counter()
        duration_ms = 0

        ok = False
        status_code = 0
        status_text = ""
        res_headers: Dict[str, str] = {}
        res_body: Any = None
        res_error: Any = None

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
                response = await client.request(method, url, **req_kwargs)

                duration_ms = int((time.perf_counter() - start_time) * 1000)
                status_code = response.status_code
                status_text = response.reason_phrase or str(status_code)
                ok = 200 <= status_code < 400

                res_headers = dict(response.headers)

                res_body = cls._response_body(response)

        except Exception as ex:
            duration_ms = int((time.perf_counter() - start_time) * 1000)
            ok = False
            status_code = 0
            status_text = "Error"
            res_error = {
                "message": str(ex),
                "type": type(ex).__name__
            }

        return await cls._save_result(
            dto, db, db_req, method, ok, status_code, status_text,
            res_headers, res_body, res_error, duration_ms,
        )

    @staticmethod
    def _response_body(response: httpx.Response) -> Any:
        try:
            return response.json()
        except Exception:
            try:
                return response.text
            except Exception:
                return str(response.content[:1000])

    @staticmethod
    async def _save_result(
        dto: RequestExecuteDTO,
        db: AsyncSession,
        db_req: DBRequest,
        method: str,
        ok: bool,
        status_code: int,
        status_text: str,
        res_headers: Dict[str, str],
        res_body: Any,
        res_error: Any,
        duration_ms: int,
    ) -> RequestHistoryDTO:
        # Snapshot of the request configuration
        request_snapshot = {
            "id": str(dto.id) if dto.id else None,
            "name": dto.name,
            "url": dto.url,
            "method": method,
            "headers": dto.headers,
            "query_params": dto.query_params,
            "body": dto.body,
        }

        RequestExecutionService._update_request(dto, db_req, method)
        target_request_id = db_req.id

        history_entry = RequestHistory(
            id=uuid.uuid4(),
            ok=ok,
            status=status_code,
            status_text=status_text,
            headers=res_headers,
            body=res_body,
            error=res_error,
            request_data=request_snapshot,
            duration_ms=duration_ms,
            request_id=target_request_id,
            created_at=datetime.now(),
            updated_at=datetime.now(),
        )

        db.add(history_entry)
        await db.commit()
        await db.refresh(history_entry)

        return RequestHistoryDTO(
            id=history_entry.id,
            ok=history_entry.ok,
            status=history_entry.status,
            status_text=history_entry.status_text,
            headers=history_entry.headers,
            body=history_entry.body,
            error=history_entry.error,
            request_data=history_entry.request_data,
            duration_ms=history_entry.duration_ms,
            request_id=history_entry.request_id,
            created_at=history_entry.created_at,
            updated_at=history_entry.updated_at,
        )

    @staticmethod
    def _update_request(dto: RequestExecuteDTO, db_req: DBRequest, method: str) -> None:
        db_req.url = dto.url
        db_req.method = method
        db_req.headers = dto.headers
        db_req.query_params = dto.query_params
        db_req.body = dto.body
        db_req.updated_at = datetime.now()

    @classmethod
    async def prepare_stream(
        cls, dto: RequestExecuteDTO, db: AsyncSession, user_id: UUID
    ) -> AsyncIterator[str]:
        # Perform permission checks and variable resolution before sending HTTP headers.
        prepared = await cls._prepare_request(dto, db, user_id)
        return cls._stream_request(dto, db, *prepared)

    @classmethod
    async def _stream_request(
        cls,
        dto: RequestExecuteDTO,
        db: AsyncSession,
        db_req: DBRequest,
        method: str,
        url: str,
        req_kwargs: Dict[str, Any],
    ) -> AsyncIterator[str]:
        def frame(data: Dict[str, Any]) -> str:
            return json.dumps(data, ensure_ascii=False) + "\n"

        start_time = time.perf_counter()
        client = None
        response = None
        try:
            client = httpx.AsyncClient(follow_redirects=True, timeout=STREAM_REQUEST_TIMEOUT)
            try:
                try:
                    request = client.build_request(method, url, **req_kwargs)
                    response = await client.send(request, stream=True)
                except Exception as ex:
                    result = await cls._save_result(
                        dto, db, db_req, method, False, 0, "Error", {}, None,
                        {"message": str(ex), "type": type(ex).__name__},
                        int((time.perf_counter() - start_time) * 1000),
                    )
                    yield frame({"type": "result", "result": result.model_dump(mode="json")})
                    return
                content_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
                if content_type == "text/event-stream":
                    cls._update_request(dto, db_req, method)
                    await db.commit()
                    # No history will be written; release the database connection
                    # rather than holding a transaction for the lifetime of SSE.
                    await db.close()
                    # HTTPX uses the request's timeout extension when it starts
                    # reading the body. Only SSE is allowed to be idle forever.
                    response.request.extensions["timeout"]["read"] = None
                    yield frame({"type": "start", "status_code": response.status_code, "headers": dict(response.headers)})
                    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
                    async for chunk in response.aiter_bytes():
                        for offset in range(0, len(chunk), 16 * 1024):
                            text = decoder.decode(chunk[offset:offset + 16 * 1024])
                            if text:
                                yield frame({"type": "chunk", "data": text})
                    text = decoder.decode(b"", final=True)
                    if text:
                        yield frame({"type": "chunk", "data": text})
                    yield frame({"type": "end"})
                else:
                    try:
                        await response.aread()
                        ok = 200 <= response.status_code < 400
                        status_code = response.status_code
                        status_text = response.reason_phrase or str(status_code)
                        headers = dict(response.headers)
                        body = cls._response_body(response)
                        error = None
                    except Exception as ex:
                        ok, status_code, status_text, headers, body = False, 0, "Error", {}, None
                        error = {"message": str(ex), "type": type(ex).__name__}
                    duration_ms = int((time.perf_counter() - start_time) * 1000)
                    result = await cls._save_result(
                        dto, db, db_req, method, ok, status_code, status_text,
                        headers, body, error, duration_ms,
                    )
                    yield frame({"type": "result", "result": result.model_dump(mode="json")})
            finally:
                with anyio.CancelScope(shield=True):
                    try:
                        if response is not None:
                            await response.aclose()
                    finally:
                        await client.aclose()
        except Exception as ex:
            yield frame({"type": "error", "message": str(ex)})

    @staticmethod
    async def get_history_for_request(
        request_id: UUID,
        db: AsyncSession,
        user_id: Optional[UUID] = None,
        limit: int = 50
    ) -> List[RequestHistoryDTO]:
        db_req = await db.get(DBRequest, request_id)
        if not db_req:
            raise HTTPException(status_code=404, detail="Request not found")
        if not user_id:
            raise HTTPException(status_code=403, detail="Not authorized to access this request")
        await require_folder_access(db_req.folder_id, user_id, db)

        stmt = (
            select(RequestHistory)
            .where(RequestHistory.request_id == request_id)
            .order_by(desc(RequestHistory.created_at))
            .limit(limit)
        )
        res = await db.execute(stmt)
        entries = res.scalars().all()

        return [
            RequestHistoryDTO(
                id=item.id,
                ok=item.ok,
                status=item.status,
                status_text=item.status_text,
                headers=item.headers,
                body=item.body,
                error=item.error,
                request_data=item.request_data,
                duration_ms=item.duration_ms,
                request_id=item.request_id,
                created_at=item.created_at,
                updated_at=item.updated_at,
            )
            for item in entries
        ]

    @staticmethod
    async def get_history_by_id(
        history_id: UUID,
        db: AsyncSession,
        user_id: Optional[UUID] = None,
    ) -> Optional[RequestHistoryDTO]:
        item = await db.get(RequestHistory, history_id)
        if not item:
            return None
        db_req = await db.get(DBRequest, item.request_id)
        if not db_req:
            return None
        if not user_id:
            raise HTTPException(status_code=403, detail="Not authorized to access this request")
        await require_folder_access(db_req.folder_id, user_id, db)

        return RequestHistoryDTO(
            id=item.id,
            ok=item.ok,
            status=item.status,
            status_text=item.status_text,
            headers=item.headers,
            body=item.body,
            error=item.error,
            request_data=item.request_data,
            duration_ms=item.duration_ms,
            request_id=item.request_id,
            created_at=item.created_at,
            updated_at=item.updated_at,
        )
