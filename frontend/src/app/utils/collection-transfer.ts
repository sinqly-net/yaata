import {Collection} from 'types/Collection';
import {Folder} from 'types/Folder';
import {IKeyValue} from 'types/KeyValue';
import {KafkaRequestConfig, MqttRequestConfig, Request, RequestMethodes, RequestType, RequestTypes} from 'types/Request';
import {ImportError, ImportParams, ImportWarning, ImportWarningKey, importWarningMessage} from './import-diagnostics';

export interface TransferRequest {
  name: string;
  method: string;
  request_type?: RequestType;
  url: string;
  headers: IKeyValue[];
  query_params: IKeyValue[];
  body: unknown;
  kafka_config?: KafkaRequestConfig;
  mqtt_config?: MqttRequestConfig;
}

export type TransferItem =
  | {type: 'folder'; name: string; items: TransferItem[]}
  | {type: 'request'; name: string; request: TransferRequest};

export interface ParsedCollection {
  name: string;
  items: TransferItem[];
  warnings: string[];
  warningDetails?: ImportWarning[];
  sourceFormat?: 'yaata';
}

export interface ParsedCollectionWithDiagnostics extends ParsedCollection {
  warningDetails: ImportWarning[];
}

const POSTMAN_SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const YAATA_COLLECTION_FORMAT = 'yaata.collection';
const YAATA_COLLECTION_VERSION = 1;

function valueAsString(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : String(value);
}

function normalizedMethod(value: unknown, name: string, warnings: ImportWarning[]): string {
  const method = valueAsString(value || 'GET').toUpperCase();
  if ((RequestMethodes as readonly string[]).includes(method)) return method;
  appendWarning(warnings, 'import.warnings.unsupportedMethod', {method, name});
  return 'GET';
}

function keyValueEntries(values: unknown, keyName = 'key'): IKeyValue[] {
  if (!Array.isArray(values)) return [];
  return values
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .map(entry => ({
      key: valueAsString(entry[keyName] ?? entry['key'] ?? entry['name']),
      value: valueAsString(entry['value']),
      disabled: entry['disabled'] === true || entry['active'] === false,
    }))
    .filter(entry => !!entry.key);
}

function splitUrl(rawUrl: string): {url: string; query: IKeyValue[]} {
  const hashIndex = rawUrl.indexOf('#');
  const beforeHash = hashIndex < 0 ? rawUrl : rawUrl.slice(0, hashIndex);
  const fragment = hashIndex < 0 ? '' : rawUrl.slice(hashIndex);
  const queryIndex = beforeHash.indexOf('?');
  if (queryIndex < 0) return {url: rawUrl, query: []};

  const queryString = beforeHash.slice(queryIndex + 1);
  return {
    url: `${beforeHash.slice(0, queryIndex)}${fragment}`,
    query: [...new URLSearchParams(queryString)].map(([key, value]) => ({key, value, disabled: false})),
  };
}

function appendWarning(target: ImportWarning[], key: ImportWarningKey, params: ImportParams = {}): void {
  const warning = {key, params};
  const message = importWarningMessage(warning);
  if (!target.some(existing => importWarningMessage(existing) === message)) target.push(warning);
}

function warningResults(warningDetails: ImportWarning[]): Pick<ParsedCollectionWithDiagnostics, 'warnings' | 'warningDetails'> {
  return {warnings: warningDetails.map(importWarningMessage), warningDetails};
}

function encodeBasicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  return `Basic ${btoa(binary)}`;
}

function effectiveAuth(auth: unknown, inheritedAuth: unknown): unknown {
  if (!auth || typeof auth !== 'object') return inheritedAuth;
  return valueAsString((auth as Record<string, unknown>)['type']).toLowerCase() === 'inherit' ? inheritedAuth : auth;
}

function authHeader(auth: unknown, warnings: ImportWarning[]): IKeyValue | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const value = auth as Record<string, unknown>;
  const type = valueAsString(value['type']).toLowerCase();
  if (!type || type === 'noauth' || type === 'inherit') return undefined;

  if (type === 'bearer') {
    const bearer = Array.isArray(value['bearer']) ? value['bearer'] : [];
    const token = valueAsString(
      value['token'] ?? bearer.find(entry => entry && typeof entry === 'object' && (entry as Record<string, unknown>)['key'] === 'token')?.['value']
    );
    if (token) return {key: 'Authorization', value: `Bearer ${token}`, disabled: false};
  }

  if (type === 'basic') {
    const values = Array.isArray(value['basic']) ? value['basic'] : [];
    const getValue = (key: string) => valueAsString(
      value[key] ?? values.find(entry => entry && typeof entry === 'object' && (entry as Record<string, unknown>)['key'] === key)?.['value']
    );
    const username = getValue('username');
    const password = getValue('password');
    if (username || password) {
      try {
        return {key: 'Authorization', value: encodeBasicAuth(username, password), disabled: false};
      } catch {
        appendWarning(warnings, 'import.warnings.basicAuthConversionFailed');
        return undefined;
      }
    }
  }

  appendWarning(warnings, 'import.warnings.authUnsupported', {type});
  return undefined;
}

function postmanRequest(
  name: string,
  request: Record<string, unknown>,
  inheritedAuth: unknown,
  warnings: ImportWarning[]
): TransferRequest {
  const urlValue = request['url'];
  const urlObject = urlValue && typeof urlValue === 'object' ? urlValue as Record<string, unknown> : undefined;
  const rawUrl = typeof urlValue === 'string'
    ? urlValue
    : valueAsString(urlObject?.['raw'] ?? [
      ...(Array.isArray(urlObject?.['host']) ? urlObject?.['host'] as unknown[] : []),
      ...(Array.isArray(urlObject?.['path']) ? urlObject?.['path'] as unknown[] : []),
    ].join('/'));
  const parsedUrl = splitUrl(rawUrl);
  let query = keyValueEntries(urlObject?.['query']);
  if (!query.length) query = parsedUrl.query;

  const headers = keyValueEntries(request['header']);
  const auth = effectiveAuth(request['auth'], inheritedAuth);
  const authorization = authHeader(auth, warnings);
  if (authorization && !headers.some(header => header.key.toLowerCase() === 'authorization')) {
    headers.push(authorization);
  }

  let body: unknown = null;
  const bodyValue = request['body'];
  if (bodyValue && typeof bodyValue === 'object') {
    const bodyObject = bodyValue as Record<string, unknown>;
    if (bodyObject['mode'] === 'raw') {
      body = bodyObject['raw'] ?? '';
    } else if (bodyObject['mode'] === 'urlencoded') {
      const entries = keyValueEntries(bodyObject['urlencoded']);
      body = new URLSearchParams(entries.filter(entry => !entry.disabled).map(entry => [entry.key, valueAsString(entry.value)])).toString();
      if (body && !headers.some(header => header.key.toLowerCase() === 'content-type')) {
        headers.push({key: 'Content-Type', value: 'application/x-www-form-urlencoded', disabled: false});
      }
    } else if (bodyObject['mode'] === 'formdata') {
      appendWarning(warnings, 'import.warnings.multipartUnsupported', {name});
    } else if (bodyObject['mode']) {
      appendWarning(warnings, 'import.warnings.bodyModeUnsupported', {mode: valueAsString(bodyObject['mode']), name});
    }
  }

  return {
    name,
    method: normalizedMethod(request['method'], name, warnings),
    url: parsedUrl.url,
    headers,
    query_params: query,
    body,
  };
}

function parsePostmanItem(item: unknown, inheritedAuth: unknown, warnings: ImportWarning[]): TransferItem | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const value = item as Record<string, unknown>;
  const name = valueAsString(value['name'] || 'Unbenannt');
  const auth = effectiveAuth(value['auth'], inheritedAuth);
  if (Array.isArray(value['item'])) {
    return {
      type: 'folder',
      name,
      items: value['item'].map(child => parsePostmanItem(child, auth, warnings)).filter((child): child is TransferItem => !!child),
    };
  }
  if (!value['request'] || typeof value['request'] !== 'object') return undefined;
  return {type: 'request', name, request: postmanRequest(name, value['request'] as Record<string, unknown>, auth, warnings)};
}

function parsePostman(value: Record<string, unknown>): ParsedCollectionWithDiagnostics {
  if (!Array.isArray(value['item'])) throw new ImportError('import.errors.postmanItemsMissing');
  const info = value['info'] && typeof value['info'] === 'object' ? value['info'] as Record<string, unknown> : {};
  const schema = valueAsString(info['schema']);
  if (schema && !/collection\/v2\.[01]\.0\/collection\.json$/.test(schema)) {
    throw new ImportError('import.errors.postmanVersionUnsupported');
  }

  const warnings: ImportWarning[] = [];
  const items = value['item']
    .map(item => parsePostmanItem(item, value['auth'], warnings))
    .filter((item): item is TransferItem => !!item);
  if (Array.isArray(value['variable']) && value['variable'].length) {
    appendWarning(warnings, 'import.warnings.collectionVariables', {variables: '{{Variablen}}'});
  }
  return {name: valueAsString(info['name'] || 'Postman Import'), items, ...warningResults(warnings)};
}

function insomniaRequest(resource: Record<string, unknown>, warnings: ImportWarning[]): TransferRequest {
  const name = valueAsString(resource['name'] || 'Unbenannt');
  const parsedUrl = splitUrl(valueAsString(resource['url']));
  const query = keyValueEntries(resource['parameters'], 'name');
  const headers = keyValueEntries(resource['headers'], 'name');
  const authorization = authHeader(resource['authentication'], warnings);
  if (authorization && !headers.some(header => header.key.toLowerCase() === 'authorization')) {
    headers.push(authorization);
  }

  let body: unknown = null;
  if (resource['body'] && typeof resource['body'] === 'object') {
    const bodyValue = resource['body'] as Record<string, unknown>;
    const mimeType = valueAsString(bodyValue['mimeType']).toLowerCase();
    if (mimeType.includes('multipart/form-data')) {
      appendWarning(warnings, 'import.warnings.multipartUnsupported', {name});
    } else if (Array.isArray(bodyValue['params']) && mimeType.includes('application/x-www-form-urlencoded')) {
      body = new URLSearchParams(keyValueEntries(bodyValue['params'], 'name')
        .filter(entry => !entry.disabled)
        .map(entry => [entry.key, valueAsString(entry.value)])).toString();
      if (!headers.some(header => header.key.toLowerCase() === 'content-type')) {
        headers.push({key: 'Content-Type', value: 'application/x-www-form-urlencoded', disabled: false});
      }
    } else if (typeof bodyValue['text'] === 'string') {
      body = bodyValue['text'];
      if (mimeType && !headers.some(header => header.key.toLowerCase() === 'content-type')) {
        headers.push({key: 'Content-Type', value: mimeType, disabled: false});
      }
    }
  }

  return {
    name,
    method: normalizedMethod(resource['method'], name, warnings),
    url: parsedUrl.url,
    headers,
    query_params: query.length ? query : parsedUrl.query,
    body,
  };
}

function parseInsomnia(value: Record<string, unknown>): ParsedCollectionWithDiagnostics {
  if (value['__export_format'] !== 4 || !Array.isArray(value['resources'])) {
    throw new ImportError('import.errors.insomniaVersionUnsupported');
  }

  const resources = value['resources'].filter((resource): resource is Record<string, unknown> => !!resource && typeof resource === 'object');
  const warnings: ImportWarning[] = [];
  if (resources.some(resource => resource['_type'] === 'environment')) {
    appendWarning(warnings, 'import.warnings.insomniaResourcesUnsupported');
  }
  const workspaces = resources.filter(resource => resource['_type'] === 'workspace');
  const childResources = new Map<string, Record<string, unknown>[]>();
  for (const resource of resources) {
    const parentId = valueAsString(resource['parentId']);
    if (!parentId) continue;
    const children = childResources.get(parentId) ?? [];
    children.push(resource);
    childResources.set(parentId, children);
  }

  const visited = new Set<string>();
  const buildChildren = (parentId: string): TransferItem[] => {
    const items: TransferItem[] = [];
    for (const resource of childResources.get(parentId) ?? []) {
      const id = valueAsString(resource['_id']);
      if (id && visited.has(id)) continue;
      if (id) visited.add(id);
      if (resource['_type'] === 'request_group') {
        items.push({type: 'folder', name: valueAsString(resource['name'] || 'Ordner'), items: id ? buildChildren(id) : []});
      } else if (resource['_type'] === 'request') {
        const request = insomniaRequest(resource, warnings);
        items.push({type: 'request', name: request.name, request});
      }
    }
    return items;
  };

  if (workspaces.length === 1) {
    const workspace = workspaces[0];
    return {name: valueAsString(workspace['name'] || 'Insomnia Import'), items: buildChildren(valueAsString(workspace['_id'])), ...warningResults(warnings)};
  }
  if (workspaces.length > 1) {
    return {
      name: 'Insomnia Import',
      items: workspaces.map(workspace => ({
        type: 'folder' as const,
        name: valueAsString(workspace['name'] || 'Workspace'),
        items: buildChildren(valueAsString(workspace['_id'])),
      })),
      ...warningResults(warnings),
    };
  }

  const rootItems: TransferItem[] = [];
  for (const resource of resources) {
    if (resource['_type'] !== 'request' && resource['_type'] !== 'request_group') continue;
    if (resource['parentId']) continue;
    const id = valueAsString(resource['_id']);
    if (id) visited.add(id);
    if (resource['_type'] === 'request_group') {
      rootItems.push({type: 'folder', name: valueAsString(resource['name'] || 'Ordner'), items: id ? buildChildren(id) : []});
    } else {
      const request = insomniaRequest(resource, warnings);
      rootItems.push({type: 'request', name: request.name, request});
    }
  }
  return {name: 'Insomnia Import', items: rootItems, ...warningResults(warnings)};
}

function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let token = '';
  let quote: 'single' | 'double' | null = null;
  let started = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (char === '\\' && quote !== 'single') {
      const next = input[index + 1];
      if (next === '\n' || (next === '\r' && input[index + 2] === '\n')) {
        index += next === '\r' ? 2 : 1;
        continue;
      }
      if (next !== undefined) {
        token += next;
        started = true;
        index++;
        continue;
      }
    }
    if (quote === 'single') {
      if (char === "'") quote = null;
      else token += char;
      started = true;
      continue;
    }
    if (quote === 'double') {
      if (char === '"') quote = null;
      else token += char;
      started = true;
      continue;
    }
    if (char === "'") {
      quote = 'single';
      started = true;
    } else if (char === '"') {
      quote = 'double';
      started = true;
    } else if (/\s/.test(char)) {
      if (started) tokens.push(token);
      token = '';
      started = false;
    } else {
      token += char;
      started = true;
    }
  }
  if (quote) throw new ImportError('import.errors.curlUnclosedQuote');
  if (started) tokens.push(token);
  return tokens;
}

function parseCurl(input: string): ParsedCollectionWithDiagnostics {
  const tokens = tokenizeCommand(input.trim());
  if (tokens[0]?.toLowerCase() !== 'curl') throw new ImportError('import.errors.curlCommandRequired');

  let method = '';
  let url = '';
  let body: string | null = null;
  let hasData = false;
  let moveDataToQuery = false;
  const headers: IKeyValue[] = [];
  const warnings: ImportWarning[] = [];
  const appendData = (value: string) => {
    hasData = true;
    if (value.startsWith('@')) {
      appendWarning(warnings, 'import.warnings.curlFileReferenceUnsupported');
      return;
    }
    body = body === null ? value : `${body}&${value}`;
  };
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index];
    const next = () => tokens[++index] ?? '';
    if (token === '-X' || token === '--request') {
      method = next().toUpperCase();
    } else if (token.startsWith('-X') && token.length > 2) {
      method = token.slice(2).toUpperCase();
    } else if (token.startsWith('--request=')) {
      method = token.slice('--request='.length).toUpperCase();
    } else if (token === '-H' || token === '--header') {
      const value = next();
      const separator = value.indexOf(':');
      if (separator > 0) headers.push({key: value.slice(0, separator).trim(), value: value.slice(separator + 1).trim(), disabled: false});
    } else if (token.startsWith('--header=')) {
      const value = token.slice('--header='.length);
      const separator = value.indexOf(':');
      if (separator > 0) headers.push({key: value.slice(0, separator).trim(), value: value.slice(separator + 1).trim(), disabled: false});
    } else if (['-d', '--data', '--data-raw', '--data-binary', '--data-urlencode'].includes(token)) {
      appendData(next());
    } else if (/^--data(?:-raw|-binary|-urlencode)?=/.test(token)) {
      appendData(token.slice(token.indexOf('=') + 1));
    } else if (token === '--url') {
      url = next();
    } else if (token.startsWith('--url=')) {
      url = token.slice('--url='.length);
    } else if (token === '-u' || token === '--user') {
      const [username = '', password = ''] = next().split(/:(.*)/s, 2);
      try {
        headers.push({key: 'Authorization', value: encodeBasicAuth(username, password), disabled: false});
      } catch {
        appendWarning(warnings, 'import.warnings.curlBasicAuthConversionFailed');
      }
    } else if (token === '-F' || token === '--form' || token.startsWith('--form=')) {
      hasData = true;
      appendWarning(warnings, 'import.warnings.curlMultipartUnsupported');
      if (token === '-F' || token === '--form') next();
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      url = token;
    } else if (['-G', '--get', '-I', '--head'].includes(token)) {
      if (token === '-G' || token === '--get') moveDataToQuery = true;
      else method = 'HEAD';
    }
  }
  if (!url) throw new ImportError('import.errors.curlUrlMissing');
  if (!/^https?:\/\//i.test(url)) throw new ImportError('import.errors.curlUrlUnsupported');
  const parsedUrl = splitUrl(url);
  const queryParams = [...parsedUrl.query];
  let parsedBody = body as string | null;
  if (moveDataToQuery && parsedBody !== null) {
    queryParams.push(...[...new URLSearchParams(parsedBody)].map(([key, value]) => ({key, value, disabled: false})));
    parsedBody = null;
  }
  if (parsedBody !== null && !headers.some(header => header.key.toLowerCase() === 'content-type')) {
    headers.push({
      key: 'Content-Type',
      value: parsedBody.trim().startsWith('{') || parsedBody.trim().startsWith('[') ? 'application/json' : 'application/x-www-form-urlencoded',
      disabled: false,
    });
  }
  const pathName = parsedUrl.url.split(/[/?#]/).filter(Boolean).at(-1);
  const inferredMethod = moveDataToQuery || !hasData ? 'GET' : 'POST';
  const request: TransferRequest = {
    name: pathName || (method || inferredMethod),
    method: normalizedMethod(method || inferredMethod, pathName || inferredMethod, warnings),
    url: parsedUrl.url,
    headers,
    query_params: queryParams,
    body: parsedBody,
  };
  return {name: 'cURL Import', items: [{type: 'request', name: request.name, request}], ...warningResults(warnings)};
}

export function parseCollectionImportJson(jsonText: string): ParsedCollectionWithDiagnostics {
  let value: unknown;
  try {
    value = JSON.parse(jsonText);
  } catch {
    throw new ImportError('import.errors.invalidJson');
  }
  if (!value || typeof value !== 'object') throw new ImportError('import.errors.unrecognizedFormat');
  const resource = value as Record<string, unknown>;
  if (resource['format'] === YAATA_COLLECTION_FORMAT) return parseYaataCollection(resource);
  if (Array.isArray(resource['resources']) || resource['__export_format'] !== undefined) return parseInsomnia(resource);
  if (resource['info'] && Array.isArray(resource['item'])) return parsePostman(resource);
  throw new ImportError('import.errors.unsupportedFormat');
}

function parseYaataCollection(resource: Record<string, unknown>): ParsedCollectionWithDiagnostics {
  if (resource['version'] !== YAATA_COLLECTION_VERSION) {
    const version = valueAsString(resource['version']);
    throw version ? new ImportError('import.errors.yaataVersionUnsupported', {version}) : new ImportError('import.errors.yaataVersionMissing');
  }
  const collection = resource['collection'];
  if (!collection || typeof collection !== 'object' || Array.isArray(collection)) {
    throw new ImportError('import.errors.yaataCollectionMissing');
  }
  const data = collection as Record<string, unknown>;
  if (typeof data['name'] !== 'string' || !Array.isArray(data['folders'])) {
    throw new ImportError('import.errors.yaataCollectionFieldsInvalid');
  }
  return {
    name: data['name'],
    items: data['folders'].map(parseYaataFolder),
    warnings: [],
    warningDetails: [],
    sourceFormat: 'yaata',
  };
}

function parseYaataFolder(value: unknown): TransferItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ImportError('import.errors.yaataFolderInvalid');
  }
  const folder = value as Record<string, unknown>;
  if (typeof folder['name'] !== 'string' || !Array.isArray(folder['folders']) || !Array.isArray(folder['requests'])) {
    throw new ImportError('import.errors.yaataFolderFieldsInvalid');
  }
  return {
    type: 'folder',
    name: folder['name'],
    items: [
      ...folder['folders'].map(parseYaataFolder),
      ...folder['requests'].map(parseYaataRequest),
    ],
  };
}

function parseYaataRequest(value: unknown): TransferItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ImportError('import.errors.yaataRequestInvalid');
  }
  const request = value as Record<string, unknown>;
  const requestType = request['request_type'] ?? 'http';
  if (typeof request['name'] !== 'string'
    || typeof request['method'] !== 'string'
    || !(RequestMethodes as readonly string[]).includes(request['method'])
    || typeof requestType !== 'string'
    || !(RequestTypes as readonly string[]).includes(requestType)
    || typeof request['url'] !== 'string'
    || !Array.isArray(request['headers'])
    || !Array.isArray(request['query_params'])) {
    throw new ImportError('import.errors.yaataRequestFieldsInvalid');
  }
  let kafkaConfig: KafkaRequestConfig | undefined;
  let mqttConfig: MqttRequestConfig | undefined;
  if (requestType === 'kafka') {
    const rawConfig = request['kafka_config'];
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
      throw new ImportError('import.errors.yaataKafkaConfigMissing');
    }
    const config = rawConfig as Record<string, unknown>;
    if (typeof config['broker'] !== 'string'
      || typeof config['topic'] !== 'string'
      || !['publish', 'consume'].includes(String(config['action']))
      || typeof config['consumer_group'] !== 'string'
      || !['earliest', 'latest'].includes(String(config['offset']))
      || !(config['payload'] === null || ['string', 'number', 'boolean', 'object'].includes(typeof config['payload']))
      || !['PLAINTEXT', 'SSL', 'SASL_PLAINTEXT', 'SASL_SSL'].includes(String(config['security_protocol'] ?? 'PLAINTEXT'))
      || !(config['sasl_mechanism'] === undefined || config['sasl_mechanism'] === null || ['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512'].includes(String(config['sasl_mechanism'])))
      || !(config['sasl_plain_username'] === undefined || config['sasl_plain_username'] === null || typeof config['sasl_plain_username'] === 'string')
      || !(config['sasl_plain_password'] === undefined || config['sasl_plain_password'] === null || typeof config['sasl_plain_password'] === 'string')) {
      throw new ImportError('import.errors.yaataKafkaConfigInvalid');
    }
    const securityProtocol = String(config['security_protocol'] ?? 'PLAINTEXT');
    const saslMechanism = config['sasl_mechanism'] ?? null;
    const saslUsername = config['sasl_plain_username'] ?? null;
    const saslPassword = config['sasl_plain_password'] ?? null;
    const hasSaslSettings = !!(saslMechanism || saslUsername || saslPassword);
    if ((securityProtocol.startsWith('SASL_') && (!saslMechanism || !saslUsername || !saslPassword))
      || (!securityProtocol.startsWith('SASL_') && hasSaslSettings)) {
      throw new ImportError('import.errors.yaataKafkaSaslInvalid');
    }
    kafkaConfig = {
      broker: config['broker'],
      topic: config['topic'],
      action: config['action'] as KafkaRequestConfig['action'],
      consumer_group: config['consumer_group'],
      offset: config['offset'] as KafkaRequestConfig['offset'],
      payload: config['payload'],
      security_protocol: securityProtocol as KafkaRequestConfig['security_protocol'],
      sasl_mechanism: saslMechanism as KafkaRequestConfig['sasl_mechanism'],
      sasl_plain_username: saslUsername as KafkaRequestConfig['sasl_plain_username'],
      sasl_plain_password: saslPassword as KafkaRequestConfig['sasl_plain_password'],
    };
  }
  if (requestType === 'mqtt') {
    const rawConfig = request['mqtt_config'];
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
      throw new ImportError('import.errors.yaataMqttConfigMissing');
    }
    const config = rawConfig as Record<string, unknown>;
    const username = config['username'] ?? null;
    const password = config['password'] ?? null;
    const qos = config['qos'] === undefined ? 0 : config['qos'];
    const credentialReference = /^\$\{env\.[A-Za-z_][A-Za-z0-9_]*}$/;
    if (typeof config['host'] !== 'string'
      || typeof config['port'] !== 'number' || !Number.isInteger(config['port']) || config['port'] < 1 || config['port'] > 65535
      || typeof config['topic'] !== 'string'
      || !['publish', 'subscribe'].includes(String(config['action']))
      || typeof config['payload'] !== 'string'
      || !([0, 1, 2] as unknown[]).includes(qos)
      || typeof config['tls'] !== 'boolean'
      || !(username === null || typeof username === 'string')
      || !(password === null || typeof password === 'string')) {
      throw new ImportError('import.errors.yaataMqttConfigInvalid');
    }
    if (!!username !== !!password
      || (username !== null && !credentialReference.test(username as string))
      || (password !== null && !credentialReference.test(password as string))
      || (!!username && !config['tls'])) {
      throw new ImportError('import.errors.yaataMqttCredentialsInvalid');
    }
    mqttConfig = {
      host: config['host'],
      port: config['port'],
      topic: config['topic'],
      action: config['action'] as MqttRequestConfig['action'],
      payload: config['payload'],
      qos: qos as MqttRequestConfig['qos'],
      tls: config['tls'],
      username: username as MqttRequestConfig['username'],
      password: password as MqttRequestConfig['password'],
    };
  }
  const parseKeyValues = (entries: unknown[]): IKeyValue[] => entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ImportError('import.errors.yaataKeyValueInvalid');
    }
    const item = entry as Record<string, unknown>;
    const itemValue = item['value'];
    if (typeof item['key'] !== 'string'
      || typeof item['disabled'] !== 'boolean'
      || !(itemValue === null || ['string', 'number', 'boolean', 'object'].includes(typeof itemValue))) {
      throw new ImportError('import.errors.yaataKeyValueFieldsInvalid');
    }
    return {key: item['key'], value: itemValue as IKeyValue['value'], disabled: item['disabled']};
  });
  return {
    type: 'request',
    name: request['name'],
    request: {
      name: request['name'],
      method: request['method'],
      request_type: requestType as RequestType,
      url: request['url'],
      headers: parseKeyValues(request['headers']),
      query_params: parseKeyValues(request['query_params']),
      body: request['body'] ?? null,
      ...(kafkaConfig ? {kafka_config: kafkaConfig} : {}),
      ...(mqttConfig ? {mqtt_config: mqttConfig} : {}),
    },
  };
}

export function parseCurlImport(input: string): ParsedCollectionWithDiagnostics {
  return parseCurl(input);
}

function exportRequest(request: Request): Record<string, unknown> {
  const query = (request.query_params ?? []).filter(entry => !entry.disabled && entry.key?.trim());
  const queryString = new URLSearchParams(query.map(entry => [entry.key, valueAsString(entry.value)])).toString();
  const url = `${request.url || ''}${queryString ? `${(request.url || '').includes('?') ? '&' : '?'}${queryString}` : ''}`;
  const body = request.body === null || request.body === undefined || request.body === ''
    ? undefined
    : {
      mode: 'raw',
      raw: typeof request.body === 'string' ? request.body : JSON.stringify(request.body, null, 2),
      options: {raw: {language: typeof request.body === 'string' ? 'text' : 'json'}},
    };
  return {
    method: request.method || 'GET',
    header: (request.headers ?? []).map(header => ({key: header.key, value: valueAsString(header.value), disabled: header.disabled})),
    url: {
      raw: url,
      query: (request.query_params ?? []).map(parameter => ({key: parameter.key, value: valueAsString(parameter.value), disabled: parameter.disabled})),
    },
    ...(body ? {body} : {}),
  };
}

function exportFolder(folder: Folder): Record<string, unknown> {
  return {
    name: folder.name,
    item: [
      ...(folder.folders ?? []).map(exportFolder),
      ...(folder.requests ?? []).map(request => ({name: request.name, request: exportRequest(request)})),
    ],
  };
}

export function exportCollectionAsPostman(collection: Collection): Record<string, unknown> {
  return {
    info: {
      name: collection.name,
      schema: POSTMAN_SCHEMA,
    },
    item: (collection.folders ?? []).map(exportFolder),
  };
}

export function exportCollectionAsYaata(collection: Collection): Record<string, unknown> {
  const exportFolder = (folder: Folder): Record<string, unknown> => ({
    name: folder.name,
    folders: (folder.folders ?? []).map(exportFolder),
    requests: (folder.requests ?? []).map(request => ({
      name: request.name,
      method: request.method,
      request_type: request.request_type ?? 'http',
      url: request.url,
      headers: (request.headers ?? []).map(header => ({...header})),
      query_params: (request.query_params ?? []).map(parameter => ({...parameter})),
      body: request.body === undefined ? null : request.body,
      ...(request.request_type === 'kafka' && request.kafka_config ? {kafka_config: request.kafka_config} : {}),
      ...(request.request_type === 'mqtt' && request.mqtt_config ? {mqtt_config: request.mqtt_config} : {}),
    })),
  });
  return {
    format: YAATA_COLLECTION_FORMAT,
    version: YAATA_COLLECTION_VERSION,
    collection: {
      name: collection.name,
      folders: (collection.folders ?? []).map(exportFolder),
    },
  };
}
