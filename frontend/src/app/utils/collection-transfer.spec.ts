import {describe, expect, it} from 'vitest';
import {Collection} from 'types/Collection';
import {exportCollectionAsPostman, exportCollectionAsYaata, parseCollectionImportJson, parseCurlImport} from './collection-transfer';

describe('collection transfer formats', () => {
  it('exposes structured errors while retaining the German message', () => {
    expect(() => parseCollectionImportJson('{')).toThrowError(expect.objectContaining({
      key: 'import.errors.invalidJson', params: {}, message: 'Die ausgewählte Datei enthält kein gültiges JSON.',
    }));
    expect(() => parseCollectionImportJson('{"format":"yaata.collection"}')).toThrowError(expect.objectContaining({
      key: 'import.errors.yaataVersionMissing', params: {},
      message: 'Die YAATA-Collection-Version „unbekannt“ wird nicht unterstützt.',
    }));
    expect(() => parseCollectionImportJson('{"format":"yaata.collection","version":"{{version}}"}')).toThrowError(expect.objectContaining({
      key: 'import.errors.yaataVersionUnsupported', params: {version: '{{version}}'},
      message: 'Die YAATA-Collection-Version „{{version}}“ wird nicht unterstützt.',
    }));
  });

  it('preserves warning strings and provides deduplicated structured warning details', () => {
    const parsed = parseCollectionImportJson(JSON.stringify({
      info: {}, variable: [{key: 'x'}], item: [
        {name: '{{name}}', request: {method: 'CUSTOM', url: 'https://example.test'}},
        {name: '{{name}}', request: {method: 'CUSTOM', url: 'https://example.test'}},
      ],
    }));
    expect(parsed.warnings).toEqual([
      'HTTP-Methode „CUSTOM“ für „{{name}}“ wird nicht unterstützt und wurde zu GET geändert.',
      'Collection-Variablen werden nicht importiert; vorhandene {{Variablen}} bleiben im Request-Text.',
    ]);
    expect(parsed.warningDetails).toEqual([
      {key: 'import.warnings.unsupportedMethod', params: {method: 'CUSTOM', name: '{{name}}'}},
      {key: 'import.warnings.collectionVariables', params: {variables: '{{Variablen}}'}},
    ]);
  });

  it('reports cURL and Insomnia warnings with matching details', () => {
    const curl = parseCurlImport('curl --data @private --data @other https://example.test');
    expect(curl.warningDetails).toEqual([{key: 'import.warnings.curlFileReferenceUnsupported', params: {}}]);
    expect(curl.warnings).toHaveLength(1);
    const insomnia = parseCollectionImportJson(JSON.stringify({
      __export_format: 4, resources: [{_type: 'environment'}],
    }));
    expect(insomnia.warningDetails).toEqual([{key: 'import.warnings.insomniaResourcesUnsupported', params: {}}]);
  });

  it('parses a cURL command with quoted values, headers, body, and query parameters', () => {
    const parsed = parseCurlImport(`curl --request POST 'https://api.example.test/users?active=true' \\
      --header 'Content-Type: application/json' --header 'X-Test: value' \\
      --data '{"name":"Ada Lovelace"}'`);

    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({
      type: 'request',
      name: 'users',
      request: {
        method: 'POST',
        url: 'https://api.example.test/users',
        query_params: [{key: 'active', value: 'true', disabled: false}],
        headers: [
          {key: 'Content-Type', value: 'application/json', disabled: false},
          {key: 'X-Test', value: 'value', disabled: false},
        ],
        body: '{"name":"Ada Lovelace"}',
      },
    });
  });

  it('moves cURL GET data into query parameters and never loads referenced local files', () => {
    const getRequest = parseCurlImport(`curl -G --data 'search=widgets' 'https://api.example.test/find'`).items[0];
    const fileReference = parseCurlImport(`curl -XPOST --data '@private.json' 'https://api.example.test/import'`);

    expect(getRequest).toMatchObject({
      type: 'request',
      request: {method: 'GET', query_params: [{key: 'search', value: 'widgets', disabled: false}], body: null},
    });
    expect(fileReference.items[0]).toMatchObject({type: 'request', request: {method: 'POST', body: null}});
    expect(fileReference.warnings).toContain('cURL-Dateireferenzen im Request-Body werden aus Sicherheitsgründen nicht geladen.');
  });

  it('parses nested Postman or Bruno-exported Postman collections', () => {
    const parsed = parseCollectionImportJson(JSON.stringify({
      info: {name: 'Imported API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
      item: [{
        name: 'Users',
        item: [{
          name: 'List users',
          request: {
            method: 'GET',
            header: [{key: 'Accept', value: 'application/json'}],
            url: {raw: 'https://api.example.test/users?page=2', query: [{key: 'page', value: '2'}]},
          },
        }],
      }],
    }));

    expect(parsed.name).toBe('Imported API');
    expect(parsed.items[0]).toMatchObject({
      type: 'folder',
      name: 'Users',
      items: [{
        type: 'request',
        name: 'List users',
        request: {
          url: 'https://api.example.test/users',
          query_params: [{key: 'page', value: '2', disabled: false}],
          headers: [{key: 'Accept', value: 'application/json', disabled: false}],
        },
      }],
    });
  });

  it('converts inherited Postman bearer authentication to an Authorization header', () => {
    const parsed = parseCollectionImportJson(JSON.stringify({
      info: {name: 'Authenticated API'},
      auth: {type: 'bearer', bearer: [{key: 'token', value: 'secret-token'}]},
      item: [{name: 'Who am I', request: {method: 'GET', url: 'https://api.example.test/me'}}],
    }));

    expect(parsed.items[0]).toMatchObject({
      type: 'request',
      request: {headers: [{key: 'Authorization', value: 'Bearer secret-token', disabled: false}]},
    });
  });

  it('parses Insomnia v4 resources and reconstructs folder hierarchy', () => {
    const parsed = parseCollectionImportJson(JSON.stringify({
      _type: 'export',
      __export_format: 4,
      resources: [
        {_id: 'wrk_1', _type: 'workspace', name: 'Insomnia API'},
        {_id: 'fld_1', _type: 'request_group', parentId: 'wrk_1', name: 'Health'},
        {
          _id: 'req_1',
          _type: 'request',
          parentId: 'fld_1',
          name: 'Check health',
          method: 'GET',
          url: 'https://api.example.test/health?verbose=true',
          headers: [{name: 'Accept', value: 'application/json'}],
          parameters: [{name: 'verbose', value: 'true'}],
        },
      ],
    }));

    expect(parsed.name).toBe('Insomnia API');
    expect(parsed.items[0]).toMatchObject({
      type: 'folder',
      name: 'Health',
      items: [{
        type: 'request',
        name: 'Check health',
        request: {
          url: 'https://api.example.test/health',
          query_params: [{key: 'verbose', value: 'true', disabled: false}],
        },
      }],
    });
  });

  it('exports nested collection data as Postman v2.1 and can import the result again', () => {
    const collection: Collection = {
      id: 'collection-1',
      name: 'Exported API',
      folders: [{
        id: 'folder-1',
        name: 'Users',
        folders: [],
        requests: [{
          id: 'request-1',
          name: 'List users',
          method: 'GET',
          url: 'https://api.example.test/users',
          headers: [],
          query_params: [{key: 'page', value: '3', disabled: false}],
          body: null,
          created_at: new Date(),
        }],
        created_at: new Date(),
      }],
      created_at: new Date(),
    };

    const exported = exportCollectionAsPostman(collection);
    const imported = parseCollectionImportJson(JSON.stringify(exported));

    expect((exported['info'] as Record<string, unknown>)['schema']).toContain('v2.1.0');
    expect(imported.name).toBe(collection.name);
    expect(imported.items[0]).toMatchObject({
      type: 'folder',
      name: 'Users',
      items: [{
        type: 'request',
        name: 'List users',
        request: {url: 'https://api.example.test/users', query_params: [{key: 'page', value: '3', disabled: false}]},
      }],
    });
  });

  it('exports and imports the native YAATA format without losing folder or request data', () => {
    const collection: Collection = {
      id: 'collection-id',
      name: 'Native API',
      folders: [{
        id: 'folder-id',
        name: 'Users',
        created_at: new Date('2024-01-01T00:00:00Z'),
        folders: [{
          id: 'empty-folder-id',
          name: 'Empty',
          created_at: new Date('2024-01-02T00:00:00Z'),
          folders: [],
          requests: [],
        }],
        requests: [{
          id: 'request-id',
          name: 'List users',
          method: 'POST',
          request_type: 'websocket',
          url: 'https://api.example.test/users',
          headers: [{key: 'X-Count', value: 3, disabled: true}],
          query_params: [{key: 'enabled', value: false, disabled: false}],
          body: {user: {name: 'Ada'}, tags: ['admin', 'api']},
          history: [{id: 'history-id'} as never],
          created_at: new Date('2024-01-03T00:00:00Z'),
        }],
      }],
      created_at: new Date('2023-12-31T00:00:00Z'),
    };

    const exported = exportCollectionAsYaata(collection);
    const imported = parseCollectionImportJson(JSON.stringify(exported));

    expect(exported).toEqual({
      format: 'yaata.collection',
      version: 1,
      collection: {
        name: 'Native API',
        folders: [{
          name: 'Users',
          folders: [{name: 'Empty', folders: [], requests: []}],
          requests: [{
            name: 'List users',
            method: 'POST',
            request_type: 'websocket',
            url: 'https://api.example.test/users',
            headers: [{key: 'X-Count', value: 3, disabled: true}],
            query_params: [{key: 'enabled', value: false, disabled: false}],
            body: {user: {name: 'Ada'}, tags: ['admin', 'api']},
          }],
        }],
      },
    });
    expect(imported.sourceFormat).toBe('yaata');
    expect(imported.name).toBe('Native API');
    expect(imported.items).toMatchObject([{
      type: 'folder',
      name: 'Users',
      items: [
        {type: 'folder', name: 'Empty', items: []},
        {
          type: 'request',
          name: 'List users',
          request: {
            method: 'POST',
            request_type: 'websocket',
            headers: [{key: 'X-Count', value: 3, disabled: true}],
            query_params: [{key: 'enabled', value: false, disabled: false}],
            body: {user: {name: 'Ada'}, tags: ['admin', 'api']},
          },
        },
      ],
    }]);
  });

  it('round-trips saved Kafka request settings in the native format', () => {
    const collection: Collection = {
      id: 'kafka-collection',
      name: 'Kafka',
      created_at: new Date(),
      folders: [{
        id: 'kafka-folder',
        name: 'Events',
        created_at: new Date(),
        folders: [],
        requests: [{
          id: 'kafka-request',
          name: 'Publish event',
          method: 'POST',
          request_type: 'kafka',
          url: '',
          headers: [],
          query_params: [],
          body: null,
          kafka_config: {
            broker: 'kafka.example.test:9092', topic: 'events.created', action: 'publish', consumer_group: '', offset: 'latest', payload: '{"id":"${env.ID}"}',
            security_protocol: 'SASL_SSL', sasl_mechanism: 'SCRAM-SHA-512', sasl_plain_username: '${env.KAFKA_USER}', sasl_plain_password: '${env.KAFKA_PASSWORD}',
          },
          created_at: new Date(),
        }],
      }],
    };

    const exported = exportCollectionAsYaata(collection);
    const imported = parseCollectionImportJson(JSON.stringify(exported));

    expect(exported).toMatchObject({collection: {folders: [{requests: [{request_type: 'kafka', kafka_config: collection.folders[0].requests[0].kafka_config}]}]}});
    expect(imported.items[0]).toMatchObject({
      type: 'folder',
      items: [{type: 'request', request: {request_type: 'kafka', kafka_config: collection.folders[0].requests[0].kafka_config}}],
    });
  });

  it('round-trips MQTT settings and keeps credentials as personal environment references', () => {
    const mqttConfig = {
      host: 'mqtt.example.test', port: 8883, topic: 'events/created', action: 'publish' as const,
      payload: '{"id":"${env.ID}"}', qos: 2 as const, tls: true,
      username: '${env.MQTT_USER}', password: '${env.MQTT_PASSWORD}',
    };
    const collection: Collection = {
      id: 'mqtt-collection',
      name: 'MQTT',
      created_at: new Date(),
      folders: [{
        id: 'mqtt-folder', name: 'Events', created_at: new Date(), folders: [],
        requests: [{
          id: 'mqtt-request', name: 'Publish event', method: 'GET', request_type: 'mqtt', url: '',
          headers: [], query_params: [], body: null, mqtt_config: mqttConfig, created_at: new Date(),
        }],
      }],
    };

    const exported = exportCollectionAsYaata(collection);
    const imported = parseCollectionImportJson(JSON.stringify(exported));

    expect(exported).toMatchObject({collection: {folders: [{requests: [{request_type: 'mqtt', mqtt_config: mqttConfig}]}]}});
    expect(imported.items[0]).toMatchObject({
      type: 'folder',
      items: [{type: 'request', request: {request_type: 'mqtt', mqtt_config: mqttConfig}}],
    });
  });

  it('rejects MQTT exports containing plaintext credentials or invalid ports', () => {
    const makeExport = (config: Record<string, unknown>) => ({
      format: 'yaata.collection',
      version: 1,
      collection: {name: 'Invalid MQTT', folders: [{
        name: 'Events', folders: [], requests: [{
          name: 'Publish', method: 'GET', request_type: 'mqtt', url: '', headers: [], query_params: [], body: null,
          mqtt_config: config,
        }],
      }]},
    });

    const baseConfig = {host: 'localhost', port: 1883, topic: 'events', action: 'publish', payload: '', qos: 0, tls: true};
    expect(() => parseCollectionImportJson(JSON.stringify(makeExport({
      ...baseConfig, username: 'secret-user', password: 'secret-password',
    })))).toThrow('ungültige Credentials');
    expect(() => parseCollectionImportJson(JSON.stringify(makeExport({
      ...baseConfig, port: 70000, username: null, password: null,
    })))).toThrow('ungültige Konfigurationsfelder');
  });

  it('defaults legacy MQTT exports to QoS 0 and rejects unsupported QoS values', () => {
    const makeExport = (config: Record<string, unknown>) => ({
      format: 'yaata.collection',
      version: 1,
      collection: {name: 'MQTT', folders: [{
        name: 'Events', folders: [], requests: [{
          name: 'Publish', method: 'GET', request_type: 'mqtt', url: '', headers: [], query_params: [], body: null,
          mqtt_config: config,
        }],
      }]},
    });
    const legacyConfig = {
      host: 'localhost', port: 1883, topic: 'events', action: 'publish', payload: '',
      tls: false, username: null, password: null,
    };

    const legacy = parseCollectionImportJson(JSON.stringify(makeExport(legacyConfig)));
    expect(legacy.items[0]).toMatchObject({
      type: 'folder',
      items: [{type: 'request', request: {mqtt_config: {qos: 0}}}],
    });
    expect(() => parseCollectionImportJson(JSON.stringify(makeExport({...legacyConfig, qos: 3}))))
      .toThrow('ungültige Konfigurationsfelder');
  });

  it('imports legacy YAATA Kafka configs with plaintext defaults', () => {
    const parsed = parseCollectionImportJson(JSON.stringify({
      format: 'yaata.collection',
      version: 1,
      collection: {name: 'Legacy', folders: [{
        name: 'Events', folders: [], requests: [{
          name: 'Consume', method: 'GET', request_type: 'kafka', url: '', headers: [], query_params: [], body: null,
          kafka_config: {broker: 'local-dev', topic: 'events', action: 'consume', consumer_group: '', offset: 'latest', payload: ''},
        }],
      }]},
    }));

    expect(parsed.items[0]).toMatchObject({
      type: 'folder',
      items: [{type: 'request', request: {kafka_config: {
        broker: 'local-dev', security_protocol: 'PLAINTEXT', sasl_mechanism: null,
      }}}],
    });
  });

  it('rejects YAATA Kafka configs with incomplete SASL settings', () => {
    const invalidExport = {
      format: 'yaata.collection',
      version: 1,
      collection: {name: 'Invalid', folders: [{
        name: 'Events', folders: [], requests: [{
          name: 'Consume', method: 'GET', request_type: 'kafka', url: '', headers: [], query_params: [], body: null,
          kafka_config: {
            broker: 'kafka.example.test:9092', topic: 'events', action: 'consume', consumer_group: '', offset: 'latest', payload: '',
            security_protocol: 'SASL_SSL', sasl_mechanism: 'PLAIN', sasl_plain_username: null, sasl_plain_password: null,
          },
        }],
      }]},
    };

    expect(() => parseCollectionImportJson(JSON.stringify(invalidExport))).toThrow('unvollständige');
  });

  it('rejects invalid JSON, unsupported JSON formats, and malformed cURL commands', () => {
    expect(() => parseCollectionImportJson('{')).toThrow('kein gültiges JSON');
    expect(() => parseCollectionImportJson('{"unknown":true}')).toThrow('Unterstützt werden');
    expect(() => parseCollectionImportJson(JSON.stringify({format: 'yaata.collection', version: 2}))).toThrow('Version');
    expect(() => parseCollectionImportJson(JSON.stringify({
      format: 'yaata.collection',
      version: 1,
      collection: {name: 'Bad', folders: [{name: 'Missing fields'}]},
    }))).toThrow('Ordner ohne Name');
    expect(() => parseCurlImport('GET https://api.example.test')).toThrow('vollständigen cURL-Befehl');
    expect(() => parseCurlImport("curl 'https://api.example.test")).toThrow('nicht geschlossenes Anführungszeichen');
  });
});
