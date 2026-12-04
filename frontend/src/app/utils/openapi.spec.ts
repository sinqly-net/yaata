import {parseOpenApiSpec} from './openapi';

describe('parseOpenApiSpec', () => {
  it('exposes structured reference and server-variable errors without changing their values', () => {
    expect(() => parseOpenApiSpec({
      openapi: '3.0.0', paths: {'/status': {get: {$ref: 'external/{{reference}}'}}},
    }, 'https://host.test/spec.json')).toThrowError(expect.objectContaining({
      key: 'import.errors.openApiExternalReference', params: {reference: 'external/{{reference}}'},
      message: 'Externe OpenAPI-Referenz wird nicht unterstützt: external/{{reference}}',
    }));
    expect(() => parseOpenApiSpec({
      openapi: '3.0.0', servers: [{url: 'https://{region}.example.test'}], paths: {'/status': {get: {}}},
    }, 'https://host.test/spec.json')).toThrowError(expect.objectContaining({
      key: 'import.errors.openApiServerVariableMissingDefault', params: {variableName: 'region'},
      message: 'Für die Server-Variable "region" fehlt ein Standardwert.',
    }));
  });

  it('distinguishes missing and cyclic local references', () => {
    const spec = (reference: string, components: object = {}) => ({
      openapi: '3.0.0', components, paths: {'/status': {get: {$ref: reference}}},
    });
    expect(() => parseOpenApiSpec(spec('#/components/missing'), 'https://host.test/spec.json'))
      .toThrowError(expect.objectContaining({key: 'import.errors.openApiReferenceNotFound', params: {reference: '#/components/missing'}}));
    expect(() => parseOpenApiSpec(spec('#/components/cycle', {cycle: {$ref: '#/components/cycle'}}), 'https://host.test/spec.json'))
      .toThrowError(expect.objectContaining({key: 'import.errors.openApiCyclicReference', params: {reference: '#/components/cycle'}}));
  });

  it('creates operations with tag grouping, path parameters, headers, query parameters and JSON body', () => {
    const operations = parseOpenApiSpec({
      openapi: '3.1.0',
      servers: [{url: '/v1'}],
      paths: {
        '/pets/{petId}': {
          parameters: [{name: 'petId', in: 'path', required: true, schema: {type: 'string'}}],
          get: {
            tags: ['Pets'],
            operationId: 'getPet',
            parameters: [
              {name: 'include', in: 'query', schema: {type: 'string', default: 'owner'}},
              {name: 'X-Client', in: 'header', example: 'yaata'},
            ],
          },
          post: {
            tags: ['Pets', 'Admin'],
            summary: 'Update pet',
            requestBody: {
              content: {'application/json': {schema: {type: 'object', properties: {name: {type: 'string'}}}}},
            },
          },
        },
      },
    }, 'https://api.example.test/openapi.json');

    expect(operations).toHaveLength(2);
    expect(operations[0]).toMatchObject({
      method: 'GET',
      path: '/pets/{petId}',
      tags: ['Pets'],
      name: 'getPet',
      url: 'https://api.example.test/v1/pets/{petId}',
      query_params: [{key: 'include', value: 'owner', disabled: false}],
      headers: [{key: 'X-Client', value: 'yaata', disabled: false}],
    });
    expect(operations[1].tags).toEqual(['Pets', 'Admin']);
    expect(operations[1].body).toEqual({name: ''});
  });

  it('resolves local references in parameters, request bodies and schemas', () => {
    const operations = parseOpenApiSpec({
      openapi: '3.0.3',
      components: {
        parameters: {Limit: {name: 'limit', in: 'query', schema: {type: 'integer', default: 10}}},
        requestBodies: {Create: {content: {'application/json': {schema: {$ref: '#/components/schemas/Pet'}}}}},
        schemas: {Pet: {type: 'object', properties: {name: {type: 'string', example: 'Milo'}}}},
      },
      paths: {'/pets': {get: {parameters: [{$ref: '#/components/parameters/Limit'}]}, post: {requestBody: {$ref: '#/components/requestBodies/Create'}}}},
    }, 'https://api.example.test/openapi.json');

    expect(operations[0].query_params[0].value).toBe(10);
    expect(operations[1].body).toEqual({name: 'Milo'});
  });

  it('uses an untagged operation and the default server when omitted', () => {
    const [operation] = parseOpenApiSpec({openapi: '3.0.0', paths: {'/status': {get: {}}}}, 'https://host.test/spec.json');
    expect(operation).toMatchObject({tags: [], url: 'https://host.test/status', name: 'GET /status'});
  });

  it('rejects invalid versions and unresolved external references', () => {
    expect(() => parseOpenApiSpec({openapi: '2.0', paths: {}}, 'https://host.test/spec.json')).toThrow(/Version 3/);
    expect(() => parseOpenApiSpec({
      openapi: '3.0.0',
      paths: {'/status': {get: {$ref: 'https://host.test/operation.json'}}},
    }, 'https://host.test/spec.json')).toThrow(/Externe OpenAPI-Referenz/);
  });

  it('rejects missing server-variable defaults', () => {
    expect(() => parseOpenApiSpec({
      openapi: '3.0.0',
      servers: [{url: 'https://{region}.example.test'}],
      paths: {'/status': {get: {}}},
    }, 'https://host.test/spec.json')).toThrow(/Standardwert/);
  });
});