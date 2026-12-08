# Yaata

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 21.1.2.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Translations

The interface uses `ngx-translate`. Language-neutral keys in templates are resolved using the language catalogs `src/app/i18n/de.ts` and `src/app/i18n/en.ts`; never use user-provided request content or names as translation keys. Dynamic text uses named interpolation parameters. The language selector applies changes immediately, stores the selection locally when available, and defaults to German. The HTML document language follows the selection.

To add another language, create its catalog with the same keys and interpolation parameters, register it in `translations.ts`, and add its code and native label to `availableLanguages`. German is the fallback for missing translations. The catalog consistency test checks all registered translations for matching keys and parameters.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## WebSocket requests

WebSocket requests use a backend proxy so session cookies, request headers, and variable values aren't sent to the target by the browser. The browser connection uses the authenticated session cookie and requires an exact `Origin` match. The origin of the configured public `host` is allowed automatically (scheme, hostname, and port; any URL path is ignored); add other frontend origins to `websocket_allowed_origins` (don't use `*`). This check uses the configured host, not client-supplied `Host` or forwarded headers. A reverse proxy must forward WebSocket upgrade requests.

The proxy allows publicly routable targets by default and pins the resolved IP for the connection. Private/local targets are rejected unless their exact hostname or IP is explicitly listed in `websocket_allowed_hosts`; the development `backend/config.yaml` allows loopback targets for local testing. Use `wss://` for remote services, especially when request headers contain credentials.

Only text messages are supported, each message is limited to 1 MiB, the in-memory message log is capped at 200 entries / 2 MiB, and the per-process proxy limit is 32 concurrent connections. Messages are held in the view only and aren't written to HTTP request history. Environment and request-history variables in the URL, handshake headers, or sent text are resolved server-side.

## Workspace collaboration

When a workspace is selected, the browser opens an authenticated collaboration WebSocket using the session cookie and the same exact-origin validation as the request proxy. The configured public `host` origin is allowed automatically; list any additional frontend origins under `websocket_allowed_origins`. The connection exchanges only edit-lock metadata and workspace revision numbers, not request bodies or environment values. Request, folder, and collection edit locks are shared through the database, renewed every 15 seconds, and expire after 45 seconds if a client disappears. The backend rejects writes to resources locked by another user with HTTP `423`; lock checks cover request and folder CRUD, collection reordering, and OpenAPI synchronization. Other connected clients reload workspace data after database revisions change; an already-open request editor keeps its local draft.

Apply migration `V12__workspace_collaboration.sql` before deploying this feature. Collaboration status is shown in the collection view; if its WebSocket is unavailable, editing is disabled to avoid uncoordinated writes.

## HTTP streaming responses

HTTP responses with the `text/event-stream` content type (Server-Sent Events) are streamed through the authenticated backend execution path and displayed as raw text as it arrives. The backend's existing HTTP client supports streaming without issuing a second request; other responses, including generic chunked HTTP responses, are read normally and saved to history as before.

The view retains at most 256 Ki UTF-16 code units of stream text and indicates when older data was discarded. Streams are not saved to history; stopping a stream, starting another request, switching requests, or leaving the view closes the browser transport and the upstream connection. A proxy in front of the backend must disable response buffering for `/request/execute/stream` to deliver events promptly.

## Kafka requests

Kafka connections are configured directly in each saved Kafka request; no broker profile or credential is needed in the backend `config.yaml`. Enter one or more comma-separated bootstrap addresses in `host:port` form, the security protocol, and (for SASL) a supported mechanism and credentials. The backend must be able to reach the addresses, including broker addresses advertised in Kafka metadata. For example, use `host.docker.internal:9092` when the backend runs in Docker Desktop and Kafka runs on the host.

Supported security protocols are `PLAINTEXT`, `SSL`, `SASL_PLAINTEXT`, and `SASL_SSL`; SASL supports `PLAIN`, `SCRAM-SHA-256`, and `SCRAM-SHA-512`. TLS uses the system trust store and verifies certificates and hostnames. SASL username/password and broker addresses support the current user's collection-environment variables (for example `${env.KAFKA_PASSWORD}`). Kafka configuration is stored with the request and included in YAATA collection exports; prefer personal environment variables for secrets, restrict collection access, and treat exported files as sensitive. The backend connects to the configured addresses, so Kafka requests can reach networks accessible to the backend; deployments should apply appropriate network egress controls.

The authenticated endpoints are `POST /kafka/publish` and `POST /kafka/consume`. Publish and consume use the saved Kafka request and the current user's selected collection environment. Consume returns newline-delimited JSON frames (`start`, `message`, `error`, `end`) and closes the consumer when the browser stops reading or disconnects. At most 8 readers per backend process run concurrently; each Kafka record is limited to 1 MiB for display, and the browser retains at most 200 messages / approximately 2 MiB. Kafka requests require write access to their folder and never create HTTP history entries.

For a repeatable local smoke test, run a single-node Apache Kafka broker that advertises an address reachable from the backend. Create a test topic with `kafka-topics.sh --bootstrap-server localhost:9092 --create --if-not-exists --topic events`, then create a Kafka request using `localhost:9092` as the bootstrap server and `events` as the topic: publish a text/JSON message and start a consumer with offset `earliest` to see existing records. With a consumer group, Kafka's committed group position is used when available; YAATA does not commit offsets, and `earliest` / `latest` applies when the group has no committed position. Without a group, each run explicitly starts at the selected beginning or end offset.

## MQTT requests

MQTT requests connect directly to the configured broker from the backend using MQTT 3.1.1. Configure the broker host and port, a publish topic or subscribe filter, publish or live subscribe, and QoS 0, 1, or 2. The selected QoS is applied to both publish and subscription requests; the broker may negotiate a lower effective subscription QoS, which is reflected by the received message QoS. The backend must be able to resolve and reach the broker. For example, when the backend runs in Docker Desktop and Mosquitto runs on the host, use `host.docker.internal` instead of `localhost`.

When TLS is enabled, it uses the system trust store and verifies certificates and hostnames. MQTT username and password fields accept only references such as `${env.MQTT_USER}` and `${env.MQTT_PASSWORD}`; select a personal collection environment containing those keys. Credentials are never saved as plaintext in the shared request or returned to the browser. TLS is optional, but without it credentials and MQTT messages are transmitted unencrypted over the network; use TLS whenever the broker supports it. Broker address, topic, and publish payload are part of the saved request and YAATA collection exports; exported references do not contain the environment values, but treat the rest of the configuration as sensitive. The backend connects to the configured host, so deployments should apply appropriate network egress controls.

The authenticated endpoints are `POST /mqtt/publish` and `POST /mqtt/subscribe`, with a body containing the saved request `id` and optional personal `environment_id`. Subscribe returns newline-delimited JSON frames (`start`, `message`, `error`, `end`) with the saved topic/filter, UTF-8 payload, QoS, retain state, and truncation metadata; frames do not echo the resolved topic value. The browser can stop the stream at any time; at most 8 subscriptions per backend process run concurrently, each message is limited to 1 MiB, and the view retains at most 200 messages / approximately 2 MiB. MQTT requires write access to the request folder and never creates HTTP history entries.

For a local Mosquitto smoke test, start a development broker with `mosquitto -p 1883 -v` and ensure it is reachable from the backend. Create a YAATA MQTT publish request with host `localhost`, port `1883`, and topic `yaata/test`; publish a text or JSON payload at each QoS level (0, 1, and 2). Create a subscribe request with topic filter `yaata/#`, try each subscription QoS, start live reading, and publish a second message with `mosquitto_pub -h localhost -p 1883 -t yaata/test -q 2 -m '{"hello":"yaata"}'` (or use another MQTT client). Compare the selected and received QoS values; a broker can negotiate a lower QoS for delivery. If Mosquitto is on the host while the backend runs in Docker, use `host.docker.internal` in the YAATA request.

## Key-value and secret stores

The **Key-value stores** action in a workspace opens its store console and connection manager. Personal connections are private to their owner by default; the owner may grant specific operations to individual workspace members. Workspace `read` or `write` access alone never exposes a connection. A shared connection does not reveal its stored credentials, and each user selects their own active named path.

Apply migration `V14__key_value_store_instances.sql` before using this feature. Configure a server-side network allowlist and an encryption key in the backend `config.yaml`; never commit the encryption key or provide values through the browser:

```yaml
key_value_store_allowed_networks:
  - 10.20.0.0/16
key_value_store_encryption_key: "<at-least-32-character-random-secret-from-your-secret-manager>"
```

Generate a random key with a secret manager or `openssl rand -base64 48`. Keep it stable and backed up: changing it makes previously encrypted connection credentials unreadable. Every network provider endpoint must be an IP literal contained in `key_value_store_allowed_networks`; DNS names, redirects, environment HTTP proxies, and addresses outside the allowlist are rejected. HTTPS certificate verification is always enabled, and the HTTP client does not follow redirects or trust environment proxies. Cloud/SDK providers that require DNS names or contact multiple endpoints remain unsupported; they must not be enabled by simply allowing arbitrary hostnames or by relying on SDK defaults. Any future DNS-capable transport must use server-configured exact provider host/port policies, re-resolve and validate all returned IP addresses for each connection, bind the socket to a validated address while retaining TLS hostname verification, and enforce egress limits for every service and credential endpoint. Unencrypted HTTP is accepted only for loopback when both the connection's development option and the server allowlist permit loopback.

Administrators may optionally publish workspace-scoped server templates. A template's endpoint must also be in the network allowlist, and each user must be listed explicitly with per-operation permissions. Secret templates use a `tokenEnv` reference to a backend process environment variable; neither the variable name nor its value is returned to the frontend. Example:

```yaml
key_value_store_allowed_networks:
  - 10.20.0.0/16
key_value_store_encryption_key: "<random-secret-from-secret-manager>"
key_value_store_templates:
  - id: shared-consul
    providerId: consul
    displayName: Shared Consul
    storeKind: kv
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    allowedUserIds:
      - 12cdcb52-9011-4d16-b752-a22f8f2f25c1
    permissions:
      12cdcb52-9011-4d16-b752-a22f8f2f25c1:
        - get
        - exists
        - health
    consul:
      baseUrl: https://10.20.1.15:8501
      datacenter: dc1
      timeoutSeconds: 3
```

Redis connections support `get`, `set`, `delete`, `exists`, health checks, UTF-8/Base64 values, and prefix listing through the shared `/kv/operations` API. Configure an IP-literal host covered by the same server allowlist, port, database index (`0`–`15`), optional ACL username, TLS (enabled by default), and timeout. Personal Redis passwords are encrypted at rest and never returned; a server template may use `passwordEnv` to reference a backend environment variable. TLS verifies certificates and hostnames; unencrypted Redis is accepted only for an explicitly enabled loopback address. Sentinel and cluster topologies are not supported.

Redis listing uses native cursor-based `SCAN`, never `KEYS`. Enter a prefix unless a named path already scopes the scan; pages are limited to 1–1000 keys. Redis `COUNT` is only a hint, so the adapter keeps a bounded overflow buffer behind an opaque, user/instance/path/prefix-bound in-memory cursor (five-minute expiry). In multi-process deployments, requests using the same cursor must reach the same backend process. SCAN is not a snapshot and can return duplicate or missing keys while the keyspace changes. `SET` accepts an optional native expiration of 1–31,536,000 whole seconds via one atomic `SET EX` command. Omitting expiration follows Redis semantics and clears any existing TTL when the key is overwritten; expiration is not a guarantee of deletion at an exact wall-clock instant. `ifVersion` and conditional writes remain disabled. Values and returned keys are limited to 512 KiB per operation; Redis operations are not automatically retried and each short-lived client is closed after the operation.

Run the reproducible Redis integration test from the backend directory with Docker available:

```bash
RUN_REDIS_STORE_INTEGRATION=1 CONFIG_PATH=config.yaml PYTHONPATH=src .venv/bin/python -m unittest -v tests.test_redis_key_value_store_integration
```

The opt-in test starts only its own Redis `7.4.2` containers on random loopback ports and removes them afterward. It verifies password authentication, database isolation and rejection of a database unavailable on the server, missing keys, UTF-8/Base64 CRUD, native TTL expiration, paginated `SCAN`, an unreachable server, and TLS with a generated temporary CA (including hostname verification and rejection of an untrusted CA). The adapter unit tests separately cover timeout mapping and ensure that authentication, connection, timeout, and provider response details are redacted. These are isolated development tests, not production/deployment compatibility checks.

```yaml
key_value_store_templates:
  - id: shared-redis
    providerId: redis
    displayName: Shared Redis
    storeKind: kv
    workspaceId: 2bd2ff7e-bc30-43e0-8d23-fd15e3c7c75e
    allowedUserIds:
      - 12cdcb52-9011-4d16-b752-a22f8f2f25c1
    permissions:
      12cdcb52-9011-4d16-b752-a22f8f2f25c1:
        - get
        - set
        - list
        - health
    passwordEnv: REDIS_PASSWORD
    redis:
      host: 10.20.2.15
      port: 6379
      database: 0
      username: yaata
      tls: true
      timeoutSeconds: 3
```

Users can also create personal Consul connections directly in the workspace view. Tokens are encrypted with Fernet using a key derived from the configured server secret, never returned by API responses, and preserved when an edit leaves the credential field blank. For Consul `secret` stores, the default permissions are read and health only; enable writes/deletes only when required. Named paths and operation keys are relative UTF-8 paths, limited to 512 bytes, and reject absolute paths, URL/drive schemes, backslashes, control characters, traversal segments, and encoded separators or traversal syntax (including nested percent encoding). Paths are selected separately by each user. The backend checks instance existence, workspace membership, effective per-operation/template grants, and the selected path ID before contacting a provider; the connection health check also requires an explicit `health` grant.

Personal HashiCorp Vault and OpenBao connections are also available as `secret` stores. Configure the HTTPS IP endpoint, KV mount, KV engine version (`1` or `2`), optional namespace, and a token; the token is encrypted and never returned. A server template can use `providerId: vault`, `storeKind: secret`, a `vault` settings block (`baseUrl`, `mount`, `kvVersion`, and `timeoutSeconds`), and a `tokenEnv` reference to a backend environment variable. The endpoint must be covered by the same server-side network allowlist. OpenBao uses the Vault-compatible KV HTTP routes; compatibility has been verified with both protocol tests and the local integration test described below.

Run the opt-in provider integration test from the backend directory with Docker available:

```bash
RUN_KV_STORE_INTEGRATION=1 CONFIG_PATH=config.yaml PYTHONPATH=src .venv/bin/python -m unittest -v tests.test_key_value_store_integration
```

The test starts only its own temporary development containers, publishes random ports on `127.0.0.1`, and removes those containers afterward. The verified image tags are Consul `1.21.3`, HashiCorp Vault `1.19.0`, and OpenBao `2.2.0`; Vault and OpenBao are checked with KV v1 and v2 mounts. It exercises health, missing keys, UTF-8 and Base64 roundtrips, conditional writes, version reads, invalid-token rejection where the server supports token authentication, and KV-v2 soft-delete behavior. These are local development-server checks over loopback HTTP, not TLS, production-policy, or deployment compatibility tests. Existing isolated protocol tests remain the coverage for bounded responses, timeouts, redaction, and other failure mapping.

The shared authenticated API exposes `GET /kv/providers`, `GET /kv/templates?workspaceId=…`, `GET /kv/instances?workspaceId=…`, `POST /kv/instances`, `PUT`/`DELETE /kv/instances/{id}`, `PUT /kv/instances/{id}/selection`, `POST /kv/instances/{id}/test`, and the common data route `POST /kv/operations`. The backend checks workspace access, owner/grant permissions, template authorization, provider capabilities, and path membership on every operation. HTTP provider responses are read with a 1 MiB raw-body limit even when `Content-Length` is absent; the client requests identity encoding and rejects compressed responses rather than risking decompression expansion. Values are limited to 512 KiB. Each backend process pools at most 100 HTTP connections (20 keep-alive), limits each configured store to 10 concurrent operations, and limits concurrent Redis commands to 100; the operation timeout also covers waiting for per-store capacity. Provider operations are never automatically retried, because retrying a write after a timeout could duplicate a change. HTTP connections close on backend shutdown and Redis clients close after each operation. Provider errors map to fixed, redacted YAATA messages; logs omit keys, values, tokens, provider response bodies, and exception details. Listing is enabled only for providers with a bounded native listing implementation.

`GET /kv/providers` is the canonical provider catalog and lists the stable IDs known to the requirements. Its `supported` flag is true only for providers with a registered and tested backend adapter; the workspace UI may also allow a provider with an explicit configuration form to save settings while it remains unsupported for operations. Redis is supported for its explicitly enabled string operations and reports `ttl: true` and `conditionalWrite: false`. A provider newly registered by the backend remains visible as unsupported in the UI until its form and validation are implemented. The UI gates operations and optional TTL/version/CAS/binary settings using instance capabilities, while the backend rejects unsupported operations even if a client submits them directly.

Implemented providers are HashiCorp Consul KV, HashiCorp Vault KV, OpenBao KV, and Redis. Consul supports `get`, `set`, `delete`, `exists`, health checks, UTF-8/Base64 values, and compare-and-set writes via `ModifyIndex`. Vault/OpenBao support KV v1 and v2 `get`, `set`, `delete`, `exists`, and health checks; KV v2 additionally supports versioned reads and CAS writes. Redis supports `get`, `set`, `delete`, `exists`, health checks, bounded prefix listing using `SCAN`, and optional whole-second TTL on `SET`; the scan cursor is an opaque YAATA token, and the native operation is not a snapshot. Redis conditional writes remain disabled. Vault/OpenBao listing and TTL are not enabled. KV-v2 `delete` is a soft-delete of the current version and does not permanently destroy older versions; KV-v1 deletion follows that engine's native behavior. These adapters do not expose destroy/purge operations or content-type metadata. Valkey, Memcached, etcd, DynamoDB, RocksDB, LevelDB, AWS/Azure/Google secret stores, Infisical, Doppler, and Akeyless remain unsupported and require separate tested adapters.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
