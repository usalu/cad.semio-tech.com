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
import { inputStreamCreate, outputStreamCreate, pollableCreate } from "./io.js";
const symbolDispose = Symbol.dispose || Symbol.for("dispose");
const unsupported = () => {
    throw "not-supported";
};
function addressKey(address) {
    return `${address.tag}:${address.val.address.join(".")}:${address.val.port}`;
}
function takeBytes(chunks, length) {
    const chunk = chunks.shift();
    if (!chunk) {
        throw { tag: "closed" };
    }
    const requested = checkedU64AsNumber(length, "length");
    if (chunk.byteLength <= requested) {
        return chunk;
    }
    chunks.unshift(chunk.subarray(requested));
    return chunk.subarray(0, requested);
}
/** The browser-side endpoint of an in-memory TCP connection. */
export class InMemoryTcpClient {
    #toServer = [];
    #fromServer = [];
    write(bytes) {
        this.#toServer.push(new Uint8Array(bytes));
    }
    read(length = 4096n) {
        return takeBytes(this.#fromServer, length);
    }
    _serverStreams() {
        return [
            inputStreamCreate({ blockingRead: (length) => takeBytes(this.#toServer, length) }),
            outputStreamCreate({
                write: (bytes) => this.#fromServer.push(new Uint8Array(bytes)),
            }),
        ];
    }
}
/** Deterministic, process-local TCP namespaces with a browser-side client API. */
export class InMemoryTcpSockets {
    #pending = new Map();
    tcp;
    tcpCreateSocket;
    constructor() {
        const pending = this.#pending;
        class TcpSocket {
            #family;
            #localAddress;
            #remoteAddress;
            #listening = false;
            constructor(family) {
                this.#family = family;
            }
            startBind(_network, localAddress) {
                this.#localAddress = localAddress;
            }
            finishBind() {
                if (!this.#localAddress) {
                    throw "not-in-progress";
                }
            }
            startConnect = unsupported;
            finishConnect = unsupported;
            startListen() {
                if (!this.#localAddress) {
                    throw "invalid-state";
                }
            }
            finishListen() {
                this.#listening = true;
            }
            accept() {
                if (!this.#listening || !this.#localAddress) {
                    throw "invalid-state";
                }
                const client = pending.get(addressKey(this.#localAddress))?.shift();
                if (!client) {
                    throw "would-block";
                }
                const connected = new TcpSocket(this.#family);
                connected.#localAddress = this.#localAddress;
                const [input, output] = client._serverStreams();
                return [connected, input, output];
            }
            localAddress() {
                if (!this.#localAddress) {
                    throw "invalid-state";
                }
                return this.#localAddress;
            }
            remoteAddress() {
                if (!this.#remoteAddress) {
                    throw "invalid-state";
                }
                return this.#remoteAddress;
            }
            isListening() {
                return this.#listening;
            }
            addressFamily() {
                return this.#family;
            }
            setListenBacklogSize = unsupported;
            keepAliveEnabled = unsupported;
            setKeepAliveEnabled = unsupported;
            keepAliveIdleTime = unsupported;
            setKeepAliveIdleTime = unsupported;
            keepAliveInterval = unsupported;
            setKeepAliveInterval = unsupported;
            keepAliveCount = unsupported;
            setKeepAliveCount = unsupported;
            hopLimit = unsupported;
            setHopLimit = unsupported;
            receiveBufferSize = unsupported;
            setReceiveBufferSize = unsupported;
            sendBufferSize = unsupported;
            setSendBufferSize = unsupported;
            subscribe() {
                return pollableCreate();
            }
            shutdown() { }
            [symbolDispose]() { }
        }
        this.tcp = { TcpSocket };
        this.tcpCreateSocket = {
            createTcpSocket: (family) => new TcpSocket(family),
        };
    }
    connect(serverAddress) {
        const client = new InMemoryTcpClient();
        const key = addressKey(serverAddress);
        const clients = this.#pending.get(key);
        if (clients) {
            clients.push(client);
        }
        else {
            this.#pending.set(key, [client]);
        }
        return client;
    }
}
/** The browser-side endpoint of an in-memory UDP socket. */
export class InMemoryUdpClient {
    #send;
    #received = [];
    constructor(send) {
        this.#send = send;
    }
    send(bytes, serverAddress) {
        this.#send(bytes, serverAddress);
    }
    read() {
        return takeBytes(this.#received, 65535n);
    }
    _receive(bytes) {
        this.#received.push(new Uint8Array(bytes));
    }
}
/** Deterministic, process-local UDP namespaces with a browser-side client API. */
export class InMemoryUdpSockets {
    #datagrams = new Map();
    #clients = new Map();
    udp;
    udpCreateSocket;
    constructor() {
        const datagrams = this.#datagrams;
        const clients = this.#clients;
        class IncomingDatagramStream {
            queue;
            constructor(queue) {
                this.queue = queue;
            }
            receive(maxResults) {
                return this.queue.splice(0, checkedU64AsNumber(maxResults, "max results"));
            }
            subscribe() {
                return pollableCreate();
            }
            [symbolDispose]() { }
        }
        class OutgoingDatagramStream {
            remoteAddress;
            #permit = 0;
            constructor(remoteAddress) {
                this.remoteAddress = remoteAddress;
            }
            checkSend() {
                this.#permit = 1_024;
                return 1024n;
            }
            send(outgoing) {
                if (outgoing.length > this.#permit) {
                    throw new TypeError("datagram count exceeds the permit returned by checkSend");
                }
                this.#permit -= outgoing.length;
                for (const datagram of outgoing) {
                    const destination = datagram.remoteAddress ?? this.remoteAddress;
                    if (!destination) {
                        throw "invalid-argument";
                    }
                    const client = clients.get(addressKey(destination));
                    if (!client) {
                        throw "remote-unreachable";
                    }
                    client._receive(datagram.data);
                }
                return BigInt(outgoing.length);
            }
            subscribe() {
                return pollableCreate();
            }
            [symbolDispose]() { }
        }
        class UdpSocket {
            #family;
            #localAddress;
            #remoteAddress;
            constructor(family) {
                this.#family = family;
            }
            startBind(_network, localAddress) {
                this.#localAddress = localAddress;
            }
            finishBind() {
                if (!this.#localAddress) {
                    throw "not-in-progress";
                }
            }
            stream(remoteAddress) {
                if (!this.#localAddress) {
                    throw "invalid-state";
                }
                this.#remoteAddress = remoteAddress;
                const key = addressKey(this.#localAddress);
                let queue = datagrams.get(key);
                if (!queue) {
                    queue = [];
                    datagrams.set(key, queue);
                }
                return [
                    new IncomingDatagramStream(queue),
                    new OutgoingDatagramStream(remoteAddress),
                ];
            }
            localAddress() {
                if (!this.#localAddress) {
                    throw "invalid-state";
                }
                return this.#localAddress;
            }
            remoteAddress() {
                return this.#remoteAddress;
            }
            addressFamily() {
                return this.#family;
            }
            unicastHopLimit = unsupported;
            setUnicastHopLimit = unsupported;
            receiveBufferSize = unsupported;
            setReceiveBufferSize = unsupported;
            sendBufferSize = unsupported;
            setSendBufferSize = unsupported;
            subscribe() {
                return pollableCreate();
            }
            [symbolDispose]() { }
        }
        this.udp = {
            IncomingDatagramStream,
            OutgoingDatagramStream,
            UdpSocket,
        };
        this.udpCreateSocket = {
            createUdpSocket: (family) => new UdpSocket(family),
        };
    }
    createClient(localAddress) {
        const client = new InMemoryUdpClient((bytes, serverAddress) => {
            const key = addressKey(serverAddress);
            const queue = this.#datagrams.get(key);
            const incoming = { data: new Uint8Array(bytes), remoteAddress: localAddress };
            if (queue) {
                queue.push(incoming);
            }
            else {
                this.#datagrams.set(key, [incoming]);
            }
        });
        this.#clients.set(addressKey(localAddress), client);
        return client;
    }
}
