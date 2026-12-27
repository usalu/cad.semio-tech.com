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

import { InMemoryFilesystemAdapter, UNWRAP_DESCRIPTOR, _onTouch } from "./in-memory-filesystem.js";
// OPFS has no native symlink concept. All symlinks under a root are recorded in a
// single hidden sidecar file at that root, keyed by their path relative to it, so
// they survive a flush + reload instead of only living for the lifetime of one
// capability.
const SYMLINKS_FILE = ".__wasi_symlinks__.json";
async function readSymlinksFile(handle) {
    try {
        const fileHandle = await handle.getFileHandle(SYMLINKS_FILE);
        const file = await fileHandle.getFile();
        return JSON.parse(await file.text());
    }
    catch {
        return {};
    }
}
async function writeSymlinksFile(handle, symlinks) {
    if (Object.keys(symlinks).length === 0) {
        try {
            await handle.removeEntry(SYMLINKS_FILE);
        }
        catch {
            // no sidecar to remove
        }
        return;
    }
    const fileHandle = await handle.getFileHandle(SYMLINKS_FILE, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(symlinks));
    await writable.close();
}
/** Collect every symlink under `dir` into a flat path -> target map, relative to `dir` itself. */
function collectSymlinks(dir, prefix, out) {
    for (const [name, entry] of Object.entries(dir)) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (entry.symlink !== undefined) {
            out[path] = entry.symlink;
        }
        else if (entry.dir) {
            collectSymlinks(entry.dir, path, out);
        }
    }
}
/** Place each recorded symlink back into the tree at its path, skipping any path whose parent is missing. */
function injectSymlinks(root, symlinks) {
    for (const [path, target] of Object.entries(symlinks)) {
        const parts = path.split("/").filter(Boolean);
        const name = parts.pop();
        if (!name) {
            continue;
        }
        let dir = root;
        for (const part of parts) {
            dir = dir[part]?.dir;
            if (!dir) {
                break;
            }
        }
        if (dir && !(name in dir)) {
            dir[name] = { symlink: target };
        }
    }
}
async function readEntries(handle) {
    const dir = {};
    for await (const [name, child] of handle.entries()) {
        if (name === SYMLINKS_FILE) {
            continue;
        }
        if (child.kind === "directory") {
            dir[name] = { dir: await readEntries(child) };
        }
        else {
            const file = await child.getFile();
            dir[name] = { source: new Uint8Array(await file.arrayBuffer()) };
        }
    }
    return dir;
}
async function writeEntries(handle, dir) {
    const seen = new Set(Object.keys(dir));
    seen.add(SYMLINKS_FILE);
    for await (const [name] of handle.entries()) {
        if (!seen.has(name)) {
            await handle.removeEntry(name, { recursive: true });
        }
    }
    for (const [name, entry] of Object.entries(dir)) {
        if (entry.symlink !== undefined) {
            // Recorded separately in the root's symlink sidecar file.
            continue;
        }
        if (entry.dir) {
            await writeEntries(await handle.getDirectoryHandle(name, { create: true }), entry.dir);
            continue;
        }
        const fileHandle = await handle.getFileHandle(name, { create: true });
        const writable = await fileHandle.createWritable();
        const source = entry.source ?? new Uint8Array();
        const bytes = typeof source === "string" ? new TextEncoder().encode(source) : source;
        await writable.write(bytes.slice());
        await writable.close();
    }
}
/** Load an OPFS directory into an in-memory tree, ready to hand to `OpfsFilesystemAdapter.getRoot`. */
export async function loadOpfsCapability(handle) {
    const dir = await readEntries(handle);
    injectSymlinks(dir, await readSymlinksFile(handle));
    return { handle, data: { dir } };
}
const LOCK_METHODS = new Set([
    "lockShared",
    "lockExclusive",
    "tryLockShared",
    "tryLockExclusive",
    "unlock",
]);
function lockModeOf(prop) {
    return prop.endsWith("Exclusive") ? "exclusive" : "shared";
}
/** Join an OPFS-relative path onto an existing one, for naming a cross-tab lock. */
function joinLockPath(base, segment) {
    let path = base;
    for (const part of segment.split("/")) {
        if (part === "" || part === ".") {
            continue;
        }
        if (part === "..") {
            path = path.slice(0, path.lastIndexOf("/"));
            continue;
        }
        path = path ? `${path}/${part}` : part;
    }
    return path;
}
/**
 * Wrap a descriptor so its advisory locking also makes a best-effort request against
 * `BrowserLockManager`, in addition to the default same-process reader/writer lock.
 * The Web Locks request is fire-and-forget - there's no way to block a synchronous
 * `lockExclusive()` on a cross-tab grant without JSPI, so this only coordinates
 * tabs that are already idle/cooperating.
 */
function withCrossTabLocking(descriptor, lockName, lockManager) {
    let release = null;
    function requestCrossTabLock(mode) {
        if (!lockManager) {
            return;
        }
        lockManager
            .request(lockName, { mode }, () => new Promise((resolve) => (release = resolve)))
            .catch(() => {
            // best-effort only; local same-process locking already enforced correctness
        });
    }
    function releaseCrossTabLock() {
        release?.();
        release = null;
    }
    return new Proxy(descriptor, {
        get(target, prop, receiver) {
            if (prop === UNWRAP_DESCRIPTOR) {
                return target;
            }
            const value = Reflect.get(target, prop, receiver);
            if (prop === "openAt") {
                return (...args) => {
                    const child = Reflect.apply(value, target, args);
                    return withCrossTabLocking(child, joinLockPath(lockName, args[1]), lockManager);
                };
            }
            if (typeof prop === "string" && LOCK_METHODS.has(prop) && typeof value === "function") {
                return (...args) => {
                    const result = Reflect.apply(value, target, args);
                    if (prop === "unlock") {
                        releaseCrossTabLock();
                    }
                    else if (prop.startsWith("tryLock")) {
                        if (result) {
                            requestCrossTabLock(lockModeOf(prop));
                        }
                    }
                    else {
                        requestCrossTabLock(lockModeOf(prop));
                    }
                    return result;
                };
            }
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
}
/**
 * Browser filesystem adapter backed by the Origin Private File System.
 *
 * Every guest-facing `Descriptor` operation - including advisory locking, which
 * comes for free as `InMemoryFilesystemAdapter`'s same-process reader/writer lock -
 * is delegated to `InMemoryFilesystemAdapter` and stays synchronous. Persistence to
 * OPFS happens automatically shortly after any mutation (debounced to a microtask,
 * so a burst of writes only triggers one round-trip); `flush()`/`dispose()` remain
 * available to force it explicitly, e.g. before navigating away.
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system
 */
export class OpfsFilesystemAdapter {
    #inMemory = new InMemoryFilesystemAdapter();
    #roots = [];
    #lockManager;
    #flushScheduled = false;
    #unsubscribeTouch;
    constructor(options = {}) {
        this.#lockManager = options.lockManager;
        this.#unsubscribeTouch = _onTouch(() => this.#scheduleFlush());
    }
    getRoot(capability) {
        this.#roots.push(capability);
        const descriptor = this.#inMemory.getRoot(capability.data);
        return this.#lockManager
            ? withCrossTabLocking(descriptor, capability.handle.name, this.#lockManager)
            : descriptor;
    }
    #scheduleFlush() {
        if (this.#flushScheduled) {
            return;
        }
        this.#flushScheduled = true;
        queueMicrotask(() => {
            this.#flushScheduled = false;
            void this.flush();
        });
    }
    /** Persist every loaded root's current in-memory state back to OPFS. */
    async flush() {
        await Promise.all(this.#roots.map(async (root) => {
            const dir = root.data.dir ?? {};
            await writeEntries(root.handle, dir);
            const symlinks = {};
            collectSymlinks(dir, "", symlinks);
            await writeSymlinksFile(root.handle, symlinks);
        }));
    }
    dispose() {
        this.#unsubscribeTouch();
        void this.flush();
    }
}
