import {IKeyValue} from 'types/KeyValue';
import {RequestMethode} from 'types/Request';
import {ImportError} from './import-diagnostics';

export interface OpenApiOperation {
  method: RequestMethode;
  path: string;
  tags: string[];
  name: string;
  url: string;
  headers: IKeyValue[];
  query_params: IKeyValue[];
  body: unknown | null;
}

type JsonObject = Record<string, any>;

const supportedMethods: RequestMethode[] = ['GET', 'PUT', 'POST', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'TRACE'];

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveReference(value: unknown, document: JsonObject, trail = new Set<string>()): unknown {
  if (!isObject(value) || typeof value['$ref'] !== 'string') return value;

  const reference = value['$ref'] as string;
  if (!reference.startsWith('#/')) {
    throw new ImportError('import.errors.openApiExternalReference', {reference});
  }
  if (trail.has(reference)) throw new ImportError('import.errors.openApiCyclicReference', {reference});

  const target = reference.slice(2).split('/').reduce<unknown>((current, part) => {
    if (!isObject(current) && !Array.isArray(current)) return undefined;
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    return (current as JsonObject)[key];
  }, document);
  if (target === undefined) throw new ImportError('import.errors.openApiReferenceNotFound', {reference});

  const nextTrail = new Set(trail);
  nextTrail.add(reference);
  const resolved = resolveReference(target, document, nextTrail);
  if (!isObject(resolved)) return resolved;
  const siblings = Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$ref'));
  return {...resolved, ...siblings};
}

function exampleValue(value: unknown): unknown {
  if (!isObject(value)) return value;
  if (Object.hasOwn(value, 'example')) return value['example'];
  if (Object.hasOwn(value, 'default')) return value['default'];
  if (Array.isArray(value['enum']) && value['enum'].length) return value['enum'][0];
  return undefined;
}

function sampleSchema(value: unknown, document: JsonObject, depth = 0, trail = new Set<string>()): unknown {
  if (depth > 5 || !isObject(value)) return null;
  const schema = resolveReference(value, document, trail);
  if (!isObject(schema)) return null;

  const example = exampleValue(schema);
  if (example !== undefined) return example;

  const type = schema['type'] ?? (schema['properties'] ? 'object' : undefined);
  if (type === 'object') {
    const properties = isObject(schema['properties']) ? schema['properties'] : {};
    return Object.fromEntries(Object.entries(properties).map(([key, property]) => [
      key,
      sampleSchema(property, document, depth + 1, trail),
    ]));
  }
  if (type === 'array') return [];
  if (type === 'boolean') return false;
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'string') return '';
  return null;
}

function toKeyValue(name: string, value: unknown): IKeyValue {
  return {key: name, value: value as IKeyValue['value'] ?? '', disabled: false};
}

function resolveServerUrl(servers: unknown, specUrl: string): string {
  const server = Array.isArray(servers) && isObject(servers[0]) ? servers[0] : {url: '/'};
  if (typeof server['url'] !== 'string') throw new ImportError('import.errors.openApiServerUrlTypeInvalid');

  const variables = isObject(server['variables']) ? server['variables'] : {};
  const serverPath = (server['url'] as string).replace(/\{([^}]+)}/g, (_match, variableName: string) => {
    const variable = variables[variableName];
    if (!isObject(variable) || typeof variable['default'] !== 'string') {
      throw new ImportError('import.errors.openApiServerVariableMissingDefault', {variableName});
    }
    return variable['default'];
  });

  let base: URL;
  try {
    base = new URL(serverPath, specUrl);
  } catch {
    throw new ImportError('import.errors.openApiServerUrlInvalid');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new ImportError('import.errors.openApiServerProtocolUnsupported');
  }
  return `${base.origin}${base.pathname.replace(/\/$/, '')}`;
}

function getParamValue(parameter: JsonObject, schema: unknown, document: JsonObject): unknown {
  const parameterExample = exampleValue(parameter);
  if (parameterExample !== undefined) return parameterExample;
  return sampleSchema(schema, document);
}

export function parseOpenApiSpec(documentValue: unknown, specUrl: string): OpenApiOperation[] {
  if (!isObject(documentValue) || typeof documentValue['openapi'] !== 'string'
    || !/^3\.(0|1)\./.test(documentValue['openapi'])) {
    throw new ImportError('import.errors.openApiVersionUnsupported');
  }
  const document = documentValue;
  if (!isObject(document['paths'])) throw new ImportError('import.errors.openApiPathsInvalid');

  const operations: OpenApiOperation[] = [];
  const rootServers = document['servers'];
  for (const [path, pathItemValue] of Object.entries(document['paths'])) {
    if (!path.startsWith('/')) continue;
    const pathItem = resolveReference(pathItemValue, document);
    if (!isObject(pathItem)) continue;

    for (const method of supportedMethods) {
      const methodKey = method.toLowerCase();
      if (!Object.hasOwn(pathItem, methodKey)) continue;
      const operation = resolveReference(pathItem[methodKey], document);
      if (!isObject(operation)) continue;

      const serverUrl = resolveServerUrl(operation['servers'] ?? pathItem['servers'] ?? rootServers, specUrl);
      const fullUrl = `${serverUrl}${path}`.replace(/%7B/gi, '{').replace(/%7D/gi, '}');
      const parameterMap = new Map<string, JsonObject>();
      const pathParameters = Array.isArray(pathItem['parameters']) ? pathItem['parameters'] : [];
      const operationParameters = Array.isArray(operation['parameters']) ? operation['parameters'] : [];
      for (const parameterValue of [...pathParameters, ...operationParameters]) {
        const parameter = resolveReference(parameterValue, document);
        if (!isObject(parameter) || typeof parameter['name'] !== 'string' || typeof parameter['in'] !== 'string') continue;
        parameterMap.set(`${parameter['in']}:${parameter['name']}`, parameter);
      }

      const headers: IKeyValue[] = [];
      const queryParams: IKeyValue[] = [];
      for (const parameter of parameterMap.values()) {
        const location = parameter['in'];
        if (location !== 'header' && location !== 'query') continue;
        const entry = toKeyValue(parameter['name'], getParamValue(parameter, parameter['schema'], document));
        if (location === 'header') headers.push(entry);
        else queryParams.push(entry);
      }

      let body: unknown | null = null;
      const requestBody = resolveReference(operation['requestBody'], document);
      if (isObject(requestBody) && isObject(requestBody['content'])) {
        const content = requestBody['content'];
        const mediaType = content['application/json']
          ? 'application/json'
          : Object.keys(content).find(type => type === 'application/*+json' || type.endsWith('+json'));
        const media = mediaType ? content[mediaType] : undefined;
        if (isObject(media)) {
          const mediaExample = exampleValue(media);
          body = mediaExample !== undefined ? mediaExample : sampleSchema(media['schema'], document);
        }
      }

      const tags = Array.isArray(operation['tags'])
        ? [...new Set(operation['tags'].filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()).map(tag => tag.trim()))]
        : [];
      const operationName = typeof operation['operationId'] === 'string' && operation['operationId'].trim()
        ? operation['operationId'].trim()
        : typeof operation['summary'] === 'string' && operation['summary'].trim()
          ? operation['summary'].trim()
          : `${method} ${path}`;

      operations.push({
        method,
        path,
        tags,
        name: operationName,
        url: fullUrl,
        headers,
        query_params: queryParams,
        body,
      });
    }
  }

  return operations;
}