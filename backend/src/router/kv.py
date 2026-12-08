import logging
import os
import uuid
from contextlib import suppress
from datetime import datetime
from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from config import config
from models import KeyValueStoreInstance, KeyValueStorePathSelection, User, get_db
from schemas.key_value_store import (
    ConsulInstanceSettings,
    KeyValueOperation,
    KeyValueOperationRequest,
    KeyValueOperationResponse,
    KeyValueOperationResult,
    KeyValuePath,
    KeyValuePathSelectionUpdate,
    KeyValueStoreAccessGrant,
    KeyValueStoreInstanceCreate,
    KeyValueStoreInstanceDTO,
    KeyValueStoreInstanceUpdate,
    KeyValueStoreKind,
    KeyValueStoreTemplateDTO,
    RedisInstanceSettings,
    VaultInstanceSettings,
)
from services.key_value_store import (
    KeyValueStoreError,
    decrypt_credential,
    encrypt_credential,
    execute_provider_operation,
    key_value_store_registry,
    operation_permissions,
    resolve_scoped_prefix,
    template_permissions,
    resolve_scoped_key,
    sanitize_provider_error,
    validate_provider_network,
    workspace_templates,
)
from utils.current_user import get_current_user
from utils.workspace_permissions import require_workspace_access

logger = logging.getLogger(__name__)


class KeyValueStoreRoute(APIRoute):
    def get_route_handler(self):
        original_handler = super().get_route_handler()

        async def route_handler(request: Request):
            try:
                return await original_handler(request)
            except RequestValidationError:
                return JSONResponse(
                    status_code=422,
                    content={"detail": "Invalid key-value store request"},
                )

        return route_handler


router = APIRouter(
    prefix="/kv", tags=["KEY_VALUE_STORES"], route_class=KeyValueStoreRoute
)


def _http_error(error: KeyValueStoreError) -> HTTPException:
    error = sanitize_provider_error(error)
    return HTTPException(
        status_code=error.status_code,
        detail={"code": error.code, "message": error.message},
    )


def _serialize_paths(paths) -> List[dict]:
    return [
        KeyValuePath.model_validate(path).model_dump(mode="json", by_alias=True)
        for path in paths
    ]


def _template_for_instance(instance: KeyValueStoreInstance, user_id: UUID):
    if not instance.template_id:
        return None
    template = next(
        (
            item
            for item in config.key_value_store_templates
            if item.id == instance.template_id
        ),
        None,
    )
    if template is None or template.workspace_id != instance.workspace_id:
        raise KeyValueStoreError(
            "configuration_required",
            "The configured store template is no longer available.",
            409,
        )
    if user_id not in template.allowed_user_ids:
        raise KeyValueStoreError(
            "forbidden", "This store template is not available to this user.", 403
        )
    return template


def _effective_operations(instance: KeyValueStoreInstance, user_id: UUID):
    operations, owner, can_manage = operation_permissions(instance, user_id)
    template = _template_for_instance(instance, user_id)
    if template is not None:
        allowed_by_template = set(template_permissions(template, user_id))
        operations = [
            operation for operation in operations if operation in allowed_by_template
        ]
    return operations, owner, can_manage, template


async def _instance_or_404(
    instance_id: UUID, db: AsyncSession
) -> KeyValueStoreInstance:
    result = await db.execute(
        select(KeyValueStoreInstance).where(KeyValueStoreInstance.id == instance_id)
    )
    instance = result.scalar_one_or_none()
    if instance is None:
        raise HTTPException(status_code=404, detail="Store instance was not found")
    return instance


async def _require_manage_access(
    instance: KeyValueStoreInstance, user: User, db: AsyncSession
) -> None:
    await require_workspace_access(instance.workspace_id, user.id, db, write=True)
    if instance.owner_id != user.id:
        raise HTTPException(
            status_code=403, detail="Only the owner can change store configuration"
        )


async def _connection(instance: KeyValueStoreInstance, user: User):
    if not key_value_store_registry.is_supported(instance.provider_id):
        raise KeyValueStoreError(
            "unsupported_operation", "This store provider is not supported.", 501
        )
    template = _template_for_instance(instance, user.id)
    provider_id = instance.provider_id
    if template is not None:
        settings = {
            "consul": template.consul,
            "vault": template.vault,
            "openbao": template.vault,
            "redis": template.redis,
        }.get(provider_id)
        if settings is None:
            raise KeyValueStoreError(
                "unsupported_operation", "This store provider is not supported.", 501
            )
        token = decrypt_credential(instance.encrypted_credential)
        if provider_id == "redis" and token is None and template.password_env:
            token = os.environ.get(template.password_env)
        if token is None and template.token_env:
            token = os.environ.get(template.token_env)
        if instance.store_kind == KeyValueStoreKind.SECRET and not token:
            raise KeyValueStoreError(
                "configuration_required",
                "The store credentials are not configured.",
                503,
            )
    else:
        try:
            settings_model = {
                "consul": ConsulInstanceSettings,
                "vault": VaultInstanceSettings,
                "openbao": VaultInstanceSettings,
                "redis": RedisInstanceSettings,
            }[provider_id]
            settings = settings_model.model_validate(instance.settings)
        except Exception as error:
            raise KeyValueStoreError(
                "configuration_required", "The store connection is not configured.", 503
            ) from error
        token = decrypt_credential(instance.encrypted_credential)
        if instance.store_kind == KeyValueStoreKind.SECRET and not token:
            raise KeyValueStoreError(
                "configuration_required",
                "The store credentials are not configured.",
                503,
            )
    validate_provider_network(settings)
    return settings, token


async def _selected_path_id(
    instance_id: UUID, user_id: UUID, db: AsyncSession
) -> Optional[UUID]:
    result = await db.execute(
        select(KeyValueStorePathSelection).where(
            KeyValueStorePathSelection.instance_id == instance_id,
            KeyValueStorePathSelection.user_id == user_id,
        )
    )
    selection = result.scalar_one_or_none()
    return selection.selected_path_id if selection else None


async def _instance_dto(
    instance: KeyValueStoreInstance, user: User, db: AsyncSession
) -> KeyValueStoreInstanceDTO:
    operations, owner, can_manage = operation_permissions(instance, user.id)
    template = None
    template_available = not instance.template_id
    if instance.template_id:
        try:
            template = _template_for_instance(instance, user.id)
            template_available = True
            allowed = set(template_permissions(template, user.id))
            operations = [operation for operation in operations if operation in allowed]
        except KeyValueStoreError:
            operations = []
    consul_settings = None
    vault_settings = None
    redis_settings = None
    supported = key_value_store_registry.is_supported(instance.provider_id)
    available = supported and template_available
    if template is None and instance.provider_id in {
        "consul",
        "vault",
        "openbao",
        "redis",
    }:
        try:
            settings_model = {
                "consul": ConsulInstanceSettings,
                "vault": VaultInstanceSettings,
                "openbao": VaultInstanceSettings,
                "redis": RedisInstanceSettings,
            }[instance.provider_id]
            provider_settings = settings_model.model_validate(instance.settings)
            validate_provider_network(provider_settings)
            if instance.provider_id == "consul":
                consul_settings = provider_settings
            elif instance.provider_id in {"vault", "openbao"}:
                vault_settings = provider_settings
            else:
                redis_settings = provider_settings
            if instance.encrypted_credential:
                decrypt_credential(instance.encrypted_credential)
            if (
                instance.store_kind == KeyValueStoreKind.SECRET
                and not instance.encrypted_credential
            ):
                available = False
        except Exception:
            available = False
    elif template is not None:
        provider_settings = {
            "consul": template.consul,
            "vault": template.vault,
            "openbao": template.vault,
            "redis": template.redis,
        }.get(instance.provider_id)
        if provider_settings is None:
            available = False
        else:
            try:
                validate_provider_network(provider_settings)
                if instance.provider_id == "consul":
                    consul_settings = provider_settings
                elif instance.provider_id in {"vault", "openbao"}:
                    vault_settings = provider_settings
                else:
                    redis_settings = provider_settings
                if instance.store_kind == KeyValueStoreKind.SECRET and not (
                    instance.encrypted_credential
                    and decrypt_credential(instance.encrypted_credential)
                    or template.token_env
                    and os.environ.get(template.token_env)
                ):
                    available = False
                if instance.provider_id == "redis" and template.password_env:
                    if not os.environ.get(template.password_env):
                        available = False
            except Exception:
                available = False
    elif instance.template_id and not template_available:
        available = False

    if not supported:
        operations = []

    selection_id = await _selected_path_id(instance.id, user.id, db)
    valid_path_ids = {UUID(path["id"]) for path in instance.paths}
    if selection_id not in valid_path_ids:
        selection_id = None
    granted_operations = {}
    if owner:
        for granted_user_id, grant in (instance.permissions or {}).items():
            if granted_user_id == str(instance.owner_id):
                continue
            try:
                granted_operations[granted_user_id] = [
                    KeyValueOperation(operation)
                    for operation in grant.get("operations", [])
                ]
            except (AttributeError, ValueError):
                continue
    if not supported:
        granted_operations = {}

    return KeyValueStoreInstanceDTO(
        id=instance.id,
        providerId=instance.provider_id,
        displayName=instance.display_name,
        storeKind=instance.store_kind,
        workspaceId=instance.workspace_id,
        templateId=instance.template_id,
        consul=consul_settings,
        vault=vault_settings,
        redis=redis_settings,
        paths=instance.paths,
        selectedPathId=selection_id,
        operations=operations,
        grants=granted_operations,
        capabilities=(
            key_value_store_registry.capabilities_for(
                instance.provider_id,
                KeyValueStoreKind(instance.store_kind),
                (
                    vault_settings
                    if instance.provider_id in {"vault", "openbao"}
                    else redis_settings
                ),
            )
            if available
            else key_value_store_registry.capabilities_for(
                "unsupported", KeyValueStoreKind(instance.store_kind)
            )
        ),
        hasCredential=bool(
            instance.encrypted_credential
            and _credential_is_valid(instance.encrypted_credential)
            or template
            and template.token_env
            and os.environ.get(template.token_env)
            or template
            and template.password_env
            and os.environ.get(template.password_env)
        ),
        isOwner=owner,
        canManage=can_manage,
        supported=supported,
        available=available,
    )


def _credential_is_valid(value: str) -> bool:
    try:
        return bool(decrypt_credential(value))
    except KeyValueStoreError:
        return False


async def _validate_grants(
    workspace_id: UUID,
    owner_id: UUID,
    grants: List[KeyValueStoreAccessGrant],
    template,
    db: AsyncSession,
) -> dict:
    result = {}
    for grant in grants:
        if grant.user_id == owner_id:
            raise HTTPException(
                status_code=400,
                detail="The owner permissions are configured separately",
            )
        await require_workspace_access(workspace_id, grant.user_id, db)
        if template is not None:
            if grant.user_id not in template.allowed_user_ids:
                raise HTTPException(
                    status_code=403,
                    detail="The user is not allowed to use this template",
                )
            allowed = set(template_permissions(template, grant.user_id))
            if not set(grant.operations).issubset(allowed):
                raise HTTPException(
                    status_code=403,
                    detail="The template does not allow these operations",
                )
        if grant.operations:
            result[str(grant.user_id)] = {
                "operations": [operation.value for operation in grant.operations]
            }
    return result


@router.get("/providers")
async def list_store_providers(_user: User = Depends(get_current_user)):
    providers = [
        ("redis", "Redis"),
        ("valkey", "Valkey"),
        ("memcached", "Memcached"),
        ("etcd", "etcd"),
        ("consul", "HashiCorp Consul"),
        ("dynamodb", "Amazon DynamoDB"),
        ("rocksdb", "RocksDB"),
        ("leveldb", "LevelDB"),
        ("vault", "HashiCorp Vault"),
        ("openbao", "OpenBao"),
        ("aws-secrets-manager", "AWS Secrets Manager"),
        ("azure-key-vault", "Azure Key Vault"),
        ("google-secret-manager", "Google Cloud Secret Manager"),
        ("infisical", "Infisical"),
        ("doppler", "Doppler"),
        ("akeyless", "Akeyless"),
    ]
    return [
        {
            "id": provider_id,
            "displayName": name,
            "supported": key_value_store_registry.is_supported(provider_id),
        }
        for provider_id, name in providers
    ]


@router.get("/templates", response_model=List[KeyValueStoreTemplateDTO])
async def list_store_templates(
    workspace_id: UUID = Query(alias="workspaceId"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_access(workspace_id, user.id, db)
    return [
        KeyValueStoreTemplateDTO(
            id=template.id,
            providerId=template.provider_id,
            displayName=template.display_name,
            storeKind=template.store_kind,
            workspaceId=template.workspace_id,
            operations=(
                template_permissions(template, user.id)
                if key_value_store_registry.is_supported(template.provider_id)
                else []
            ),
            supported=key_value_store_registry.is_supported(template.provider_id),
        )
        for template in workspace_templates(workspace_id, user.id)
    ]


@router.get("/instances", response_model=List[KeyValueStoreInstanceDTO])
async def list_store_instances(
    workspace_id: UUID = Query(alias="workspaceId"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_access(workspace_id, user.id, db)
    result = await db.execute(
        select(KeyValueStoreInstance).where(
            KeyValueStoreInstance.workspace_id == workspace_id
        )
    )
    instances = result.scalars().all()
    visible = []
    for instance in instances:
        operations, owner, _ = operation_permissions(instance, user.id)
        if not owner and not operations:
            continue
        try:
            visible.append(await _instance_dto(instance, user, db))
        except (KeyValueStoreError, ValueError, TypeError):
            continue
    return visible


@router.post("/instances", response_model=KeyValueStoreInstanceDTO)
async def create_store_instance(
    data: KeyValueStoreInstanceCreate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_access(data.workspace_id, user.id, db, write=True)
    template = None
    if data.template_id:
        template = next(
            (
                item
                for item in workspace_templates(data.workspace_id, user.id)
                if item.id == data.template_id
            ),
            None,
        )
        if template is None:
            raise HTTPException(status_code=404, detail="Store template was not found")
        if not key_value_store_registry.is_configurable(template.provider_id):
            raise HTTPException(
                status_code=501, detail="This store provider is not supported"
            )
        if (
            template.provider_id != data.provider_id
            or template.store_kind != data.store_kind
        ):
            raise HTTPException(
                status_code=400, detail="Store settings do not match the template"
            )
        allowed_operations = template_permissions(template, user.id)
        operations = (
            data.operations if data.operations is not None else allowed_operations
        )
        if not set(operations).issubset(set(allowed_operations)):
            raise HTTPException(
                status_code=403, detail="The template does not allow these operations"
            )
        settings_data = {}
    else:
        provider_settings = {
            "consul": data.consul,
            "vault": data.vault,
            "openbao": data.vault,
            "redis": data.redis,
        }.get(data.provider_id)
        if provider_settings is None:
            raise HTTPException(
                status_code=400, detail="Provider connection settings are required"
            )
        try:
            validate_provider_network(provider_settings)
        except KeyValueStoreError as error:
            raise _http_error(error) from error
        if (
            data.provider_id in {"vault", "openbao"}
            and data.store_kind != KeyValueStoreKind.SECRET
        ):
            raise HTTPException(
                status_code=400,
                detail="Vault-compatible providers require secret stores",
            )
        if data.provider_id == "redis" and data.store_kind != KeyValueStoreKind.KV:
            raise HTTPException(
                status_code=400, detail="Redis providers require key-value stores"
            )
        operations = (
            data.operations
            if data.operations is not None
            else (
                [KeyValueOperation.GET, KeyValueOperation.HEALTH]
                if data.store_kind == KeyValueStoreKind.SECRET
                else [
                    KeyValueOperation.GET,
                    KeyValueOperation.SET,
                    KeyValueOperation.DELETE,
                    KeyValueOperation.EXISTS,
                    *([KeyValueOperation.LIST] if data.provider_id == "redis" else []),
                    KeyValueOperation.HEALTH,
                ]
            )
        )
        settings_data = provider_settings.model_dump(mode="json", by_alias=True)

    try:
        encrypted_credential = encrypt_credential(data.credential)
    except KeyValueStoreError as error:
        raise _http_error(error) from error
    if data.store_kind == KeyValueStoreKind.SECRET and not (
        encrypted_credential
        or template
        and template.token_env
        and os.environ.get(template.token_env)
    ):
        raise HTTPException(
            status_code=400, detail="Secret store credentials are required"
        )

    permissions = {
        str(user.id): {"operations": [operation.value for operation in operations]}
    }
    permissions.update(
        await _validate_grants(data.workspace_id, user.id, data.grants, template, db)
    )
    instance = KeyValueStoreInstance(
        id=uuid.uuid4(),
        owner_id=user.id,
        workspace_id=data.workspace_id,
        provider_id=data.provider_id,
        display_name=data.display_name.strip(),
        store_kind=data.store_kind.value,
        template_id=data.template_id,
        settings=settings_data,
        encrypted_credential=encrypted_credential,
        permissions=permissions,
        paths=_serialize_paths(data.paths),
        created_at=datetime.now(),
        updated_at=datetime.now(),
    )
    db.add(instance)
    await db.commit()
    return await _instance_dto(instance, user, db)


@router.put("/instances/{instance_id}", response_model=KeyValueStoreInstanceDTO)
async def update_store_instance(
    instance_id: UUID,
    data: KeyValueStoreInstanceUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    instance = await _instance_or_404(instance_id, db)
    await _require_manage_access(instance, user, db)
    template = _template_for_instance(instance, user.id)

    if template is None:
        if instance.provider_id == "consul":
            if data.vault is not None or data.redis is not None:
                raise HTTPException(
                    status_code=400,
                    detail="Store settings do not match the configured provider",
                )
            settings = data.consul
        elif instance.provider_id in {"vault", "openbao"}:
            if data.consul is not None or data.redis is not None:
                raise HTTPException(
                    status_code=400,
                    detail="Store settings do not match the configured provider",
                )
            settings = data.vault
        elif instance.provider_id == "redis":
            if data.consul is not None or data.vault is not None:
                raise HTTPException(
                    status_code=400,
                    detail="Store settings do not match the configured provider",
                )
            settings = data.redis
        else:
            raise HTTPException(
                status_code=501, detail="This store provider is not supported"
            )
        if settings is not None:
            try:
                validate_provider_network(settings)
            except KeyValueStoreError as error:
                raise _http_error(error) from error
            instance.settings = settings.model_dump(mode="json", by_alias=True)
    elif data.consul is not None or data.vault is not None or data.redis is not None:
        raise HTTPException(
            status_code=400, detail="Shared template settings cannot be changed here"
        )

    if data.replace_credential:
        try:
            instance.encrypted_credential = encrypt_credential(data.credential)
        except KeyValueStoreError as error:
            raise _http_error(error) from error
    elif data.clear_credential:
        instance.encrypted_credential = None

    permissions = {
        str(instance.owner_id): {
            "operations": [operation.value for operation in data.operations]
        }
    }
    permissions.update(
        await _validate_grants(
            instance.workspace_id, instance.owner_id, data.grants, template, db
        )
    )
    instance.permissions = permissions
    instance.display_name = data.display_name.strip()
    instance.paths = _serialize_paths(data.paths)
    instance.updated_at = datetime.now()

    valid_path_ids = {str(path.id) for path in data.paths}
    selections = await db.execute(
        select(KeyValueStorePathSelection).where(
            KeyValueStorePathSelection.instance_id == instance.id
        )
    )
    authorized_user_ids = {str(instance.owner_id), *permissions.keys()}
    for selection in selections.scalars().all():
        if (
            str(selection.selected_path_id) not in valid_path_ids
            or str(selection.user_id) not in authorized_user_ids
        ):
            await db.delete(selection)
    await db.commit()
    return await _instance_dto(instance, user, db)


@router.delete("/instances/{instance_id}")
async def delete_store_instance(
    instance_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    instance = await _instance_or_404(instance_id, db)
    await _require_manage_access(instance, user, db)
    await db.delete(instance)
    await db.commit()
    return {"deleted": True}


@router.put("/instances/{instance_id}/selection")
async def update_path_selection(
    instance_id: UUID,
    data: KeyValuePathSelectionUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    instance = await _instance_or_404(instance_id, db)
    await require_workspace_access(instance.workspace_id, user.id, db)
    try:
        operations, _, _, _ = _effective_operations(instance, user.id)
    except KeyValueStoreError as error:
        raise _http_error(error) from error
    if not operations:
        raise HTTPException(status_code=403, detail="Store access is not authorized")

    try:
        paths = [KeyValuePath.model_validate(path) for path in instance.paths]
    except (TypeError, ValueError) as error:
        raise _http_error(
            KeyValueStoreError(
                "configuration_required", "The configured store paths are invalid.", 409
            )
        ) from error
    path_ids = {path.id for path in paths}
    if data.selected_path_id is not None and data.selected_path_id not in path_ids:
        raise HTTPException(status_code=404, detail="Store path was not found")
    result = await db.execute(
        select(KeyValueStorePathSelection).where(
            KeyValueStorePathSelection.instance_id == instance.id,
            KeyValueStorePathSelection.user_id == user.id,
        )
    )
    selection = result.scalar_one_or_none()
    if data.selected_path_id is None:
        if selection:
            await db.delete(selection)
    elif selection:
        selection.selected_path_id = data.selected_path_id
        selection.updated_at = datetime.now()
    else:
        db.add(
            KeyValueStorePathSelection(
                id=uuid.uuid4(),
                instance_id=instance.id,
                user_id=user.id,
                selected_path_id=data.selected_path_id,
                created_at=datetime.now(),
                updated_at=datetime.now(),
            )
        )
    await db.commit()
    return {"selectedPathId": data.selected_path_id}


@router.post("/instances/{instance_id}/test")
async def test_store_connection(
    instance_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    instance = await _instance_or_404(instance_id, db)
    await require_workspace_access(instance.workspace_id, user.id, db)
    try:
        operations, owner, _, _ = _effective_operations(instance, user.id)
    except KeyValueStoreError as error:
        raise _http_error(error) from error
    if KeyValueOperation.HEALTH not in operations:
        raise HTTPException(
            status_code=403, detail="Store health check is not authorized"
        )
    adapter = None
    try:
        settings, token = await _connection(instance, user)
        adapter = await key_value_store_registry.create_adapter(
            instance.provider_id, settings, token, connection_key=str(instance.id)
        )
        result = await execute_provider_operation(
            adapter.health(), settings.timeout_seconds
        )
    except KeyValueStoreError as error:
        error = sanitize_provider_error(error)
        logger.info(
            "KV connection test failed user_id=%s instance_id=%s code=%s",
            user.id,
            instance.id,
            error.code,
        )
        raise _http_error(error) from None
    except Exception:
        logger.warning(
            "KV connection test failed user_id=%s instance_id=%s code=provider_unavailable",
            user.id,
            instance.id,
        )
        raise _http_error(
            KeyValueStoreError(
                "provider_unavailable", "The provider is unavailable.", 502
            )
        ) from None
    finally:
        if adapter is not None:
            close = getattr(adapter, "aclose", None)
            if close is not None:
                with suppress(Exception):
                    await close()
    return {"healthy": result.healthy}


@router.post("/operations", response_model=KeyValueOperationResponse)
async def execute_store_operation(
    request: KeyValueOperationRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    instance = await _instance_or_404(request.instance_id, db)
    await require_workspace_access(instance.workspace_id, user.id, db)
    try:
        operations, owner, _, template = _effective_operations(instance, user.id)
    except KeyValueStoreError as error:
        raise _http_error(error) from error
    if not owner and not operations:
        raise HTTPException(status_code=403, detail="Store access is not authorized")
    if request.operation not in operations:
        raise HTTPException(status_code=403, detail="Store operation is not authorized")

    key = request.key
    if request.operation != KeyValueOperation.HEALTH:
        try:
            key = resolve_scoped_key(instance.paths, request.path_id, key)
        except KeyValueStoreError as error:
            raise _http_error(error) from error
        if request.path_id is not None:
            selected = await _selected_path_id(instance.id, user.id, db)
            if selected != request.path_id:
                raise HTTPException(
                    status_code=400, detail="Select the requested store path first"
                )

    capabilities = key_value_store_registry.capabilities_for(
        instance.provider_id,
        KeyValueStoreKind(instance.store_kind),
        (
            template.vault
            if template is not None and instance.provider_id in {"vault", "openbao"}
            else (
                VaultInstanceSettings.model_validate(instance.settings)
                if instance.provider_id in {"vault", "openbao"}
                else (
                    template.redis
                    if template is not None and instance.provider_id == "redis"
                    else (
                        RedisInstanceSettings.model_validate(instance.settings)
                        if instance.provider_id == "redis"
                        else None
                    )
                )
            )
        ),
    )
    if not getattr(capabilities, request.operation.value, False):
        raise HTTPException(
            status_code=501,
            detail={
                "code": "unsupported_operation",
                "message": "This operation is not supported by the configured provider.",
            },
        )
    options = request.options
    unsupported_options = (
        options.if_version is not None
        and (
            request.operation != KeyValueOperation.SET
            or not capabilities.conditional_write
        )
        or options.ttl_seconds is not None
        and (request.operation != KeyValueOperation.SET or not capabilities.ttl)
        or options.version is not None
        and (request.operation != KeyValueOperation.GET or not capabilities.versions)
        or options.encoding.value == "base64"
        and not capabilities.binary_values
        or any(
            value is not None
            for value in (options.prefix, options.cursor, options.limit)
        )
        and (request.operation != KeyValueOperation.LIST or not capabilities.list)
    )
    if unsupported_options:
        raise HTTPException(
            status_code=501,
            detail={
                "code": "unsupported_capability",
                "message": "The requested option is not supported by the configured provider.",
            },
        )

    list_prefix = None
    scope_prefix = None
    cursor_scope = None
    if request.operation == KeyValueOperation.LIST:
        try:
            list_prefix, scope_prefix = resolve_scoped_prefix(
                instance.paths, request.path_id, options.prefix
            )
        except KeyValueStoreError as error:
            raise _http_error(error) from error
        cursor_scope = (
            f"{instance.id}:{user.id}:{request.path_id or 'root'}:{list_prefix}"
        )

    adapter = None
    try:
        settings, token = await _connection(instance, user)
        adapter = await key_value_store_registry.create_adapter(
            instance.provider_id, settings, token, connection_key=str(instance.id)
        )
        if request.operation == KeyValueOperation.HEALTH:
            operation = adapter.health()
        elif request.operation == KeyValueOperation.GET:
            operation = adapter.get(key, request.options)
        elif request.operation == KeyValueOperation.SET:
            operation = adapter.set(key, request.value, request.options)
        elif request.operation == KeyValueOperation.DELETE:
            operation = adapter.delete(key, request.options)
        elif request.operation == KeyValueOperation.EXISTS:
            operation = adapter.exists(key, request.options)
        elif request.operation == KeyValueOperation.LIST:
            operation = adapter.list(
                prefix=list_prefix,
                cursor=options.cursor,
                limit=options.limit or 100,
                scope_prefix=scope_prefix,
                cursor_scope=cursor_scope,
            )
        else:
            raise KeyValueStoreError(
                "unsupported_operation", "This operation is not supported.", 501
            )
        result = await execute_provider_operation(operation, settings.timeout_seconds)
    except KeyValueStoreError as error:
        error = sanitize_provider_error(error)
        logger.info(
            "KV operation failed user_id=%s instance_id=%s operation=%s code=%s",
            user.id,
            instance.id,
            request.operation.value,
            error.code,
        )
        raise _http_error(error) from None
    except Exception:
        logger.warning(
            "KV operation failed user_id=%s instance_id=%s operation=%s code=provider_unavailable",
            user.id,
            instance.id,
            request.operation.value,
        )
        raise _http_error(
            KeyValueStoreError(
                "provider_unavailable", "The provider is unavailable.", 502
            )
        ) from None
    finally:
        if adapter is not None:
            close = getattr(adapter, "aclose", None)
            if close is not None:
                with suppress(Exception):
                    await close()

    logger.info(
        "KV operation completed user_id=%s instance_id=%s store_kind=%s operation=%s",
        user.id,
        instance.id,
        instance.store_kind,
        request.operation.value,
    )
    return KeyValueOperationResponse(
        instanceId=instance.id,
        operation=request.operation,
        storeKind=instance.store_kind,
        result=result or KeyValueOperationResult(),
    )
