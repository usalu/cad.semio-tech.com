(() => {
  /* ../../.sbc/rc5/🧰️framework/🛍️products/💻️os/🔨️modules/🧑‍💻dev/🚚️distribution/🌐️static-site/🛰️routes/🟦️.ts */
  var STATIC_SITE_DATABASE = "semio-static-store";
  var STATIC_SITE_PARTS_CACHE = "semio-parts";
  var LIMIT = 256 * 1024 * 1024;
  var STORES = ["documents", "owners", "blobs"];
  function staticSitePartDigestV1(path) {
    return /^(?:\/r\/[a-f0-9]{12})?\/semio-parts\/([a-f0-9]{64})\.gzpart$/u.exec(path)?.[1];
  }
  function staticSitePartCacheV1(path) {
    const name = path.startsWith("/r/") ? "semio-versioned-parts" : STATIC_SITE_PARTS_CACHE;
    return { name, key: path.replace(/^\/r\/[a-f0-9]{12}(?=\/semio-parts\/)/u, "") };
  }
  async function openStaticSitePartCacheV1(scope, name) {
    try {
      return await scope.caches?.open(name);
    } catch {
      return;
    }
  }
  async function readStaticSitePartV1(part, response, progress, crypto = globalThis.crypto) {
    if (!response.ok || !response.body)
      throw new Error(`Static site part ${part.path} answered ${response.status} without a usable body`);
    const expected = staticSitePartDigestV1(part.path);
    if (!expected)
      throw new Error(`Invalid static site part address: ${part.path}`);
    const reader = response.body.getReader(), chunks = [];
    let bytes = 0;
    for (let step = await reader.read();!step.done; step = await reader.read()) {
      bytes += step.value.length;
      if (bytes > part.bytes) {
        await reader.cancel();
        throw new Error(`Static site part exceeds its declared size: ${part.path}`);
      }
      chunks.push(step.value);
      progress?.(step.value.length);
    }
    if (bytes !== part.bytes)
      throw new Error(`Invalid static site part size: ${part.path}`);
    const body = new Blob(chunks);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await body.arrayBuffer()));
    const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hex !== expected)
      throw new Error(`Invalid static site part checksum: ${part.path}`);
    return body;
  }

  class Refusal extends Error {
    status;
    constructor(status) {
      super(`refused ${status}`);
      this.status = status;
    }
  }
  function splitRoutePath(path) {
    try {
      return decodeURIComponent(path);
    } catch {
      return;
    }
  }
  function installStaticRoutesV1(site, scope = globalThis) {
    if (scope.__semioRoutes)
      return;
    const network = scope.fetch.bind(scope), seen = new Map;
    const splitFiles = new Map;
    for (const file of site.files) {
      const path = splitRoutePath(file.path);
      if (path !== undefined && !splitFiles.has(path))
        splitFiles.set(path, file);
    }
    const splitFile = (pathname) => {
      const path = splitRoutePath(pathname);
      return path === undefined ? undefined : splitFiles.get(path);
    };
    const releases = [...new Set(site.entries.flatMap((entry) => /^\/r\/([a-f0-9]{12})\//u.exec(entry)?.[1] ?? []))];
    scope.__semioRoutes = (url) => url.origin === scope.location.origin && (splitFile(url.pathname) !== undefined || releases.some((release) => url.pathname.startsWith(`/r/${release}/`)));
    const empty = (status) => new Response(null, { status, headers: { "cache-control": "no-store" } });
    const bytes = (body, type) => new Response(body, { status: 200, headers: { "content-type": type, "cache-control": "no-store" } });
    const json = (status, body) => new Response(`${JSON.stringify(body)}
`, { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    const open = () => new Promise((resolve, reject) => {
      const request = scope.indexedDB.open(STATIC_SITE_DATABASE, 1);
      request.onupgradeneeded = () => {
        for (const name of STORES)
          request.result.createObjectStore(name);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    async function transact(mode, body) {
      const database = await open();
      try {
        return await new Promise((resolve, reject) => {
          const transaction = database.transaction(STORES, mode, { durability: "strict" });
          let answer, complete = false, finished = false;
          const finish = () => {
            if (complete && finished)
              resolve(answer);
          };
          transaction.oncomplete = () => {
            complete = true;
            finish();
          };
          transaction.onabort = () => reject(transaction.error ?? new DOMException("transaction aborted", "AbortError"));
          const store = {
            get: (name, key) => new Promise((ready, fail) => {
              const request = transaction.objectStore(name).get(key);
              request.onsuccess = () => ready(request.result);
              request.onerror = () => fail(request.error ?? new Error("IndexedDB read failed"));
            }),
            put: (name, key, value) => void transaction.objectStore(name).put(value, key),
            refuse: (status) => {
              throw new Refusal(status);
            }
          };
          Promise.resolve().then(() => body(store)).then((value) => {
            answer = value;
            finished = true;
            finish();
          }, (error) => {
            try {
              transaction.abort();
            } catch {}
            reject(error);
          });
        });
      } finally {
        database.close();
      }
    }
    const unchanged = (key, row) => (seen.get(key) ?? 0) === (row?.revision ?? 0);
    async function backbone(request, url) {
      const uri = url.searchParams.get("uri");
      if (!uri)
        return empty(400);
      const key = `${uri}
${url.searchParams.get("documentId") ?? "studio"}`;
      const prefix = "/semio-backbone/canonical-bootstrap/";
      const action = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : null;
      if (action === null && request.method === "GET") {
        const found = await transact("readonly", async (store) => ({ owner: await store.get("owners", key), row: await store.get("documents", key) }));
        seen.set(key, found.row?.revision ?? 0);
        const hidden = found.owner && found.owner.state !== "generic" && found.owner.state !== "published";
        return found.row && !hidden ? bytes(found.row.body, "application/octet-stream") : empty(204);
      }
      const body = await request.arrayBuffer();
      if (body.byteLength > LIMIT)
        return empty(413);
      if (action === null && request.method === "PUT") {
        const revision = await transact("readwrite", async (store) => {
          const owner = await store.get("owners", key), row = await store.get("documents", key);
          if (owner?.state === "reserved" || owner?.state === "published" || !unchanged(key, row))
            store.refuse(409);
          const next = (row?.revision ?? 0) + 1;
          if (owner?.state === "retired")
            store.put("owners", key, { epoch: owner.epoch, state: "generic" });
          store.put("documents", key, { revision: next, body });
          return next;
        });
        seen.set(key, revision);
        return bytes(new Uint8Array, "application/octet-stream");
      }
      if (action === "reserve" && request.method === "POST") {
        const capability = Array.from(scope.crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        const epoch = await transact("readwrite", async (store) => {
          const owner = await store.get("owners", key);
          if (!unchanged(key, await store.get("documents", key)))
            store.refuse(409);
          const next = (owner?.epoch ?? 0) + 1;
          store.put("owners", key, { epoch: next, capability, state: "reserved" });
          return next;
        });
        return json(201, { schema: "semio.backbone.canonical-bootstrap-folder-mirror-owner/v1", epoch, capability });
      }
      const steps = { stage: "PUT", publish: "POST", retire: "POST" };
      if (action === null || steps[action] !== request.method)
        return empty(405);
      const epoch = Number(request.headers.get("x-semio-canonical-bootstrap-epoch"));
      const capability = (request.headers.get("authorization") ?? "").replace(/^SemioFolderBootstrap /u, "");
      const revision = await transact("readwrite", async (store) => {
        const owner = await store.get("owners", key);
        if (!owner || owner.epoch !== epoch || owner.capability !== capability || (action === "retire" ? owner.state !== "reserved" && owner.state !== "published" : owner.state !== "reserved"))
          return store.refuse(409);
        if (action === "stage")
          store.put("owners", key, { ...owner, archive: body });
        if (action === "retire")
          store.put("owners", key, { epoch, capability, state: "retired" });
        if (action !== "publish")
          return;
        if (!owner.archive)
          return store.refuse(409);
        const row = await store.get("documents", key), next = (row?.revision ?? 0) + 1;
        store.put("documents", key, { revision: next, body: owner.archive });
        store.put("owners", key, { epoch, capability, state: "published" });
        return next;
      });
      if (revision !== undefined)
        seen.set(key, revision);
      return empty(204);
    }
    async function blob(request, url) {
      if (request.method === "PUT") {
        const hash = url.searchParams.get("hash");
        if (!hash)
          return json(422, { code: "blob.hash-mismatch" });
        const body = await request.arrayBuffer(), type = url.searchParams.get("mediaType") ?? "application/octet-stream";
        await transact("readwrite", async (store) => {
          if (!await store.get("blobs", hash))
            store.put("blobs", hash, { type, body });
        });
        return json(200, { hash });
      }
      if (request.method !== "GET")
        return empty(405);
      const hash = url.pathname.slice("/semio-blob/".length);
      if (!hash)
        return empty(400);
      const row = await transact("readonly", (store) => store.get("blobs", hash));
      return row ? bytes(row.body, row.type) : empty(404);
    }
    async function part(row, signal) {
      const { path } = row;
      const { name, key } = staticSitePartCacheV1(path);
      const cache = await openStaticSitePartCacheV1(scope, name);
      const held = await cache?.match(key).catch(() => {
        return;
      });
      signal.throwIfAborted();
      if (held)
        return held;
      const payload = await readStaticSitePartV1(row, await network(path, { signal }), undefined, scope.crypto);
      signal.throwIfAborted();
      const verified = new Response(payload, { headers: { "content-type": "application/gzip" } });
      await cache?.put(key, verified.clone()).catch(() => {
        return;
      });
      return verified;
    }
    function joined(file, requestSignal) {
      const cancellation = new AbortController;
      const signal = AbortSignal.any([requestSignal, cancellation.signal]);
      let index = 0, reader;
      const parts = new ReadableStream({
        async pull(controller) {
          for (;; ) {
            signal.throwIfAborted();
            if (!reader) {
              if (index === file.parts.length)
                return controller.close();
              reader = (await part(file.parts[index++], signal)).body.getReader();
            }
            const step = await reader.read();
            signal.throwIfAborted();
            if (!step.done)
              return controller.enqueue(step.value);
            reader.releaseLock();
            reader = undefined;
          }
        },
        cancel(reason) {
          cancellation.abort(reason);
          return reader?.cancel(reason);
        }
      });
      const body = file.encoding === "identity" ? parts : parts.pipeThrough(new DecompressionStream("gzip"));
      return new Response(body, { headers: { "content-type": file.type } });
    }
    const failed = (error) => error instanceof Refusal ? empty(error.status) : error?.name === "QuotaExceededError" ? json(507, { code: "storage.full" }) : new Response(String(error), { status: 500 });
    function local(url) {
      if (url.origin !== scope.location.origin)
        return;
      if (site.documentStorage !== "application") {
        if (url.pathname === "/semio-backbone" || url.pathname.startsWith("/semio-backbone/"))
          return (request) => backbone(request, url).catch(failed);
        if (url.pathname === "/semio-blob" || url.pathname.startsWith("/semio-blob/"))
          return (request) => blob(request, url).catch(failed);
      }
      const file = splitFile(url.pathname);
      return file ? async (request) => joined(file, request.signal) : undefined;
    }
    scope.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), scope.location.href);
      const answer = local(url);
      return answer ? answer(new Request(input instanceof Request ? input : url, init)) : network(input, init);
    };
  }

  /* ../../.sbc/rc5/🧰️framework/🛍️products/💻️os/🔨️modules/🧑‍💻dev/🚚️distribution/🌐️static-site/🛰️routes/🚪️install/🟦️.ts */
  installStaticRoutesV1({ version: 1, files: [{ path: "/r/9069a1f237f0/%F0%9F%94%8C%EF%B8%8Fplugin-modules/%F0%9F%93%90%EF%B8%8Fcad/semio_hub_cad_component.core.wasm", type: "application/wasm", bytes: 340933536, sha256: "f55fec47c591c9fbd797a1618a8b1992c9334073c1d70254196127739f199388", parts: [{ path: "/r/9069a1f237f0/semio-parts/7121f467032b4987bff006a921d9640711ccee6cd966341ef8a3807b0f89515f.gzpart", bytes: 20971520 }, { path: "/r/9069a1f237f0/semio-parts/a17e51f1f9e6c5d6999145da960e8b9655aaaf192a0e417f1e7eca6cbd672af7.gzpart", bytes: 20971520 }, { path: "/r/9069a1f237f0/semio-parts/a9f59858488eb48f8d4752e4fa4320caf224bb4a3b04ba149c7c1981c3ca1522.gzpart", bytes: 10358450 }] }], entries: ["/r/9069a1f237f0/assets/-W9xsMvX.js"], documentStorage: "application" });
})();

import { inputStreamCreate, ioErrorCreate, outputStreamCreate, pollableCreate } from "./io.js";
export { InMemoryHttpClient } from "./in-memory-http.js";
const symbolDispose = Symbol.dispose || Symbol.for("dispose");
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const forbiddenHeaders = new Set(["connection", "keep-alive", "host"]);
const DEFAULT_HTTP_TIMEOUT_NS = 600000000000n;
// RFC 9110 compliant header validation
const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FIELD_VALUE_RE = /^[\t\x20-\x7E\x80-\xFF]*$/;
const BRACKETED_IPV6_AUTHORITY_RE = /^\[([0-9A-Fa-f:.]+)\](?::([0-9]+))?$/;
const DNS_OR_IPV4_AUTHORITY_RE = /^([a-zA-Z0-9.-]+)(?::([0-9]+))?$/;
function validateHeaderName(name) {
    if (!TOKEN_RE.test(name)) {
        throw { tag: "invalid-syntax" };
    }
}
function validateHeaderValue(value) {
    const str = typeof value === "string" ? value : utf8Decoder.decode(value);
    if (!FIELD_VALUE_RE.test(str)) {
        throw { tag: "invalid-syntax" };
    }
}
class Fields {
    #immutable = false;
    #entries = [];
    #table = new Map();
    static fromList(entries) {
        const fields = new Fields();
        for (const [key, value] of entries) {
            fields.append(key, value);
        }
        return fields;
    }
    get(name) {
        const tableEntries = this.#table.get(name.toLowerCase());
        if (!tableEntries) {
            return [];
        }
        return tableEntries.map(([, v]) => v);
    }
    /**
     * WIT spec (https://github.com/WebAssembly/WASI/blob/91bb44c3c3a9b1e09187db23c85fa844d1fd6b15/proposals/http/wit/types.wit#L215-L223):
     *
     * > Set all of the values for a name. Clears any existing values for that
     * > name, if they have been set.
     * >
     * > Fails with `header-error.immutable` if the `fields` are immutable.
     * >
     * > Fails with `header-error.invalid-syntax` if the `field-name` or any of
     * > the `field-value`s are syntactically invalid.
     *
     * The existing-branch splice/reuse is an allocation optimization — values are cleared, not retained.
     */
    set(name, values) {
        if (this.#immutable) {
            throw { tag: "immutable" };
        }
        validateHeaderName(name);
        for (const value of values) {
            validateHeaderValue(value);
        }
        const lowercased = name.toLowerCase();
        if (forbiddenHeaders.has(lowercased)) {
            throw { tag: "forbidden" };
        }
        const tableEntries = this.#table.get(lowercased);
        if (tableEntries) {
            this.#entries = this.#entries.filter((entry) => !tableEntries.includes(entry));
            tableEntries.splice(0, tableEntries.length);
        }
        else {
            this.#table.set(lowercased, []);
        }
        const newTableEntries = this.#table.get(lowercased);
        for (const value of values) {
            const entry = [name, value];
            this.#entries.push(entry);
            newTableEntries.push(entry);
        }
    }
    has(name) {
        return this.#table.has(name.toLowerCase());
    }
    delete(name) {
        if (this.#immutable) {
            throw { tag: "immutable" };
        }
        const lowercased = name.toLowerCase();
        const tableEntries = this.#table.get(lowercased);
        if (tableEntries) {
            this.#entries = this.#entries.filter((entry) => !tableEntries.includes(entry));
            this.#table.delete(lowercased);
        }
    }
    append(name, value) {
        if (this.#immutable) {
            throw { tag: "immutable" };
        }
        validateHeaderName(name);
        validateHeaderValue(value);
        const lowercased = name.toLowerCase();
        if (forbiddenHeaders.has(lowercased)) {
            throw { tag: "forbidden" };
        }
        const entry = [name, value];
        this.#entries.push(entry);
        const tableEntries = this.#table.get(lowercased);
        if (tableEntries) {
            tableEntries.push(entry);
        }
        else {
            this.#table.set(lowercased, [entry]);
        }
    }
    entries() {
        return this.#entries;
    }
    clone() {
        return fieldsFromEntriesChecked(this.#entries);
    }
    static _lock(fields) {
        fields.#immutable = true;
        return fields;
    }
    static _fromEntriesChecked(entries) {
        const fields = new Fields();
        fields.#entries = entries;
        for (const entry of entries) {
            const lowercase = entry[0].toLowerCase();
            const existing = fields.#table.get(lowercase);
            if (existing) {
                existing.push(entry);
            }
            else {
                fields.#table.set(lowercase, [entry]);
            }
        }
        return fields;
    }
}
const fieldsLock = Fields._lock;
// @ts-expect-error - Deleting static method
delete Fields._lock;
const fieldsFromEntriesChecked = Fields._fromEntriesChecked;
// @ts-expect-error - Deleting static method
delete Fields._fromEntriesChecked;
class RequestOptions {
    #connectTimeout;
    #firstByteTimeout;
    #betweenBytesTimeout;
    connectTimeout() {
        return this.#connectTimeout;
    }
    setConnectTimeout(duration) {
        if (duration !== undefined && duration < 0n) {
            throw new Error("duration must not be negative");
        }
        this.#connectTimeout = duration;
    }
    firstByteTimeout() {
        return this.#firstByteTimeout;
    }
    setFirstByteTimeout(duration) {
        if (duration !== undefined && duration < 0n) {
            throw new Error("duration must not be negative");
        }
        this.#firstByteTimeout = duration;
    }
    betweenBytesTimeout() {
        return this.#betweenBytesTimeout;
    }
    setBetweenBytesTimeout(duration) {
        if (duration !== undefined && duration < 0n) {
            throw new Error("duration must not be negative");
        }
        this.#betweenBytesTimeout = duration;
    }
}
class OutgoingBody {
    #outputStream = null;
    #chunks = [];
    #finished = false;
    #resolveFinished;
    #finishedPromise = new Promise((resolve) => (this.#resolveFinished = resolve));
    #requestStream = null;
    #requestStreamController = null;
    #requestStreamCancelled = false;
    write() {
        const outputStream = this.#outputStream;
        if (outputStream === null) {
            throw undefined;
        }
        this.#outputStream = null;
        return outputStream;
    }
    static finish(body, trailers) {
        if (trailers) {
            throw { tag: "internal-error", val: "trailers unsupported" };
        }
        if (body.#finished) {
            throw { tag: "internal-error", val: "body already finished" };
        }
        body.#finished = true;
        if (!body.#requestStreamCancelled) {
            body.#requestStreamController?.close();
        }
        body.#resolveFinished();
    }
    #bodyData() {
        if (this.#chunks.length === 0) {
            return null;
        }
        let totalLen = 0;
        for (const chunk of this.#chunks) {
            totalLen += chunk.byteLength;
        }
        const result = new Uint8Array(totalLen);
        let offset = 0;
        for (const chunk of this.#chunks) {
            result.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return result;
    }
    static async _finishedBodyData(outgoingBody) {
        await outgoingBody.#finishedPromise;
        return outgoingBody.#bodyData();
    }
    static _requestBodyStream(outgoingBody) {
        if (outgoingBody.#requestStream === null) {
            outgoingBody.#requestStream = new ReadableStream({
                start(controller) {
                    outgoingBody.#requestStreamController = controller;
                    for (const chunk of outgoingBody.#chunks) {
                        controller.enqueue(chunk);
                    }
                    outgoingBody.#chunks.length = 0;
                    if (outgoingBody.#finished) {
                        controller.close();
                    }
                },
                cancel() {
                    outgoingBody.#requestStreamCancelled = true;
                },
            });
        }
        return outgoingBody.#requestStream;
    }
    static _create() {
        const outgoingBody = new OutgoingBody();
        const chunks = outgoingBody.#chunks;
        outgoingBody.#outputStream = outputStreamCreate({
            write(buf) {
                if (outgoingBody.#finished || outgoingBody.#requestStreamCancelled) {
                    throw { tag: "closed" };
                }
                const chunk = new Uint8Array(buf);
                if (outgoingBody.#requestStreamController) {
                    outgoingBody.#requestStreamController.enqueue(chunk);
                }
                else {
                    chunks.push(chunk);
                }
            },
            blockingFlush() { },
            subscribe() {
                return pollableCreate();
            },
        });
        return outgoingBody;
    }
    [symbolDispose]() { }
}
const outgoingBodyCreate = OutgoingBody._create;
// @ts-expect-error - Deleting static method
delete OutgoingBody._create;
const outgoingBodyFinishedData = OutgoingBody._finishedBodyData;
// @ts-expect-error - Deleting static method
delete OutgoingBody._finishedBodyData;
const outgoingBodyRequestStream = OutgoingBody._requestBodyStream;
// @ts-expect-error - Deleting static method
delete OutgoingBody._requestBodyStream;
class OutgoingRequest {
    #method = { tag: "get" };
    #scheme = undefined;
    #pathWithQuery = undefined;
    #authority = undefined;
    #headers;
    #body;
    #bodyRequested = false;
    constructor(headers) {
        fieldsLock(headers);
        this.#headers = headers;
        this.#body = outgoingBodyCreate();
    }
    body() {
        if (this.#bodyRequested) {
            throw new Error("Body already requested");
        }
        this.#bodyRequested = true;
        return this.#body;
    }
    method() {
        return this.#method;
    }
    setMethod(method) {
        if (method.tag === "other" && method.val && !method.val.match(/^[a-zA-Z-]+$/)) {
            throw undefined;
        }
        this.#method = method;
    }
    pathWithQuery() {
        return this.#pathWithQuery;
    }
    setPathWithQuery(pathWithQuery) {
        if (pathWithQuery && !pathWithQuery.match(/^[/?][a-zA-Z0-9.\-_~!$&'()*+,;=:@%?/]*$/)) {
            throw undefined;
        }
        this.#pathWithQuery = pathWithQuery;
    }
    scheme() {
        return this.#scheme;
    }
    setScheme(scheme) {
        if (scheme?.tag === "other" && scheme.val && !scheme.val.match(/^[a-zA-Z]+$/)) {
            throw undefined;
        }
        this.#scheme = scheme;
    }
    authority() {
        return this.#authority;
    }
    setAuthority(authority) {
        if (authority !== undefined) {
            const match = authority.startsWith("[")
                ? authority.match(BRACKETED_IPV6_AUTHORITY_RE)
                : authority.match(DNS_OR_IPV4_AUTHORITY_RE);
            if (!match || (match[2] !== undefined && Number(match[2]) > 65535)) {
                throw undefined;
            }
            try {
                const parsed = new URL(`http://${authority}/`);
                if (parsed.username || parsed.password || !parsed.hostname) {
                    throw undefined;
                }
            }
            catch {
                throw undefined;
            }
        }
        this.#authority = authority;
    }
    headers() {
        return this.#headers;
    }
    [symbolDispose]() { }
    static _handle(request, options, config = {}) {
        const scheme = schemeString(request.#scheme);
        const method = "val" in request.#method ? request.#method.val : request.#method.tag;
        if (!request.#pathWithQuery) {
            throw { tag: "HTTP-request-URI-invalid" };
        }
        const url = `${scheme}//${request.#authority || ""}${request.#pathWithQuery}`;
        const headers = new Headers();
        for (const [key, value] of request.#headers.entries()) {
            const lowerKey = key.toLowerCase();
            if (!forbiddenHeaders.has(lowerKey)) {
                headers.append(key, utf8Decoder.decode(value));
            }
        }
        // Request streams are opt-in because Firefox and Safari do not yet support them.
        // The portable default buffers until the guest explicitly finishes the body.
        const bodyData = request.#bodyRequested
            ? config.streamingRequestBodies
                ? outgoingBodyRequestStream(request.#body)
                : outgoingBodyFinishedData(request.#body)
            : null;
        let timeoutMs = Number(DEFAULT_HTTP_TIMEOUT_NS / 1000000n);
        if (options) {
            const ct = options.connectTimeout?.() ?? DEFAULT_HTTP_TIMEOUT_NS;
            const fbt = options.firstByteTimeout?.() ?? DEFAULT_HTTP_TIMEOUT_NS;
            const minTimeout = ct < fbt ? ct : fbt;
            timeoutMs = Number(minTimeout / 1000000n);
        }
        return futureIncomingResponseCreate(url, method.toUpperCase(), headers, bodyData, timeoutMs);
    }
}
const outgoingRequestHandle = OutgoingRequest._handle;
// @ts-expect-error - Deleting static method
delete OutgoingRequest._handle;
class IncomingBody {
    #finished = false;
    #stream = null;
    stream() {
        if (!this.#stream) {
            throw undefined;
        }
        const stream = this.#stream;
        this.#stream = null;
        return stream;
    }
    static finish(incomingBody) {
        if (incomingBody.#finished) {
            throw new Error("incoming body already finished");
        }
        incomingBody.#finished = true;
        return futureTrailersCreate();
    }
    [symbolDispose]() { }
    static _create(fetchResponse, bufferedBody) {
        const incomingBody = new IncomingBody();
        let buffer = bufferedBody ?? null;
        let bufferOffset = 0;
        let done = bufferedBody !== undefined;
        let reader = null;
        let readPromise = null;
        let readError = null;
        let disposed = false;
        function ready() {
            return done || (buffer !== null && bufferOffset < buffer.byteLength);
        }
        function startRead() {
            if (readPromise || ready()) {
                return;
            }
            if (!fetchResponse.body) {
                done = true;
                return;
            }
            reader ??= fetchResponse.body.getReader();
            const activeReader = reader;
            readPromise = (async () => {
                try {
                    // Empty Fetch chunks do not make a WASI input stream readable.
                    // Keep a single read in flight and buffer at most one nonempty chunk.
                    while (!done) {
                        const result = await activeReader.read();
                        if (disposed) {
                            return;
                        }
                        if (result.done) {
                            done = true;
                        }
                        else if (result.value.byteLength > 0) {
                            buffer = result.value;
                            bufferOffset = 0;
                            return;
                        }
                    }
                }
                catch (cause) {
                    done = true;
                    if (!disposed) {
                        readError = ioErrorCreate(cause instanceof Error ? cause.message : String(cause));
                    }
                }
                finally {
                    readPromise = null;
                    if (done) {
                        activeReader.releaseLock();
                    }
                }
            })();
        }
        async function waitForReadable() {
            while (!ready()) {
                startRead();
                await readPromise;
            }
        }
        function read(len) {
            if (readError) {
                const error = readError;
                readError = null;
                throw { tag: "last-operation-failed", val: error };
            }
            if (done && (buffer === null || bufferOffset >= buffer.byteLength)) {
                throw { tag: "closed" };
            }
            if (buffer === null || bufferOffset >= buffer.byteLength) {
                startRead();
                return new Uint8Array(0);
            }
            const toRead = Math.min(Number(len), buffer.byteLength - bufferOffset);
            const slice = buffer.slice(bufferOffset, bufferOffset + toRead);
            bufferOffset += toRead;
            if (bufferOffset >= buffer.byteLength) {
                buffer = null;
                bufferOffset = 0;
                startRead();
            }
            return slice;
        }
        function blockingRead(len) {
            if (len === 0n || ready()) {
                return read(len);
            }
            return waitForReadable().then(() => read(len));
        }
        function blockingSkip(len) {
            const result = blockingRead(len);
            return result instanceof Promise
                ? result.then((bytes) => BigInt(bytes.byteLength))
                : BigInt(result.byteLength);
        }
        incomingBody.#stream = inputStreamCreate({
            read,
            // WIT declares synchronous signatures; JSPI awaits these host results
            // for blocking imports. Preserve synchronous results for buffered bodies.
            blockingRead: blockingRead,
            blockingSkip: blockingSkip,
            subscribe() {
                return pollableCreate({ ready, wait: waitForReadable });
            },
            drop() {
                disposed = true;
                done = true;
                buffer = null;
                readError = null;
                if (reader) {
                    const activeReader = reader;
                    void activeReader
                        .cancel()
                        .catch(() => { })
                        .finally(() => {
                        activeReader.releaseLock();
                    });
                }
            },
        });
        if (bufferedBody === undefined) {
            startRead();
        }
        return incomingBody;
    }
}
const incomingBodyCreate = IncomingBody._create;
// @ts-expect-error - Deleting static method
delete IncomingBody._create;
class IncomingResponse {
    #headers;
    #status = 0;
    #body;
    status() {
        return this.#status;
    }
    headers() {
        return this.#headers;
    }
    consume() {
        if (this.#body === undefined) {
            throw undefined;
        }
        const body = this.#body;
        this.#body = undefined;
        return body;
    }
    [symbolDispose]() { }
    static _create(fetchResponse) {
        const res = new IncomingResponse();
        res.#status = fetchResponse.status;
        const headerEntries = [];
        const encoder = new TextEncoder();
        fetchResponse.headers.forEach((value, key) => {
            headerEntries.push([key, encoder.encode(value)]);
        });
        res.#headers = fieldsLock(fieldsFromEntriesChecked(headerEntries));
        res.#body = incomingBodyCreate(fetchResponse);
        return res;
    }
}
const incomingResponseCreate = IncomingResponse._create;
// @ts-expect-error - Deleting static method
delete IncomingResponse._create;
class IncomingRequest {
    #request;
    #headers;
    #body;
    method() {
        const method = this.#request.method.toLowerCase();
        return { tag: method };
    }
    pathWithQuery() {
        const url = new URL(this.#request.url);
        return `${url.pathname}${url.search}`;
    }
    scheme() {
        const protocol = new URL(this.#request.url).protocol;
        if (protocol === "http:") {
            return { tag: "HTTP" };
        }
        if (protocol === "https:") {
            return { tag: "HTTPS" };
        }
        return { tag: "other", val: protocol.slice(0, -1) };
    }
    authority() {
        return new URL(this.#request.url).host;
    }
    headers() {
        return this.#headers;
    }
    consume() {
        if (!this.#body) {
            throw new Error("incoming request body already consumed");
        }
        const body = this.#body;
        this.#body = undefined;
        return body;
    }
    static _create(request, bufferedBody) {
        const incoming = new IncomingRequest();
        incoming.#request = request.clone();
        const encoder = new TextEncoder();
        incoming.#headers = fieldsLock(fieldsFromEntriesChecked([...request.headers.entries()].map(([name, value]) => [
            name,
            encoder.encode(value),
        ])));
        incoming.#body = incomingBodyCreate(new Response(request.body), bufferedBody);
        return incoming;
    }
    static _toRequest(request) {
        return request.#request;
    }
}
const incomingRequestCreate = IncomingRequest._create;
// @ts-expect-error - Deleting static method
delete IncomingRequest._create;
const incomingRequestToRequest = IncomingRequest._toRequest;
// @ts-expect-error - Deleting static method
delete IncomingRequest._toRequest;
class OutgoingResponse {
    #headers;
    #status = 200;
    #body = outgoingBodyCreate();
    #bodyRequested = false;
    constructor(headers) {
        fieldsLock(headers);
        this.#headers = headers;
    }
    statusCode() {
        return this.#status;
    }
    setStatusCode(statusCode) {
        if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 999) {
            throw new TypeError("invalid HTTP status code");
        }
        this.#status = statusCode;
    }
    headers() {
        return this.#headers;
    }
    body() {
        if (this.#bodyRequested) {
            throw new Error("outgoing response body already requested");
        }
        this.#bodyRequested = true;
        return this.#body;
    }
    static async _toResponse(response) {
        const headers = new Headers();
        for (const [name, value] of response.#headers.entries()) {
            headers.append(name, utf8Decoder.decode(value));
        }
        const body = response.#bodyRequested
            ? await outgoingBodyFinishedData(response.#body)
            : null;
        return new Response(body, {
            status: response.#status,
            headers,
        });
    }
}
const outgoingResponseToResponse = OutgoingResponse._toResponse;
// @ts-expect-error - Deleting static method
delete OutgoingResponse._toResponse;
class ResponseOutparam {
    #used = false;
    #resolve;
    #reject;
    static set(param, response) {
        if (param.#used) {
            throw new Error("response outparam already set");
        }
        param.#used = true;
        if (response.tag === "ok") {
            void outgoingResponseToResponse(response.val).then(param.#resolve, param.#reject);
        }
        else {
            param.#resolve(new Response(`WASI HTTP handler error: ${JSON.stringify(response.val)}`, {
                status: 500,
            }));
        }
    }
    static _isUsed(param) {
        return param.#used;
    }
    static _create() {
        const param = new ResponseOutparam();
        const response = new Promise((resolve, reject) => {
            param.#resolve = resolve;
            param.#reject = reject;
        });
        return [param, response];
    }
}
const responseOutparamCreate = ResponseOutparam._create;
// @ts-expect-error - Deleting static method
delete ResponseOutparam._create;
const responseOutparamIsUsed = ResponseOutparam._isUsed;
// @ts-expect-error - Deleting static method
delete ResponseOutparam._isUsed;
class FutureTrailers {
    #requested = false;
    subscribe() {
        return pollableCreate();
    }
    get() {
        if (this.#requested) {
            return { tag: "err", val: undefined };
        }
        this.#requested = true;
        return {
            tag: "ok",
            val: {
                tag: "ok",
                val: fieldsLock(fieldsFromEntriesChecked([])),
            },
        };
    }
    static _create() {
        return new FutureTrailers();
    }
}
const futureTrailersCreate = FutureTrailers._create;
// @ts-expect-error - Deleting static method
delete FutureTrailers._create;
function mapFetchError(err) {
    if (err.name === "AbortError") {
        return { tag: "connection-timeout" };
    }
    return { tag: "internal-error", val: err.message };
}
class FutureIncomingResponse {
    #result = undefined;
    #promise = null;
    #controller = null;
    #settled = false;
    subscribe() {
        return pollableCreate(this.#promise);
    }
    get() {
        if (this.#result === undefined) {
            return undefined;
        }
        const result = this.#result;
        this.#result = { tag: "err" };
        // The returned response now owns the body. Dropping this consumed future
        // must not abort a Fetch body that the guest is still streaming.
        if (result.tag === "ok" && result.val.tag === "ok") {
            this.#controller = null;
        }
        return result;
    }
    [symbolDispose]() {
        // Only abort if the request never settled. If fetch already
        // resolved (even with an ok response whose body is still being
        // streamed elsewhere), aborting here kills the underlying
        // connection and body stream out from under whoever is still
        // reading it, surfacing as a bogus "BodyStreamBuffer was aborted"
        // error on a request that actually succeeded.
        if (!this.#settled) {
            this.#controller?.abort();
        }
        this.#controller = null;
        this.#promise = null;
    }
    static _create(url, method, headers, bodyData, timeoutMs) {
        const future = new FutureIncomingResponse();
        const controller = new AbortController();
        future.#controller = controller;
        let timer;
        if (timeoutMs < Infinity) {
            timer = setTimeout(() => controller.abort(), timeoutMs);
        }
        future.#promise = Promise.resolve(bodyData)
            .then((bodyData) => {
            const init = {
                method,
                headers,
                signal: controller.signal,
            };
            if (bodyData && method !== "GET" && method !== "HEAD") {
                init.body = bodyData;
                if (bodyData instanceof ReadableStream) {
                    init.duplex = "half";
                }
            }
            return globalThis.fetch(url, init);
        })
            .then((response) => {
            if (timer) {
                clearTimeout(timer);
            }
            future.#settled = true;
            future.#result = {
                tag: "ok",
                val: {
                    tag: "ok",
                    val: incomingResponseCreate(response),
                },
            };
        }, (err) => {
            if (timer) {
                clearTimeout(timer);
            }
            future.#settled = true;
            future.#result = {
                tag: "ok",
                val: {
                    tag: "err",
                    val: mapFetchError(err),
                },
            };
        });
        return future;
    }
}
const futureIncomingResponseCreate = FutureIncomingResponse._create;
// @ts-expect-error - Deleting static method
delete FutureIncomingResponse._create;
function schemeString(scheme) {
    if (!scheme) {
        return "https:";
    }
    switch (scheme.tag) {
        case "HTTP":
            return "http:";
        case "HTTPS":
            return "https:";
        case "other":
            return scheme.val.toLowerCase() + ":";
    }
    return "https:";
}
function httpErrorCode(err) {
    if ("payload" in err) {
        return err.payload;
    }
    return {
        tag: "internal-error",
        val: "message" in err ? err.message : err.toDebugString(),
    };
}
let requestStreamingEnabled = false;
/** Enable or disable Fetch `ReadableStream` request bodies. Disabled by default. */
export function _setRequestStreaming(enabled) {
    if (typeof enabled !== "boolean") {
        throw new TypeError("request streaming setting must be a boolean");
    }
    requestStreamingEnabled = enabled;
}
export const outgoingHandler = {
    handle(request, options) {
        return outgoingRequestHandle(request, options, {
            streamingRequestBodies: requestStreamingEnabled,
        });
    },
};
export const incomingHandler = {
    handle() {
        throw "not-supported";
    },
};
/** Create a `wasi:http/incoming-handler` namespace backed by a Web Request handler. */
export function createIncomingHandler(handler) {
    return {
        async handle(request, responseOut) {
            try {
                const response = await handler(incomingRequestToRequest(request));
                if (!(response instanceof Response)) {
                    throw new TypeError("incoming HTTP handler must return a Response");
                }
                ResponseOutparam.set(responseOut, {
                    tag: "ok",
                    val: await responseToOutgoingResponse(response),
                });
            }
            catch (error) {
                ResponseOutparam.set(responseOut, {
                    tag: "err",
                    val: {
                        tag: "internal-error",
                        val: error instanceof Error ? error.message : String(error),
                    },
                });
            }
        },
    };
}
async function responseToOutgoingResponse(response) {
    const headers = [];
    response.headers.forEach((value, name) => headers.push([name, utf8Encoder.encode(value)]));
    const outgoing = new OutgoingResponse(fieldsFromEntriesChecked(headers));
    outgoing.setStatusCode(response.status);
    if (response.body) {
        const body = outgoing.body();
        const stream = body.write();
        const reader = response.body.getReader();
        for (let result = await reader.read(); !result.done; result = await reader.read()) {
            let offset = 0;
            while (offset < result.value.byteLength) {
                const permit = stream.checkWrite();
                if (permit === 0n) {
                    await stream.subscribe().block();
                    continue;
                }
                const length = Math.min(Number(permit), result.value.byteLength - offset);
                stream.write(result.value.subarray(offset, offset + length));
                offset += length;
            }
        }
        OutgoingBody.finish(body, undefined);
    }
    return outgoing;
}
/** Translate a browser Request through a WASI handler with a synchronously readable body. */
export async function handleIncomingRequest(request, handler) {
    const [responseOut, response] = responseOutparamCreate();
    const body = request.body
        ? new Uint8Array(await request.clone().arrayBuffer())
        : new Uint8Array();
    await handler(incomingRequestCreate(request, body), responseOut);
    if (!responseOutparamIsUsed(responseOut)) {
        throw new Error("WASI HTTP handler returned without setting its response outparam");
    }
    return response;
}
export const types = {
    Fields,
    FutureIncomingResponse,
    FutureTrailers,
    IncomingBody,
    IncomingRequest,
    IncomingResponse,
    OutgoingBody,
    OutgoingRequest,
    OutgoingResponse,
    ResponseOutparam,
    RequestOptions,
    httpErrorCode,
};
