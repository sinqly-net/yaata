import {TranslateService} from '@ngx-translate/core';

const backendErrorKeys: Record<string, string> = {
  "Couldn't connect to Database!": 'service.backendErrors.databaseUnavailable',
  'Invalid folder hierarchy': 'service.backendErrors.invalidFolderHierarchy',
  'Folder not found': 'service.backendErrors.folderNotFound',
  'Folder is not attached to a collection': 'service.backendErrors.folderNotInCollection',
  'Workspace not found': 'service.backendErrors.workspaceNotFound',
  'Not authorized to access this workspace': 'service.backendErrors.workspaceAccessDenied',
  'Collection not found': 'service.backendErrors.collectionNotFound',
  'Not authenticated': 'service.backendErrors.notAuthenticated',
  'Session expired': 'service.backendErrors.sessionExpired',
  'Session expired, please log in again': 'service.backendErrors.sessionExpiredLoginAgain',
  'User not found': 'service.backendErrors.userNotFound',
  'Session not found': 'service.backendErrors.sessionNotFound',
  'No refresh token available, re-login required': 'service.backendErrors.noRefreshToken',
  'Refresh failed, re-login required': 'service.backendErrors.refreshFailed',
  'Session disappeared during refresh': 'service.backendErrors.sessionDisappeared',
  'SASL protocols require a supported mechanism, username and password': 'service.backendErrors.kafkaSaslSettingsInvalid',
  'SASL credentials require a SASL security protocol': 'service.backendErrors.kafkaSaslProtocolRequired',
  'MQTT credentials must reference a personal collection environment': 'service.backendErrors.mqttCredentialsMustUseEnvironment',
  'MQTT username and password must both be configured': 'service.backendErrors.mqttCredentialsMustBePaired',
  'Environment name cannot be empty': 'service.backendErrors.environmentNameRequired',
  'Environment IDs must be unique': 'service.backendErrors.environmentIdsUnique',
  'Environment names must be unique': 'service.backendErrors.environmentNamesUnique',
  'Request not found': 'service.backendErrors.requestNotFound',
  'Only Kafka requests can use the Kafka execution endpoint': 'service.backendErrors.kafkaRequestRequired',
  'Kafka request configuration is invalid': 'service.backendErrors.kafkaConfigurationInvalid',
  'Unsupported Kafka action': 'service.backendErrors.kafkaActionUnsupported',
  'A Kafka topic is required': 'service.backendErrors.kafkaTopicRequired',
  'Kafka consumer group is too long': 'service.backendErrors.kafkaConsumerGroupTooLong',
  'A message payload is required for Kafka publishing': 'service.backendErrors.kafkaPayloadRequired',
  'Environment not found for this collection': 'service.backendErrors.environmentNotFound',
  'Resolved Kafka topic is invalid': 'service.backendErrors.kafkaResolvedTopicInvalid',
  'Resolved Kafka consumer group is too long': 'service.backendErrors.kafkaResolvedConsumerGroupTooLong',
  'Resolved Kafka SASL credentials must not be empty': 'service.backendErrors.kafkaResolvedCredentialsEmpty',
  'Enter between 1 and 10 Kafka bootstrap addresses': 'service.backendErrors.kafkaBootstrapCountInvalid',
  'Invalid Kafka bootstrap address; use host:port entries separated by commas': 'service.backendErrors.kafkaBootstrapAddressInvalid',
  'This Kafka request is configured for consuming': 'service.backendErrors.kafkaConfiguredForConsuming',
  'Kafka messages are limited to 1 MiB': 'service.backendErrors.kafkaMessageTooLarge',
  'Kafka broker connection or publish failed': 'service.backendErrors.kafkaPublishFailed',
  'This Kafka request is configured for publishing': 'service.backendErrors.kafkaConfiguredForPublishing',
  'No Kafka partitions are available for this topic': 'service.backendErrors.kafkaNoPartitions',
  'Kafka broker connection or subscription failed': 'service.backendErrors.kafkaSubscribeFailed',
  'The Kafka consumer limit has been reached': 'service.backendErrors.kafkaConsumerLimitReached',
  'Kafka consumer connection or read failed': 'service.backendErrors.kafkaConsumeFailed',
  'A saved request ID is required': 'service.backendErrors.requestIdRequired',
  'Not authorized to execute this request': 'service.backendErrors.requestExecutionDenied',
  'Only HTTP requests can use the HTTP execution endpoint': 'service.backendErrors.httpRequestRequired',
  'Not authorized to access this request': 'service.backendErrors.requestAccessDenied',
  'Only MQTT requests can use the MQTT execution endpoint': 'service.backendErrors.mqttRequestRequired',
  'MQTT request configuration is invalid': 'service.backendErrors.mqttConfigurationInvalid',
  'Resolved MQTT host is invalid': 'service.backendErrors.mqttResolvedHostInvalid',
  'Resolved MQTT topic or topic filter is invalid': 'service.backendErrors.mqttResolvedTopicInvalid',
  'Resolved MQTT payload is invalid': 'service.backendErrors.mqttResolvedPayloadInvalid',
  'Select a personal collection environment for MQTT credentials': 'service.backendErrors.mqttEnvironmentRequired',
  'MQTT credentials are missing from the selected environment': 'service.backendErrors.mqttCredentialsMissing',
  'This MQTT request is configured for subscribing': 'service.backendErrors.mqttConfiguredForSubscribing',
  'MQTT messages are limited to 1 MiB': 'service.backendErrors.mqttMessageTooLarge',
  'This MQTT request is configured for publishing': 'service.backendErrors.mqttConfiguredForPublishing',
  'The MQTT subscription limit has been reached': 'service.backendErrors.mqttSubscriptionLimitReached',
  'MQTT subscription failed': 'service.backendErrors.mqttSubscribeFailed',
  'Invalid WebSocket URL.': 'service.backendErrors.websocketUrlInvalid',
  'Please enter a valid ws:// or wss:// URL.': 'service.backendErrors.websocketUrlRequired',
  'Invalid WebSocket port.': 'service.backendErrors.websocketPortInvalid',
  'Credentials and fragments are not allowed in WebSocket URLs.': 'service.backendErrors.websocketUrlCredentialsForbidden',
  'Target server could not be resolved.': 'service.backendErrors.targetNotResolved',
  'Private and local WebSocket targets are not allowed.': 'service.backendErrors.websocketPrivateTargetForbidden',
  'Messages are limited to 1 MiB.': 'service.backendErrors.websocketMessageTooLarge',
  'Invalid message format.': 'service.backendErrors.websocketMessageInvalid',
  'Only text messages are supported.': 'service.backendErrors.websocketTextOnly',
  'Binary messages are not supported.': 'service.backendErrors.websocketBinaryUnsupported',
  'Connection to the target server was interrupted.': 'service.backendErrors.targetConnectionInterrupted',
  'Connection to the target server could not be established.': 'service.backendErrors.targetConnectionFailed',
  'Invalid or expired state': 'service.backendErrors.authStateInvalid',
  'Token exchange failed': 'service.backendErrors.tokenExchangeFailed',
  'OpenAPI URL must be a valid HTTP(S) URL without credentials': 'service.backendErrors.openapiUrlInvalid',
  'Folder has no linked OpenAPI URL': 'service.backendErrors.openapiNotLinked',
  'OpenAPI operation paths must start with /': 'service.backendErrors.openapiPathInvalid',
  'Folder name cannot be empty': 'service.backendErrors.folderNameRequired',
  'Provide either collection_id or parent_id': 'service.backendErrors.folderParentRequired',
  'Parent folder not found': 'service.backendErrors.parentFolderNotFound',
  'Cannot dissolve the only folder with requests. Delete it or create another folder first.': 'service.backendErrors.cannotDissolveLastFolder',
  'Request name cannot be empty': 'service.backendErrors.requestNameRequired',
  'Target folder not found': 'service.backendErrors.targetFolderNotFound',
  'History record not found': 'service.backendErrors.historyNotFound',
  'Collection name cannot be empty': 'service.backendErrors.collectionNameRequired',
  'Invalid environment ID': 'service.backendErrors.environmentIdInvalid',
  'Target folder must belong to this collection': 'service.backendErrors.targetFolderCollectionMismatch',
  'A folder cannot be moved into itself or a descendant': 'service.backendErrors.folderMoveCycle',
  'Requests must remain inside a folder': 'service.backendErrors.requestMustStayInFolder',
  'Item not found in its source folder': 'service.backendErrors.sourceItemNotFound',
  'Workspace name cannot be empty': 'service.backendErrors.workspaceNameRequired',
  'Not authorized to edit this workspace': 'service.backendErrors.workspaceEditDenied',
  'Not authorized to delete this workspace': 'service.backendErrors.workspaceDeleteDenied',
  'The workspace creator cannot leave their workspace': 'service.backendErrors.workspaceOwnerCannotLeave',
  'Not authorized to leave this workspace': 'service.backendErrors.workspaceLeaveDenied',
  'Cannot share workspace with yourself': 'service.backendErrors.workspaceShareSelf',
  'Not authorized to share this workspace': 'service.backendErrors.workspaceShareDenied',
  'Not authorized to view access for this workspace': 'service.backendErrors.workspaceAccessViewDenied',
  'Not authorized to manage access for this workspace': 'service.backendErrors.workspaceAccessManageDenied',
  'Cannot revoke access of workspace owner': 'service.backendErrors.workspaceOwnerAccessCannotRevoke',
  'Access record not found': 'service.backendErrors.workspaceAccessRecordNotFound',
  'Field required': 'service.backendErrors.validationRequired',
  'Input should be a valid string': 'service.backendErrors.validationString',
  'Input should be a valid integer': 'service.backendErrors.validationInteger',
  'Input should be a valid boolean': 'service.backendErrors.validationBoolean',
  'Input should be a valid UUID': 'service.backendErrors.validationUuid',
  'Input should be a valid list': 'service.backendErrors.validationList',
  'Input should be a valid dictionary': 'service.backendErrors.validationObject',
  'Input should be a valid JSON string': 'service.backendErrors.validationJson',
  'Internal Server Error': 'service.backendErrors.internalServerError',
  'Not Found': 'service.backendErrors.routeNotFound',
  'Method Not Allowed': 'service.backendErrors.methodNotAllowed',
};

const validationTypeKeys: Record<string, string> = {
  missing: 'service.backendErrors.validationRequired',
  string_type: 'service.backendErrors.validationString',
  string_parsing: 'service.backendErrors.validationString',
  string_too_short: 'service.backendErrors.validationStringMinLength',
  string_too_long: 'service.backendErrors.validationStringMaxLength',
  string_pattern_mismatch: 'service.backendErrors.validationStringPattern',
  int_type: 'service.backendErrors.validationInteger',
  int_parsing: 'service.backendErrors.validationInteger',
  greater_than_equal: 'service.backendErrors.validationMinimum',
  less_than_equal: 'service.backendErrors.validationMaximum',
  bool_type: 'service.backendErrors.validationBoolean',
  bool_parsing: 'service.backendErrors.validationBoolean',
  float_type: 'service.backendErrors.validationNumber',
  float_parsing: 'service.backendErrors.validationNumber',
  uuid_type: 'service.backendErrors.validationUuid',
  uuid_parsing: 'service.backendErrors.validationUuid',
  list_type: 'service.backendErrors.validationList',
  dict_type: 'service.backendErrors.validationObject',
  model_type: 'service.backendErrors.validationObject',
  literal_error: 'service.backendErrors.validationLiteral',
  enum: 'service.backendErrors.validationLiteral',
  too_long: 'service.backendErrors.validationItemsLimit',
  json_invalid: 'service.backendErrors.validationJson',
  url_parsing: 'service.backendErrors.validationUrl',
  url_scheme: 'service.backendErrors.validationUrl',
  extra_forbidden: 'service.backendErrors.validationExtraForbidden',
};

function translateErrorText(value: string, translate: TranslateService): string {
  const validationPrefix = 'Value error, ';
  const candidate = value.startsWith(validationPrefix) ? value.slice(validationPrefix.length) : value;
  let key = backendErrorKeys[candidate];
  let params: Record<string, string> | undefined;

  if (!key) {
    const match = /^Invalid environment variable name: (.+)$/.exec(candidate);
    if (match) {
      key = 'service.backendErrors.environmentVariableNameInvalid';
      params = {name: match[1]};
    }
  }
  if (!key) {
    const match = /^Unsupported HTTP method: (.+)$/.exec(candidate);
    if (match) {
      key = 'service.backendErrors.httpMethodUnsupported';
      params = {method: match[1]};
    }
  }
  if (!key) {
    const match = /^User with email '([^']+)' not found$/.exec(candidate);
    if (match) {
      key = 'service.backendErrors.workspaceUserNotFound';
      params = {email: match[1]};
    }
  }
  if (!key) {
    const match = /^Input should be greater than or equal to (.+)$/.exec(candidate);
    if (match) {
      key = 'service.backendErrors.validationMinimum';
      params = {limit: match[1]};
    }
  }
  if (!key) {
    const match = /^Input should be ((?:'[^']+'|"[^"]+")(?: or (?:'[^']+'|"[^"]+"))*)$/.exec(candidate);
    if (match) {
      key = 'service.backendErrors.validationLiteral';
      params = {expected: match[1]};
    }
  }
  if (!key) {
    const match = /^Input should be less than or equal to (.+)$/.exec(candidate);
    if (match) {
      key = 'service.backendErrors.validationMaximum';
      params = {limit: match[1]};
    }
  }

  return key ? translate.instant(key, params) : value;
}

export function translateBackendErrorText(value: string, translate: TranslateService): string {
  return translateErrorText(value, translate);
}

export function translateBackendErrorPayload(value: unknown, translate: TranslateService): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const translated = value.map(item => {
      const next = translateBackendErrorPayload(item, translate);
      changed ||= next !== item;
      return next;
    });
    return changed ? translated : value;
  }

  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  let changed = false;
  const translated: Record<string, unknown> = {...record};
  const validationKey = typeof record['type'] === 'string' ? validationTypeKeys[record['type']] : undefined;
  if (validationKey && typeof record['msg'] === 'string') {
    const context = record['ctx'] && typeof record['ctx'] === 'object'
      ? record['ctx'] as Record<string, unknown>
      : {};
    const limit = context['ge'] ?? context['le'] ?? context['min_length'] ?? context['max_length'];
    translated['msg'] = translate.instant(validationKey, {
      expected: String(context['expected'] ?? ''),
      limit: String(limit ?? ''),
    });
    changed = true;
  }
  for (const key of ['detail', 'msg', 'message', 'error']) {
    if (key === 'msg' && validationKey) continue;
    const current = record[key];
    const next = typeof current === 'string'
      ? translateErrorText(current, translate)
      : translateBackendErrorPayload(current, translate);
    if (next !== current) {
      translated[key] = next;
      changed = true;
    }
  }
  return changed ? translated : value;
}

function firstErrorMessage(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const message = firstErrorMessage(item);
      if (message) return message;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  for (const key of ['detail', 'msg', 'message']) {
    const message = firstErrorMessage(record[key]);
    if (message) return message;
  }
  return null;
}

export async function readBackendErrorMessage(
  response: Response,
  fallback: string,
  translate: TranslateService,
): Promise<string> {
  try {
    const body = await response.clone().json() as unknown;
    const message = firstErrorMessage(translateBackendErrorPayload(body, translate));
    return message || fallback;
  } catch {
    return fallback;
  }
}