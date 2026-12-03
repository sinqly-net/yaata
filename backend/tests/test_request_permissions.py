import unittest
import uuid
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from models.request import Request as DBRequest
from schemas.request_execute import RequestExecuteDTO
from services.request_execution_service import RequestExecutionService
from services.variable_resolver import VariableResolver


class TestRequestPermissions(unittest.IsolatedAsyncioTestCase):
    async def test_execution_requires_saved_request_id(self):
        db = AsyncMock()
        dto = RequestExecuteDTO(url="https://example.com")

        with self.assertRaises(HTTPException) as error:
            await RequestExecutionService.execute_request(dto, db, uuid.uuid4())

        self.assertEqual(error.exception.status_code, 400)
        db.get.assert_not_awaited()

    async def test_execution_requires_write_access_before_resolving_variables(self):
        user_id = uuid.uuid4()
        folder_id = uuid.uuid4()
        request = DBRequest(id=uuid.uuid4(), folder_id=folder_id)
        db = AsyncMock()
        db.get.return_value = request
        dto = RequestExecuteDTO(id=request.id, url="https://example.com")
        denied = HTTPException(status_code=403, detail="No workspace write access")

        with patch(
            "services.request_execution_service.require_folder_access",
            new_callable=AsyncMock,
            side_effect=denied,
        ) as require_access, patch.object(
            VariableResolver, "resolve_text", new_callable=AsyncMock
        ) as resolve_text:
            with self.assertRaises(HTTPException) as error:
                await RequestExecutionService.execute_request(dto, db, user_id)

        self.assertIs(error.exception, denied)
        require_access.assert_awaited_once_with(folder_id, user_id, db, write=True)
        resolve_text.assert_not_awaited()

    async def test_history_requires_read_access(self):
        user_id = uuid.uuid4()
        request = DBRequest(id=uuid.uuid4(), folder_id=uuid.uuid4())
        db = AsyncMock()
        db.get.return_value = request
        denied = HTTPException(status_code=403, detail="No workspace read access")

        with patch(
            "services.request_execution_service.require_folder_access",
            new_callable=AsyncMock,
            side_effect=denied,
        ) as require_access:
            with self.assertRaises(HTTPException) as error:
                await RequestExecutionService.get_history_for_request(
                    request.id, db, user_id
                )

        self.assertIs(error.exception, denied)
        require_access.assert_awaited_once_with(request.folder_id, user_id, db)
        db.execute.assert_not_awaited()

    async def test_variable_reference_without_read_access_is_not_resolved(self):
        user_id = uuid.uuid4()
        request = DBRequest(id=uuid.uuid4(), folder_id=uuid.uuid4())
        db = AsyncMock()
        db.get.return_value = request
        denied = HTTPException(status_code=403, detail="No workspace read access")

        with patch(
            "services.variable_resolver.require_folder_access",
            new_callable=AsyncMock,
            side_effect=denied,
        ) as require_access:
            history = await VariableResolver._get_latest_history_for_ref(
                str(request.id), db, {}, user_id
            )

        self.assertIsNone(history)
        require_access.assert_awaited_once_with(request.folder_id, user_id, db)
        db.execute.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()