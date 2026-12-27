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

/** @generated semio actor host shim — implements the pure AND host-async import interfaces
 * (component.wit ~:823 / ~:887). See plugin-web-materialize.ts's hostShimSource doc for the design
 * this file is generated from. */

const guestFaultError = function guestFaultError(bytes) {
  let fault;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || typeof value.code !== "string" || typeof value.message !== "string")
      throw Error("not a fault");
    fault = value;
  } catch {
    fault = { origin: "plugin", code: "plugin.guest-panic", message: "the guest reported an unreadable fault", params: { export: "none" }, retryable: !1 };
  }
  const params = fault.params ?? {}, where = params.file ? ` at ${params.file}:${params.line ?? "?"}:${params.column ?? "?"}` : "", during = `${params.export ?? "none"}${params.event ? ` handling ${params.event}` : ""}`, trap = fault.code === "plugin.guest-panic" ? { cause: new WebAssembly.RuntimeError(fault.message) } : void 0;
  return Object.assign(Error(`${fault.code}: ${fault.message} (${during}${where})`, trap), { fault });
};

export function createActorHost(actorId, activationGeneration) {
  let originalClock;
  function __bindOriginalClock(clock) { if (originalClock || typeof clock !== "function") throw new Error("original-turn.clock-binding-refused"); originalClock = clock; }
  function operationClockUs() { if (!originalClock) throw new Error("original-turn.clock-unbound"); return originalClock(); }
  operationClockUs[Symbol.for("cabiLower")] = ({ memory }) => {
    let view;
    return (binding, returnPointer) => {
      const value = operationClockUs(BigInt.asUintN(64, binding));
      const buffer = memory.buffer;
      if (view?.buffer !== buffer) view = new DataView(buffer);
      const at = returnPointer >>> 0;
      view.setUint8(at, value == null ? 0 : 1);
      if (value != null) view.setBigUint64(Math.ceil((at + 8) / 8) * 8, value, true);
    };
  };
  function actorExecutionClockUs() { return undefined; }
  let originalTurn;
  let originalProducer;
  function __checkoutOriginal(turn) { if (originalTurn || !turn || typeof turn.deadlineUs !== "bigint") throw new Error("original-turn.checkout-refused"); originalTurn = turn; }
  function __returnOriginal(turn) { if (originalTurn !== turn) throw new Error("original-turn.foreign-return"); originalTurn = undefined; const raw = originalProducer; originalProducer = undefined; return raw; }
  function originalCheck() { if (!originalTurn) return 6; if (originalTurn.cancelled) return 1; if (operationClockUs() >= originalTurn.deadlineUs) return 3; return 0; }
  function originalQueryActor(_index) { return -1; }
  function postApplyEdgeContext(_index) { return -1; }
  function operationBegin() { const refused = originalCheck(); if (refused) throw refused; return BigInt(originalTurn.input.grant.maximumCapacityBytes); }
  function operationProgress(completed, total, owned) { const refused = originalCheck(); if (refused) return refused; return owned > BigInt(originalTurn.input.grant.maximumCapacityBytes) ? 2 : 0; }
  function operationAllocation(bytes, owned, next, maximum) { const refused = originalCheck(); if (refused) return refused; const capacity = BigInt(originalTurn.input.grant.maximumCapacityBytes); if (maximum !== capacity) return 4; return owned > capacity || next > capacity - owned ? 2 : 0; }
  function operationReserveReturn(kind, count) { const refused = originalCheck(); if (refused) return refused; return count > BigInt(kind === "bytes" || kind === "string-bytes" ? originalTurn.input.grant.maximumCapacityBytes : originalTurn.input.grant.maximumItems) ? 2 : 0; }
  function operationFinish(owned) { const refused = originalCheck(); if (refused) return refused; return owned > BigInt(originalTurn.input.grant.maximumCapacityBytes) ? 2 : 0; }
  let actorFault;
  function log(level, message) {
    if (level === "error") { if (message.startsWith("original-turn.semantic ")) actorFault = message.slice(23); console.error(`[actor] ${message}`); }
    else console.log(`[actor] ${message}`);
  }
  function __takeActorFault() { const fault = actorFault; actorFault = undefined; return fault; }
  let guestFault;
  function reportFault(bytes) { const error = guestFaultError(bytes); guestFault = error; throw error; }
  function __guestFault() { return guestFault; }

  function nowMs() {
    return BigInt(Date.now());
  }

  function traceSpan(name) {
    if (typeof performance !== "undefined" && typeof performance.mark === "function") performance.mark(name);
  }

  const boundActorId = typeof actorId === "string" && actorId.length > 0 ? actorId : null;
  const boundActivationGeneration = typeof activationGeneration === "bigint" && activationGeneration > 0n ? activationGeneration : null;
  let effectSeq = 0;
  const pendingEffects = new Map();

  function assertHostActivation() {
    if (!boundActorId || boundActivationGeneration === null || boundActivationGeneration > 0xffffffffffffffffn) throw new Error("actor-activation.host-unbound");
  }

  function __resolveEffect(requestId, value) {
    const entry = pendingEffects.get(requestId);
    if (!entry) return;
    pendingEffects.delete(requestId);
    entry.resolve(value);
  }

  function __rejectEffect(requestId, message) {
    const entry = pendingEffects.get(requestId);
    if (!entry) return;
    pendingEffects.delete(requestId);
    entry.reject(new Error(message));
  }

  async function* streamToByteGenerator(body) {
    if (body == null) return;
    if (typeof body[Symbol.asyncIterator] === "function") {
      for await (const chunk of body) {
        if (chunk instanceof Uint8Array) { for (const byte of chunk) yield byte; } else yield chunk;
      }
      return;
    }
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (value instanceof Uint8Array) { for (const byte of value) yield byte; } else yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }

  function effectRequest(effect, params) {
    assertHostActivation();
    const requestId = `${boundActorId}:${boundActivationGeneration}:${effect}:${++effectSeq}`;
    return new Promise((resolve, reject) => {
      pendingEffects.set(requestId, { resolve, reject });
      self.postMessage({
        kind: "frame",
        actorId: boundActorId,
        activationGeneration: boundActivationGeneration,
        frame: {
          kind: "Envelope",
          envelope: {
            to: "kernel",
            from: { kind: "actor", id: boundActorId },
            lane: "Background",
            seq: effectSeq,
            deadlineMs: null,
            coalesce: null,
            cancelOf: null,
            payload: { kind: "effect-request", payload: { effect, requestId, params } },
          },
        },
      });
    });
  }

  function postFireAndForget(kind, payload) {
    assertHostActivation();
    self.postMessage({
      kind: "frame",
      actorId: boundActorId,
      activationGeneration: boundActivationGeneration,
      frame: {
        kind: "Envelope",
        envelope: { to: "kernel", from: { kind: "actor", id: boundActorId }, lane: "Background", seq: ++effectSeq, deadlineMs: null, coalesce: null, cancelOf: null, payload: { kind, payload } },
      },
    });
  }

  const call = (effect) => (params) => effectRequest(effect, params);
  const storageRead = call("storage-read");
  const storageWrite = call("storage-write");
  const storageDelete = call("storage-delete");
  const blobLoad = call("blob-load");
  const blobWrite = call("blob-write");
  const blobRead = (hash) => effectRequest("blob-read", { hash }).then(streamToByteGenerator);
  const httpFetch = (params) => effectRequest("http-fetch", params).then((response) => ({ ...response, body: streamToByteGenerator(response.body) }));
  const artifactRead = call("artifact-read");
  const documentWrite = call("artifact-write");
  const linkResolve = (link) => effectRequest("link-resolve", { link });
  const registryQuery = call("registry-query");
  const ioCompose = call("io-compose");
  const ioRun = call("io-run");
  const cacheDerive = call("cache-derive");
  const cacheRead = call("cache-read");
  const invokeExtension = call("invoke-extension");
  const openWindow = call("open-window");
  const openDialog = call("open-dialog");
  const dispatchAction = call("dispatch-action");
  const spawnPluginInstance = call("spawn-plugin-instance");
  const requestFileOpen = call("request-file-open");
  const requestMediaFrames = call("request-media-frames");
  const requestCapability = call("request-capability");
  const spawnJob = (job, kind, input, placement) => effectRequest("spawn-job", { job, kind, input, placement });

  function emit(value) {
    postFireAndForget("effect-emit", value);
  }

  function emitPatch(patch) {
    postFireAndForget("ui-patch-emit", patch);
  }
  return Object.freeze({ __bindOriginalClock, operationClockUs, actorExecutionClockUs, __checkoutOriginal, __returnOriginal, originalQueryActor, postApplyEdgeContext, operationBegin, operationProgress, operationAllocation, operationReserveReturn, operationFinish, log, __takeActorFault, reportFault, __guestFault, nowMs, traceSpan, __resolveEffect, __rejectEffect, storageRead, storageWrite, storageDelete, blobLoad, blobWrite, blobRead, httpFetch, artifactRead, documentWrite, linkResolve, registryQuery, ioCompose, ioRun, cacheDerive, cacheRead, invokeExtension, openWindow, openDialog, dispatchAction, spawnPluginInstance, requestFileOpen, requestMediaFrames, requestCapability, spawnJob, emit, emitPatch });
}
