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

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
