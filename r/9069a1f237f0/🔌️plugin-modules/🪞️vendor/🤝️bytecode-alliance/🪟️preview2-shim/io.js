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

import { checkedU64AsNumber } from "./common.js";
let id = 0;
const symbolDispose = Symbol.dispose || Symbol.for("dispose");
const checkedLength = (len, name = "length") => checkedU64AsNumber(len, name);
function closed() {
    throw { tag: "closed" };
}
class IoError extends Error {
    toDebugString() {
        return this.message;
    }
}
export const ioErrorCreate = (message) => new IoError(message);
class InputStream {
    id;
    handler;
    #open = true;
    #children = new Set();
    static _create(handler) {
        const stream = new InputStream();
        if (!handler) {
            console.trace("no handler");
        }
        stream.id = ++id;
        stream.handler = handler;
        return stream;
    }
    read(len) {
        checkedLength(len);
        if (!this.#open) {
            closed();
        }
        if (this.handler.read) {
            return this.handler.read.call(this, len);
        }
        return this.handler.blockingRead.call(this, len);
    }
    blockingRead(len) {
        checkedLength(len);
        if (!this.#open) {
            closed();
        }
        return this.handler.blockingRead.call(this, len);
    }
    skip(len) {
        checkedLength(len);
        if (!this.#open) {
            closed();
        }
        if (this.handler.skip) {
            return this.handler.skip.call(this, len);
        }
        if (this.handler.read) {
            const bytes = this.handler.read.call(this, len);
            return BigInt(bytes.byteLength);
        }
        return this.blockingSkip.call(this, len);
    }
    blockingSkip(len) {
        checkedLength(len);
        if (!this.#open) {
            closed();
        }
        if (this.handler.blockingSkip) {
            return this.handler.blockingSkip.call(this, len);
        }
        const bytes = this.handler.blockingRead.call(this, len);
        return BigInt(bytes.byteLength);
    }
    subscribe() {
        if (!this.#open) {
            return pollableCreate();
        }
        const pollable = this.handler.subscribe
            ? this.handler.subscribe.call(this)
            : pollableCreate();
        if (pollable instanceof Pollable) {
            this.#children.add(pollable);
            pollable._onDispose(() => this.#children.delete(pollable));
        }
        return pollable;
    }
    [symbolDispose]() {
        if (!this.#open) {
            return;
        }
        this.#open = false;
        for (const child of this.#children) {
            child._invalidate();
        }
        this.#children.clear();
        if (this.handler.drop) {
            this.handler.drop.call(this);
        }
    }
}
export const inputStreamCreate = InputStream._create;
// @ts-expect-error - Deleting static method
delete InputStream._create;
class OutputStream {
    id;
    open;
    handler;
    #permit = 0n;
    #children = new Set();
    static _create(handler) {
        const stream = new OutputStream();
        if (!handler) {
            console.trace("no handler");
        }
        stream.id = ++id;
        stream.open = true;
        stream.handler = handler;
        return stream;
    }
    checkWrite() {
        if (!this.open) {
            closed();
        }
        if (this.handler.checkWrite) {
            const permit = this.handler.checkWrite.call(this);
            checkedLength(permit, "write permit");
            this.#permit = permit;
            return permit;
        }
        this.#permit = 1000000n;
        return this.#permit;
    }
    write(buf) {
        if (!this.open) {
            closed();
        }
        if (BigInt(buf.byteLength) > this.#permit) {
            throw new Error("write exceeds the permit returned by checkWrite");
        }
        this.#permit -= BigInt(buf.byteLength);
        this.handler.write.call(this, buf);
    }
    blockingWriteAndFlush(buf) {
        if (!this.open) {
            closed();
        }
        if (buf.byteLength > 4096) {
            throw new RangeError("blockingWriteAndFlush accepts at most 4096 bytes");
        }
        if (this.handler.blockingWriteAndFlush) {
            return this.handler.blockingWriteAndFlush.call(this, buf);
        }
        this.handler.write.call(this, buf);
        if (this.handler.blockingFlush) {
            this.handler.blockingFlush.call(this);
        }
        else {
            this.handler.flush?.call(this);
        }
    }
    flush() {
        if (!this.open) {
            closed();
        }
        this.#permit = 0n;
        if (this.handler.flush) {
            this.handler.flush.call(this);
        }
    }
    blockingFlush() {
        if (!this.open) {
            closed();
        }
        if (this.handler.blockingFlush) {
            this.handler.blockingFlush.call(this);
        }
        else {
            this.handler.flush?.call(this);
        }
    }
    writeZeroes(len) {
        const length = checkedLength(len);
        if (len > this.#permit) {
            throw new Error("write exceeds the permit returned by checkWrite");
        }
        this.write.call(this, new Uint8Array(length));
    }
    blockingWriteZeroesAndFlush(len) {
        const length = checkedLength(len);
        if (length > 4096) {
            throw new RangeError("blockingWriteZeroesAndFlush accepts at most 4096 bytes");
        }
        this.blockingWriteAndFlush.call(this, new Uint8Array(length));
    }
    splice(src, len) {
        const spliceLen = Math.min(checkedLength(len), Number(this.checkWrite.call(this)));
        const bytes = src.read(BigInt(spliceLen));
        this.write.call(this, bytes);
        return BigInt(bytes.byteLength);
    }
    blockingSplice(src, len) {
        const spliceLen = Math.min(checkedLength(len), Number(this.checkWrite.call(this)));
        const bytes = src.blockingRead(BigInt(spliceLen));
        this.write.call(this, bytes);
        return BigInt(bytes.byteLength);
    }
    subscribe() {
        if (!this.open) {
            return pollableCreate();
        }
        const pollable = this.handler.subscribe
            ? this.handler.subscribe.call(this)
            : pollableCreate();
        if (pollable instanceof Pollable) {
            this.#children.add(pollable);
            pollable._onDispose(() => this.#children.delete(pollable));
        }
        return pollable;
    }
    [symbolDispose]() {
        if (!this.open) {
            return;
        }
        this.open = false;
        this.#permit = 0n;
        for (const child of this.#children) {
            child._invalidate();
        }
        this.#children.clear();
        this.handler.drop?.call(this);
    }
}
export const outputStreamCreate = OutputStream._create;
// @ts-expect-error - Deleting static method
delete OutputStream._create;
export const error = {
    Error: IoError,
};
export const streams = { InputStream, OutputStream };
class Pollable {
    #source = { ready: () => true, wait: () => Promise.resolve() };
    #invalid = false;
    #disposed = false;
    #wait = null;
    #disposeCallbacks = [];
    #wakeUnusable;
    #unusable = new Promise((resolve) => (this.#wakeUnusable = resolve));
    static _create(source) {
        const pollable = new Pollable();
        if (source instanceof Promise) {
            let ready = false;
            const wait = source.then(() => {
                ready = true;
            }, () => {
                ready = true;
            });
            pollable.#source = { ready: () => ready, wait: () => wait };
        }
        else if (source) {
            pollable.#source = source;
        }
        return pollable;
    }
    ready() {
        this.#assertUsable();
        return this.#source.ready();
    }
    block() {
        this.#assertUsable();
        if (this.#source.ready()) {
            return Promise.resolve();
        }
        // Deduplicate simultaneous waiters, but discard a completed wait so a
        // level-triggered source can be polled again after its event is consumed.
        if (!this.#wait) {
            this.#wait = Promise.race([
                Promise.resolve(this.#source.wait()),
                this.#unusable.then(() => this.#assertUsable()),
            ]).finally(() => {
                this.#wait = null;
            });
        }
        return this.#wait;
    }
    _onDispose(callback) {
        if (this.#disposed) {
            callback();
        }
        else {
            this.#disposeCallbacks.push(callback);
        }
    }
    _invalidate() {
        if (this.#invalid || this.#disposed) {
            return;
        }
        this.#invalid = true;
        this.#wakeUnusable();
    }
    #assertUsable() {
        if (this.#disposed) {
            throw new Error("pollable has been disposed");
        }
        if (this.#invalid) {
            throw new Error("pollable's parent resource has been disposed");
        }
    }
    [symbolDispose]() {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#wakeUnusable();
        for (const callback of this.#disposeCallbacks.splice(0)) {
            callback();
        }
    }
}
export const pollableCreate = Pollable._create;
// @ts-expect-error - Deleting static method
delete Pollable._create;
function pollList(list) {
    if (list.length === 0) {
        throw new Error("poll list must not be empty");
    }
    if (list.length > 0xffffffff) {
        throw new Error("poll list length exceeds u32 index range");
    }
    const ready = [];
    for (let i = 0; i < list.length; i++) {
        if (list[i].ready()) {
            ready.push(i);
        }
    }
    if (ready.length > 0) {
        // Browser guests commonly use an immediately-ready timer alongside an
        // asynchronous Web API pollable. Yield a host task so Fetch, timers, and
        // other event sources can progress instead of starving in a sync loop.
        return new Promise((resolve) => setTimeout(() => {
            const result = [];
            for (let i = 0; i < list.length; i++) {
                if (list[i].ready()) {
                    result.push(i);
                }
            }
            resolve(new Uint32Array(result));
        }, 0));
    }
    // None ready synchronously. Wait for the first to resolve via Promise.race,
    // then sweep for any others that became ready concurrently.
    return Promise.race(list.map((pollable) => pollable.block())).then(() => {
        const result = [];
        for (let i = 0; i < list.length; i++) {
            if (list[i].ready()) {
                result.push(i);
            }
        }
        return new Uint32Array(result);
    });
}
function pollOne(poll) {
    return poll.block();
}
export const poll = {
    Pollable,
    pollList,
    pollOne,
    // @ts-expect-error Not matching signature from WIT
    poll: pollList,
};
