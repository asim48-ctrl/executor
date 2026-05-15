import { Context, Data, Effect, Layer, Predicate, Schema } from "effect";
import { HttpClient, HttpServer } from "effect/unstable/http";

export class OpenApiTestServerAddressError extends Data.TaggedError(
  "OpenApiTestServerAddressError",
)<{
  readonly address: unknown;
}> {}

export class OpenApiTestServerSpecError extends Data.TaggedError("OpenApiTestServerSpecError")<{
  readonly cause: unknown;
}> {}

export interface OpenApiTestServerOptions {
  readonly spec: unknown;
}

export interface OpenApiTestServerShape {
  readonly baseUrl: string;
  readonly specJson: string;
  readonly httpClientLayer: Layer.Layer<HttpClient.HttpClient, never, never>;
}

const decodeJsonSpec = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const isJsonObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const openApiSpecJsonWithServer = (
  spec: unknown,
  baseUrl: string,
): Effect.Effect<string, OpenApiTestServerSpecError> =>
  Effect.gen(function* () {
    const parsed =
      typeof spec === "string"
        ? yield* decodeJsonSpec(spec).pipe(
            Effect.mapError((cause) => new OpenApiTestServerSpecError({ cause })),
          )
        : spec;
    const withServer = isJsonObject(parsed)
      ? {
          ...parsed,
          servers: [{ url: baseUrl }],
        }
      : parsed;
    return yield* Effect.try({
      try: () => JSON.stringify(withServer),
      catch: (cause) => new OpenApiTestServerSpecError({ cause }),
    });
  });

export const makeOpenApiTestServer = (
  options: OpenApiTestServerOptions,
): Effect.Effect<
  OpenApiTestServerShape,
  OpenApiTestServerAddressError | OpenApiTestServerSpecError,
  HttpClient.HttpClient | HttpServer.HttpServer
> =>
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer;
    const address = server.address;
    if (!Predicate.isTagged(address, "TcpAddress")) {
      return yield* new OpenApiTestServerAddressError({ address });
    }

    const client = yield* HttpClient.HttpClient;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const specJson = yield* openApiSpecJsonWithServer(options.spec, baseUrl);

    return {
      baseUrl,
      specJson,
      httpClientLayer: Layer.succeed(HttpClient.HttpClient, client),
    };
  });

export class OpenApiTestServer extends Context.Service<OpenApiTestServer, OpenApiTestServerShape>()(
  "@executor-js/plugin-openapi/testing/OpenApiTestServer",
) {
  static readonly layer = (options: OpenApiTestServerOptions) =>
    Layer.effect(OpenApiTestServer, makeOpenApiTestServer(options));
}

export const TestLayers = {
  server: OpenApiTestServer.layer,
};

// ---------------------------------------------------------------------------
// Result unwrapping helper for tests written against the legacy
// `{ status, headers, data, error }` envelope. Translates a ToolResult
// emitted by the OpenAPI plugin's `invokeTool` back into that envelope
// so assertions like `result.data?.X` / `expect(result.error).toBeNull()`
// keep working.
// ---------------------------------------------------------------------------

export interface LegacyInvocationEnvelope<TData = Record<string, unknown> | unknown[] | null> {
  readonly status: number | null;
  readonly headers: Record<string, string> | null;
  readonly data: TData;
  readonly error: unknown;
}

export const unwrapInvocation = <TData = Record<string, unknown> | null>(
  raw: unknown,
): LegacyInvocationEnvelope<TData> => {
  if (raw === null || typeof raw !== "object" || !("ok" in raw)) {
    return {
      status: null,
      headers: null,
      data: raw as TData,
      error: null,
    };
  }
  const r = raw as
    | { readonly ok: true; readonly data: unknown }
    | {
        readonly ok: false;
        readonly error: { readonly status?: number; readonly details?: unknown };
      };
  if (r.ok) {
    const inner = r.data;
    if (
      inner !== null &&
      typeof inner === "object" &&
      "status" in inner &&
      "headers" in inner &&
      "data" in inner
    ) {
      const wrapped = inner as {
        readonly status: number;
        readonly headers: Record<string, string>;
        readonly data: unknown;
      };
      return {
        status: wrapped.status,
        headers: wrapped.headers,
        data: wrapped.data as TData,
        error: null,
      };
    }
    // Plain `Tool.ok(value)` (no status/headers wrapper). Expose the
    // value through `.data`.
    return {
      status: null,
      headers: null,
      data: inner as TData,
      error: null,
    };
  }
  return {
    status: r.error.status ?? null,
    headers: null,
    data: null as TData,
    error: r.error.details ?? r.error,
  };
};
