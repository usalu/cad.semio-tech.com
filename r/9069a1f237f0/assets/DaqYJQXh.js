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

const $defs$2={PluginModuleStoreRecordV1:{required:["schema","generationId","entry","installedAtMs"],properties:{schema:{const:"semio.os.plugin-module-store-record/v1"},installedAtMs:{maximum:9007199254740991}}}};var document={$defs:$defs$2,"x-semio-constants":{name:"semio-plugin-module-store-v1",storeRoot:"/_semio/plugin-module-store/v1",serveRoute:"/_semio/plugin-modules",lockPrefix:"semio.plugin-module:",storeLock:"semio.plugin-module-store",programSeparator:"@"}};const PLUGIN_MODULE_STORE_V1=Object.freeze({...document["x-semio-constants"]}),$defs$1={DeploymentCatalogV1:{properties:{modules:{items:{properties:{pluginId:{type:"string",pattern:"^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\\s\\S])",maxLength:128}}}}}},DeploymentModuleRoutesV1:{properties:{plugin:{const:"/r/9069a1f237f0/🔌️plugin-modules"},extension:{const:"/🧩️extension-modules"}}},PluginModuleIdentityV1:{maxLength:256},PluginModuleDigestV1:{pattern:"^[0-9a-f]{64}$"},TrustedPluginModulePathV1:{maxLength:1024,pattern:"^(?:(?!\\.{1,2}/)[^/\\\\\\u0000-\\u001f\\u007f?#%]+/){0,15}(?!\\.{1,2}$)[^/\\\\\\u0000-\\u001f\\u007f?#%]+$"},TrustedPluginModuleFileV1:{required:["path","byteLength","sha256","blake3"],properties:{byteLength:{maximum:67108864}}},TrustedPluginModuleBundleV1:{required:["schema","pluginId","packageId","version","sourceComponentSha256","sourceDescriptorByteSha256","moduleDirectory","entry","files"],properties:{schema:{const:"semio.os.plugin-module/v1"},moduleDirectory:{maxLength:128,pattern:"^(?!\\.{1,2}$)[^/\\\\\\u0000-\\u001f\\u007f?#%]+$"},files:{minItems:4,maxItems:256}}},TrustedPluginModuleIndexEntryV1:{required:["pluginId","packageId","version","componentSha256","descriptorByteSha256","receiptSha256","dependencies","dialectArtifactKinds","extendsPluginId","bundleSha256","bundleByteLength","entry"],properties:{dependencies:{maxItems:256},dialectArtifactKinds:{maxItems:1024},bundleByteLength:{maximum:65536}}},TrustedPluginModuleIndexV1:{required:["schema","generationId","modules"],properties:{schema:{const:"semio.os.plugin-module-index/v1"},modules:{maxItems:4096}}}};var schemaModule={$defs:$defs$1};const definitions={DirectTileTemplateV1:{maxLength:4096,pattern:"^https://(?=[^\\s]*\\{z\\})(?=[^\\s]*\\{x\\})(?=[^\\s]*\\{y\\})[^\\s]+$"},TileProxyTransportLimitsV1:{default:{tileBytes:2097152,templateBytes:262144,requestMs:3e4,templateTtlMs:6048e5,zoomCeiling:30,missTtlMs:6e4,errorTtlMs:5e3,negativeEntries:4096,retryAfterMs:3e5,upstreamConcurrency:6,upstreamQueue:1024}}};var schema$3={definitions};const TILE_PROXY_TRANSPORT_LIMITS_V1=Object.freeze({...schema$3.definitions.TileProxyTransportLimitsV1.default}),directTileTemplate=new RegExp(schema$3.definitions.DirectTileTemplateV1.pattern,"u");function isDirectTileTemplateV1(e){return typeof e=="string"&&e.length<=schema$3.definitions.DirectTileTemplateV1.maxLength&&directTileTemplate.test(e)}function readPublishedPageOrigins(){let e;try{e=void 0}catch{return{}}if(!e)return{};const t=JSON.parse(e);if(!t||typeof t!="object"||Array.isArray(t))throw new Error("SEMIO_PLAY_PAGE_ORIGINS must be a route map");return Object.freeze(t)}function readDirectRoutes(){let e;try{e=void 0}catch{return{}}if(!e)return{};const t=JSON.parse(e);if(!t||typeof t!="object"||Array.isArray(t))throw new Error("SEMIO_DIRECT_ROUTES must be a route map");return Object.freeze(t)}function directRouteTile(e,t=readDirectRoutes(),n=readRuntimeBasePath()){const r=n!=="/"&&e.startsWith(n)?e.slice(n.length-1):e;for(const[s,c]of Object.entries(t)){if(!r.startsWith(`${s}/`))continue;const i=/^\/(\{z\}|\d+)\/(\{x\}|\d+)\/(\{y\}|\d+)\.\w+(?:[?#].*)?$/u.exec(r.slice(s.length));if(i)return{...c,z:i[1],x:i[2],y:i[3]}}}const tileUrl=(e,{z:t,x:n,y:r})=>e.replace("{z}",t).replace("{x}",n).replace("{y}",r);function directRouteUrl(e,t=readDirectRoutes(),n=readRuntimeBasePath()){const r=directRouteTile(e,t,n);return r&&isDirectTileTemplateV1(r.upstream)&&!(Number(r.z)>r.maxZoom)?tileUrl(r.upstream,r):void 0}async function readTileTemplate(e,t,n){const r=await e(t,{cache:n,credentials:"omit",signal:AbortSignal.timeout(TILE_PROXY_TRANSPORT_LIMITS_V1.requestMs)});if(!r.ok||!r.body)throw await r.body?.cancel(),new Error(`TileJSON failed: ${r.status}`);const s=r.body.getReader(),c=new TextDecoder;let i="",o=0;for(let l=await s.read();!l.done;l=await s.read()){if(o+=l.value.byteLength,o>TILE_PROXY_TRANSPORT_LIMITS_V1.templateBytes)throw await s.cancel(),new Error("TileJSON exceeds its byte budget");i+=c.decode(l.value,{stream:!0})}const a=JSON.parse(i+c.decode()).tiles?.[0];if(!isDirectTileTemplateV1(a))throw new Error("TileJSON names no https {z}/{x}/{y} template");return a}function untilAborted(e,t){return t?new Promise((n,r)=>{if(t.aborted)return r(t.reason);const s=()=>r(t.reason);t.addEventListener("abort",s,{once:!0}),e.then(n,r).finally(()=>t.removeEventListener("abort",s))}):e}function createDirectTileFetch(e,t=Date.now){const n=new Map,r=(s,c)=>{let i=n.get(s);i||n.set(s,i={askedAt:0,heldUntil:0});const o=i;return o.template!==c&&o.template!==void 0?Promise.resolve(o.template):o.pending?o.pending:t()<o.heldUntil||c!==void 0&&t()-o.askedAt<TILE_PROXY_TRANSPORT_LIMITS_V1.missTtlMs?Promise.resolve(o.template):(o.askedAt=t(),o.pending=readTileTemplate(e,s,c===void 0?"default":"no-cache").then(a=>o.template=a,()=>(o.heldUntil=t()+TILE_PROXY_TRANSPORT_LIMITS_V1.errorTtlMs,o.template)).finally(()=>o.pending=void 0),o.pending)};return async(s,{method:c,signal:i,cache:o})=>{if(Number(s.z)>s.maxZoom)return new Response(null,{status:404});const a={method:c,signal:i,cache:o,credentials:"omit"};if(isDirectTileTemplateV1(s.upstream))return e(tileUrl(s.upstream,s),a);const l=await untilAborted(r(s.upstream),i);if(l===void 0)return new Response(null,{status:503});const u=await e(tileUrl(l,s),a);if(u.status!==404&&u.status!==410)return u;const d=await untilAborted(r(s.upstream,l),i);return d===void 0||d===l?u:(await u.body?.cancel(),e(tileUrl(d,s),a))}}function runtimeBasePath(e,t,n=!1){let r;try{r=e!==void 0?new URL(".",e):n&&t!==void 0?new URL("../",t):void 0}catch{return"/"}if(r===void 0||r.protocol!=="http:"&&r.protocol!=="https:")return"/";try{return decodeURI(r.pathname)}catch{return r.pathname}}let lastBaseUri,lastBasePath="/";const RUNTIME_BASE_META="semio-runtime-base",RUNTIME_ASSET_ROUTES_META="semio-runtime-assets";function readRuntimeBasePath(){const e=globalThis.document,t=e?.querySelector?.(`meta[name="${RUNTIME_BASE_META}"]`)?.getAttribute("content");if(t)return runtimeBasePath(new URL(t,e.baseURI).href);const n=e?.baseURI;if(n!==void 0)return n!==lastBaseUri&&(lastBasePath=runtimeBasePath(n),lastBaseUri=n),lastBasePath;let r=!1;try{r=!0}catch{r=!1}return runtimeBasePath(void 0,import.meta.url,r)}function belowRuntimeBase(e,t,n){const r=n.slice(0,-1);return n==="/"||t===r||t.startsWith(n)?e:`${r}${e}`}function publishedPageUrl(e,t=readPublishedPageOrigins(),n=readRuntimeBasePath(),r=readDirectRoutes()){if(!e.startsWith("/")||e.startsWith("//"))return e;if(directRouteTile(e,r,n))return directRouteUrl(e,r,n)??e;const s=e.split(/[?#]/,1)[0];if(/%(?:2f|5c)/iu.test(s))return e;let c;try{c=decodeURIComponent(s)}catch{return e}const i=Object.keys(t).sort((a,l)=>l.length-a.length).find(a=>c===a||c.startsWith(`${a}/`)),o=i===void 0?void 0:t[i];return o===void 0?belowRuntimeBase(e,c,n):`${o.replace(/\/$/,"")}${e}`}function samePagePath(e,t){if(!/^[a-z][a-z0-9+.-]*:/i.test(e))return e;let n;try{n=new URL(e)}catch{return}return n.origin===t?`${n.pathname}${n.search}${n.hash}`:void 0}function relocatePublishedRequestUrl(e,t,n=readPublishedPageOrigins(),r=readRuntimeBasePath(),s=readDirectRoutes()){const c=samePagePath(e,t);if(c===void 0)return e;const i=publishedPageUrl(c,n,r,s);return i===c?e:i}const publishedFetchInstalled=Symbol.for("semio.publishedPageFetch");function installPublishedPageFetch(){const e=readPublishedPageOrigins(),t=globalThis,n=readDirectRoutes();if(Object.keys(e).length===0&&Object.keys(n).length===0&&readRuntimeBasePath()==="/"||typeof t.fetch!="function"||typeof t.location?.origin!="string")return;const r=t;if(r[publishedFetchInstalled])return;r[publishedFetchInstalled]=!0;const s=t.fetch.bind(t),c=t.location.origin,i=createDirectTileFetch(s),o=t.document?.querySelector?.(`meta[name="${RUNTIME_ASSET_ROUTES_META}"]`)?.getAttribute("content");let a;if(o!=null)try{const l=JSON.parse(o);a=Array.isArray(l)?l.filter(u=>typeof u=="string"&&u.startsWith("/")&&!u.startsWith("//")):[]}catch{a=[]}t.fetch=((l,u)=>{const d=typeof Request<"u"&&l instanceof Request?l:void 0,w=(u?.method??d?.method??"GET").toUpperCase();if(w!=="GET"&&w!=="HEAD")return s(l,u);const A=samePagePath(d?.url??String(l),c),D=readRuntimeBasePath(),U=A===void 0?void 0:directRouteTile(A,n,D);if(U)return i(U,{method:w,signal:u?.signal??d?.signal,cache:u?.cache??d?.cache});let k=a&&A?A.split(/[?#]/u,1)[0]:"";if(k.includes("%"))try{k=decodeURI(k)}catch{}const v=a===void 0||a.some(I=>I.endsWith("/")?k.startsWith(I):k===I)?D:"/";if(d){const I=relocatePublishedRequestUrl(d.url,c,e,v,n);return I===d.url?s(d,u):s(new Request(new URL(I,d.url),d),u)}const T=typeof l=="string"?l:l instanceof URL?l.href:"",P=T?relocatePublishedRequestUrl(T,c,e,v,n):"";return s(P||l,u)})}installPublishedPageFetch();const plugin="/r/9069a1f237f0/🔌️plugin-modules",extension="/🧩️extension-modules";var routes={plugin,extension};const type="string",pattern="^(?![📁📂📄])(?:\\p{Extended_Pictographic}\\uFE0F(?:\\u200D\\p{Extended_Pictographic}\\uFE0F)*|[0-9#*]\\uFE0F\\u20E3)[a-z0-9]+(?:-[a-z0-9]+)*$",maxLength=192;var schema$2={type,pattern,maxLength};function installationDirectoryParserV1(e){if(!e||e.type!=="string"||!Number.isSafeInteger(e.maxLength)||e.maxLength<1)throw new Error("Invalid installation directory schema snapshot");const t=new RegExp(e.pattern,"u"),n=e.maxLength;return r=>{if(typeof r!="string"||r.length>n*2||[...r].length>n||r!==r.normalize("NFC")||!t.test(r))throw new Error("Installation directory requires one explicit non-generic emoji and a portable slug");return r}}installationDirectoryParserV1(schema$2);const schema$1=schemaModule.$defs.DeploymentCatalogV1,idSpec=schema$1.properties.modules.items.properties.pluginId;new RegExp(idSpec.pattern,"u");function parseModuleRoutes(e){if(!e||typeof e!="object"||Array.isArray(e))throw new Error("Invalid module routes");const t=e,n=schemaModule.$defs.DeploymentModuleRoutesV1.properties;if(Object.keys(t).sort().join(",")!=="extension,plugin"||t.plugin!==n.plugin.const||t.extension!==n.extension.const)throw new Error("Module routes must match their exact schema authority");return Object.freeze({plugin:t.plugin,extension:t.extension})}const MODULE_ROUTES=parseModuleRoutes(routes);MODULE_ROUTES.plugin,MODULE_ROUTES.extension;const MODULE_BRIDGE_FILE="🌉️bridge.js",MODULE_VENDOR_DIRECTORY="🪞️vendor",$defs={ComponentProfilePolicies:{const:{release:{directory:"dist/components/release",maximumBytes:1073741824,shipped:!0},prototype:{directory:"dist/components/prototype",maximumBytes:536870912,shipped:!1}}}};var schema={$defs};const COMPONENT_RECEIPT_FILE="🧾️receipt.json",COMPONENT_PROFILE_POLICIES=Object.freeze(Object.fromEntries(Object.entries(schema.$defs.ComponentProfilePolicies.const).map(([e,t])=>[e,Object.freeze({directory:t.directory,maximumBytes:t.maximumBytes,shipped:t.shipped})])));COMPONENT_PROFILE_POLICIES.release.maximumBytes,COMPONENT_PROFILE_POLICIES.prototype.maximumBytes;const IV0=1779033703,IV1=3144134277,IV2=1013904242,IV3=2773480762,BLAKE3_IV=new Uint32Array([IV0,IV1,IV2,IV3,1359893119,2600822924,528734635,1541459225]),BLAKE3_CHUNK_START=1,BLAKE3_CHUNK_END=2,BLAKE3_PARENT=4,BLAKE3_ROOT=8,BLAKE3_CHUNK_LEN=1024,BLAKE3_BLOCK_LEN=64,BLAKE3_OUT_LEN=32,BLAKE3_MAX_DEPTH=54,BLAKE3_SCHEDULE=(()=>{const e=[2,6,3,10,7,0,4,13,1,11,12,5,9,14,15,8],t=new Uint8Array(112);let n=Array.from({length:16},(r,s)=>s);for(let r=0;r<7;r++)t.set(n,r*16),n=e.map(s=>n[s]);return t})(),LITTLE_ENDIAN=new Uint8Array(new Uint32Array([1]).buffer)[0]===1;function blake3Compress(e,t,n,r,s,c,i,o,a,l){const u=e[t],d=e[t+1],w=e[t+2],A=e[t+3],D=e[t+4],U=e[t+5],k=e[t+6],v=e[t+7];let T=u,P=d,I=w,O=A,g=D,y=U,b=k,E=v,_=IV0,R=IV1,x=IV2,M=IV3,h=s|0,p=Math.floor(s/4294967296)|0,f=c,m=i;const L=BLAKE3_SCHEDULE;for(let S=0;S<112;S+=16)T=T+g+n[r+L[S]]|0,h^=T,h=h>>>16|h<<16,_=_+h|0,g^=_,g=g>>>12|g<<20,T=T+g+n[r+L[S+1]]|0,h^=T,h=h>>>8|h<<24,_=_+h|0,g^=_,g=g>>>7|g<<25,P=P+y+n[r+L[S+2]]|0,p^=P,p=p>>>16|p<<16,R=R+p|0,y^=R,y=y>>>12|y<<20,P=P+y+n[r+L[S+3]]|0,p^=P,p=p>>>8|p<<24,R=R+p|0,y^=R,y=y>>>7|y<<25,I=I+b+n[r+L[S+4]]|0,f^=I,f=f>>>16|f<<16,x=x+f|0,b^=x,b=b>>>12|b<<20,I=I+b+n[r+L[S+5]]|0,f^=I,f=f>>>8|f<<24,x=x+f|0,b^=x,b=b>>>7|b<<25,O=O+E+n[r+L[S+6]]|0,m^=O,m=m>>>16|m<<16,M=M+m|0,E^=M,E=E>>>12|E<<20,O=O+E+n[r+L[S+7]]|0,m^=O,m=m>>>8|m<<24,M=M+m|0,E^=M,E=E>>>7|E<<25,T=T+y+n[r+L[S+8]]|0,m^=T,m=m>>>16|m<<16,x=x+m|0,y^=x,y=y>>>12|y<<20,T=T+y+n[r+L[S+9]]|0,m^=T,m=m>>>8|m<<24,x=x+m|0,y^=x,y=y>>>7|y<<25,P=P+b+n[r+L[S+10]]|0,h^=P,h=h>>>16|h<<16,M=M+h|0,b^=M,b=b>>>12|b<<20,P=P+b+n[r+L[S+11]]|0,h^=P,h=h>>>8|h<<24,M=M+h|0,b^=M,b=b>>>7|b<<25,I=I+E+n[r+L[S+12]]|0,p^=I,p=p>>>16|p<<16,_=_+p|0,E^=_,E=E>>>12|E<<20,I=I+E+n[r+L[S+13]]|0,p^=I,p=p>>>8|p<<24,_=_+p|0,E^=_,E=E>>>7|E<<25,O=O+g+n[r+L[S+14]]|0,f^=O,f=f>>>16|f<<16,R=R+f|0,g^=R,g=g>>>12|g<<20,O=O+g+n[r+L[S+15]]|0,f^=O,f=f>>>8|f<<24,R=R+f|0,g^=R,g=g>>>7|g<<25;o[a]=T^_,o[a+1]=P^R,o[a+2]=I^x,o[a+3]=O^M,o[a+4]=g^h,o[a+5]=y^p,o[a+6]=b^f,o[a+7]=E^m,l&&(o[a+8]=_^u,o[a+9]=R^d,o[a+10]=x^w,o[a+11]=M^A,o[a+12]=h^D,o[a+13]=p^U,o[a+14]=f^k,o[a+15]=m^v)}class Blake3Hasher{cv=BLAKE3_IV.slice();chunkCounter=0;blocksCompressed=0;block=new Uint8Array(BLAKE3_BLOCK_LEN);blockWords=new Uint32Array(this.block.buffer);blockLen=0;stack=new Uint32Array(BLAKE3_MAX_DEPTH*8);stackLen=0;aligned=new Uint32Array(BLAKE3_CHUNK_LEN/4);parent=new Uint32Array(16);startFlag(){return this.blocksCompressed===0?BLAKE3_CHUNK_START:0}loadBlockWords(){if(!LITTLE_ENDIAN){const t=this.block;for(let n=0;n<16;n++)this.blockWords[n]=t[n*4]|t[n*4+1]<<8|t[n*4+2]<<16|t[n*4+3]<<24}return this.blockWords}pushChunk(){let t=this.chunkCounter+1;const n=this.stack,r=this.parent,s=this.cv;for(;(t&1)===0;)this.stackLen--,r.set(n.subarray(this.stackLen*8,this.stackLen*8+8),0),r.set(s,8),blake3Compress(BLAKE3_IV,0,r,0,0,BLAKE3_BLOCK_LEN,BLAKE3_PARENT,s,0,!1),t=Math.floor(t/2);n.set(s,this.stackLen*8),this.stackLen++,s.set(BLAKE3_IV),this.chunkCounter++,this.blocksCompressed=0}update(t){let n=0;const r=t.length,s=LITTLE_ENDIAN&&(t.byteOffset&3)===0?new Uint32Array(t.buffer,t.byteOffset,r>>>2):null;for(;n<r;){if(this.blockLen===BLAKE3_BLOCK_LEN){const i=this.startFlag()|(this.blocksCompressed===15?BLAKE3_CHUNK_END:0);blake3Compress(this.cv,0,this.loadBlockWords(),0,this.chunkCounter,BLAKE3_BLOCK_LEN,i,this.cv,0,!1),this.blockLen=0,++this.blocksCompressed===16&&this.pushChunk()}if(this.blockLen===0&&this.blocksCompressed<15){const i=Math.min(15-this.blocksCompressed,Math.floor((r-n-1)/BLAKE3_BLOCK_LEN));if(i>0){let o,a;if(s!==null&&(n&3)===0)o=s,a=n>>>2;else{const l=i*BLAKE3_BLOCK_LEN,u=new Uint8Array(this.aligned.buffer,0,l);if(u.set(t.subarray(n,n+l)),!LITTLE_ENDIAN)for(let d=0;d<l>>>2;d++)this.aligned[d]=u[d*4]|u[d*4+1]<<8|u[d*4+2]<<16|u[d*4+3]<<24;o=this.aligned,a=0}for(let l=0;l<i;l++)blake3Compress(this.cv,0,o,a+l*16,this.chunkCounter,BLAKE3_BLOCK_LEN,this.startFlag(),this.cv,0,!1),this.blocksCompressed++;n+=i*BLAKE3_BLOCK_LEN;continue}}const c=Math.min(BLAKE3_BLOCK_LEN-this.blockLen,r-n);this.block.set(t.subarray(n,n+c),this.blockLen),this.blockLen+=c,n+=c}}digest(t=BLAKE3_OUT_LEN){this.block.fill(0,this.blockLen);const n=new Uint32Array(this.loadBlockWords());let r=this.cv.slice(),s=this.chunkCounter,c=this.blockLen,i=this.startFlag()|BLAKE3_CHUNK_END;const o=new Uint32Array(8);for(let u=this.stackLen-1;u>=0;u--)blake3Compress(r,0,n,0,s,c,i,o,0,!1),n.set(this.stack.subarray(u*8,u*8+8),0),n.set(o,8),r=BLAKE3_IV.slice(),s=0,c=BLAKE3_BLOCK_LEN,i=BLAKE3_PARENT;const a=new Uint8Array(t),l=new Uint32Array(16);for(let u=0,d=0;d<t;u++){blake3Compress(r,0,n,0,u,c,i|BLAKE3_ROOT,l,0,!0);for(let w=0;w<16&&d<t;w++)for(let A=0;A<32&&d<t;A+=8)a[d++]=l[w]>>>A&255}return a}}function blake3Hex(e){const t=new Blake3Hasher;return t.update(e),Array.from(t.digest(),n=>n.toString(16).padStart(2,"0")).join("")}const utf8$1=new TextEncoder;class TrustedPluginModuleRefusalV1 extends Error{name="TrustedPluginModuleRefusalV1"}function utf8OrderV1(e,t){const n=utf8$1.encode(e),r=utf8$1.encode(t);for(let s=0;s<Math.min(n.length,r.length);s++)if(n[s]!==r[s])return n[s]-r[s];return n.length-r.length}function trustedPluginModuleSourceOfEntryV1(e){return{pluginId:e.pluginId,packageId:e.packageId,version:e.version,componentSha256:e.componentSha256,descriptorByteSha256:e.descriptorByteSha256,receiptSha256:e.receiptSha256}}async function sha256Hex(e){const t=new Uint8Array(await crypto.subtle.digest("SHA-256",e));return Array.from(t,n=>n.toString(16).padStart(2,"0")).join("")}async function verifyTrustedPluginModuleFileV1(e,t){return t.byteLength===e.byteLength&&await sha256Hex(t)===e.sha256&&blake3Hex(t)===e.blake3}function trustedPluginModuleBundleSha256V1(e){return sha256Hex(e)}const defs=schemaModule.$defs,bundleProperties=defs.TrustedPluginModuleBundleV1.properties,indexEntryProperties=defs.TrustedPluginModuleIndexEntryV1.properties,TRUSTED_PLUGIN_MODULE_SCHEMA=bundleProperties.schema.const,TRUSTED_PLUGIN_MODULE_INDEX_SCHEMA=defs.TrustedPluginModuleIndexV1.properties.schema.const,TRUSTED_PLUGIN_MODULE_BUNDLE_MAX_BYTES=defs.TrustedPluginModuleIndexEntryV1.properties.bundleByteLength.maximum,TRUSTED_PLUGIN_MODULE_FILE_MAX_BYTES=defs.TrustedPluginModuleFileV1.properties.byteLength.maximum,TRUSTED_PLUGIN_MODULE_INDEX_MAX_MODULES=defs.TrustedPluginModuleIndexV1.properties.modules.maxItems,TRUSTED_PLUGIN_MODULE_DESCRIPTOR_JSON_FILE="🔣️.json",TRUSTED_PLUGIN_MODULE_DESCRIPTOR_PACK_FILE="🛂️.descriptor.semio",TRUSTED_PLUGIN_MODULE_RECEIPT_FILE=COMPONENT_RECEIPT_FILE,IDENTITY_MAX_BYTES=defs.PluginModuleIdentityV1.maxLength,PATH_MAX_CHARS=defs.TrustedPluginModulePathV1.maxLength,PATH_PATTERN=new RegExp(defs.TrustedPluginModulePathV1.pattern,"u"),DIRECTORY_MAX_CHARS=bundleProperties.moduleDirectory.maxLength,DIRECTORY_PATTERN=new RegExp(bundleProperties.moduleDirectory.pattern,"u"),DIGEST_PATTERN=new RegExp(defs.PluginModuleDigestV1.pattern,"u"),FILES_MIN=bundleProperties.files.minItems,FILES_MAX=bundleProperties.files.maxItems,DEPENDENCIES_MAX=indexEntryProperties.dependencies.maxItems,DIALECT_KINDS_MAX=indexEntryProperties.dialectArtifactKinds.maxItems,BUNDLE_KEYS=defs.TrustedPluginModuleBundleV1.required,FILE_KEYS=defs.TrustedPluginModuleFileV1.required,INDEX_KEYS=defs.TrustedPluginModuleIndexV1.required,INDEX_ENTRY_KEYS=defs.TrustedPluginModuleIndexEntryV1.required,refuse$1=e=>{throw new TrustedPluginModuleRefusalV1(`trusted plugin module ${e}`)},utf8=new TextEncoder;function exactRecord$1(e,t){if(e===null||typeof e!="object"||Array.isArray(e))return refuse$1("record is not an object");const n=e;return Object.keys(n).sort().join("\0")!==[...t].sort().join("\0")?refuse$1("record fields differ from the schema"):n}function validIdentity(e){return typeof e=="string"&&e.length>0&&utf8.encode(e).length<=IDENTITY_MAX_BYTES&&e.trim()===e}function validPackageId(e){if(!validIdentity(e)||!e.startsWith("semio:"))return!1;const t=e.slice(6);return t.length>0&&!t.startsWith("-")&&!t.endsWith("-")&&!t.includes("--")&&/^[a-z0-9-]+$/u.test(t)}const validDigest$1=e=>typeof e=="string"&&DIGEST_PATTERN.test(e),validLength=(e,t)=>typeof e=="number"&&Number.isSafeInteger(e)&&e>=1&&e<=t;function validTrustedPluginModulePathV1(e){return typeof e=="string"&&[...e].length<=PATH_MAX_CHARS&&PATH_PATTERN.test(e)}function validFile(e){const t=exactRecord$1(e,FILE_KEYS);return!validTrustedPluginModulePathV1(t.path)||!validLength(t.byteLength,TRUSTED_PLUGIN_MODULE_FILE_MAX_BYTES)||!validDigest$1(t.sha256)||!validDigest$1(t.blake3)?refuse$1("file record is invalid"):Object.freeze({path:t.path,byteLength:t.byteLength,sha256:t.sha256,blake3:t.blake3})}function validateTrustedPluginModuleBundleV1(e,t){const n=exactRecord$1(e,BUNDLE_KEYS);if(n.schema!==TRUSTED_PLUGIN_MODULE_SCHEMA||!validIdentity(n.pluginId)||!validPackageId(n.packageId)||!validIdentity(n.version)||!validDigest$1(n.sourceComponentSha256)||!validDigest$1(n.sourceDescriptorByteSha256))return refuse$1("identity or schema is invalid");if(typeof n.moduleDirectory!="string"||[...n.moduleDirectory].length>DIRECTORY_MAX_CHARS||!DIRECTORY_PATTERN.test(n.moduleDirectory)||!validTrustedPluginModulePathV1(n.entry))return refuse$1("directory or entry is not a canonical path");if(!Array.isArray(n.files)||n.files.length<FILES_MIN||n.files.length>FILES_MAX)return refuse$1("file count is out of bounds");const r=n.files.map(validFile),s=`${n.moduleDirectory}/`,c=`${MODULE_VENDOR_DIRECTORY}/`;if(r.some(o=>!o.path.startsWith(s)&&!o.path.startsWith(c)))return refuse$1("file lies outside its module directory and the vendor root");if(r.some((o,a)=>a>0&&utf8OrderV1(r[a-1].path,o.path)>=0))return refuse$1("files are not in strictly ascending byte order");const i=o=>r.find(a=>a.path===`${s}${o}`);return n.entry!==`${s}${MODULE_BRIDGE_FILE}`||!i(MODULE_BRIDGE_FILE)||!i(TRUSTED_PLUGIN_MODULE_DESCRIPTOR_JSON_FILE)?refuse$1("entry or JSON descriptor is missing"):i(TRUSTED_PLUGIN_MODULE_DESCRIPTOR_PACK_FILE)?.sha256!==n.sourceDescriptorByteSha256?refuse$1("packed descriptor is not the package's own descriptor"):i(TRUSTED_PLUGIN_MODULE_RECEIPT_FILE)?.sha256!==t.receiptSha256?refuse$1("component receipt is not the package's own receipt"):n.pluginId!==t.pluginId||n.packageId!==t.packageId||n.version!==t.version||n.sourceComponentSha256!==t.componentSha256||n.sourceDescriptorByteSha256!==t.descriptorByteSha256?refuse$1("was not derived from its package"):Object.freeze({schema:n.schema,pluginId:n.pluginId,packageId:n.packageId,version:n.version,sourceComponentSha256:n.sourceComponentSha256,sourceDescriptorByteSha256:n.sourceDescriptorByteSha256,moduleDirectory:n.moduleDirectory,entry:n.entry,files:Object.freeze(r)})}function encodeTrustedPluginModuleBundleV1(e){const t={schema:e.schema,pluginId:e.pluginId,packageId:e.packageId,version:e.version,sourceComponentSha256:e.sourceComponentSha256,sourceDescriptorByteSha256:e.sourceDescriptorByteSha256,moduleDirectory:e.moduleDirectory,entry:e.entry,files:e.files.map(n=>({path:n.path,byteLength:n.byteLength,sha256:n.sha256,blake3:n.blake3}))};return utf8.encode(`${JSON.stringify(t)}
`)}function decodeTrustedPluginModuleBundleV1(e,t){if(e.byteLength===0||e.byteLength>TRUSTED_PLUGIN_MODULE_BUNDLE_MAX_BYTES)return refuse$1("manifest exceeds its bound");let n;try{n=JSON.parse(new TextDecoder("utf-8",{fatal:!0}).decode(e))}catch{return refuse$1("manifest is not UTF-8 JSON")}const r=validateTrustedPluginModuleBundleV1(n,t),s=encodeTrustedPluginModuleBundleV1(r);return s.byteLength!==e.byteLength||s.some((c,i)=>c!==e[i])?refuse$1("manifest is not canonical"):r}function validateTrustedPluginModuleIndexV1(e){const t=exactRecord$1(e,INDEX_KEYS);if(t.schema!==TRUSTED_PLUGIN_MODULE_INDEX_SCHEMA||!validDigest$1(t.generationId)||!Array.isArray(t.modules)||t.modules.length>TRUSTED_PLUGIN_MODULE_INDEX_MAX_MODULES)return refuse$1("index shape is invalid");const n=t.modules.map(r=>{const s=exactRecord$1(r,INDEX_ENTRY_KEYS),c=s.dependencies,i=s.dialectArtifactKinds;return!validIdentity(s.pluginId)||!validPackageId(s.packageId)||!validIdentity(s.version)||!validDigest$1(s.componentSha256)||!validDigest$1(s.descriptorByteSha256)||!validDigest$1(s.receiptSha256)||!validDigest$1(s.bundleSha256)||!validLength(s.bundleByteLength,TRUSTED_PLUGIN_MODULE_BUNDLE_MAX_BYTES)||!validTrustedPluginModulePathV1(s.entry)||!Array.isArray(c)||c.length>DEPENDENCIES_MAX||!c.every(validIdentity)||new Set(c).size!==c.length||!Array.isArray(i)||i.length>DIALECT_KINDS_MAX||!i.every(validIdentity)||i.some((o,a)=>a>0&&utf8OrderV1(i[a-1],o)>=0)||s.extendsPluginId!==null&&(!validIdentity(s.extendsPluginId)||!c.includes(s.extendsPluginId))?refuse$1("index entry is invalid"):Object.freeze({pluginId:s.pluginId,packageId:s.packageId,version:s.version,componentSha256:s.componentSha256,descriptorByteSha256:s.descriptorByteSha256,receiptSha256:s.receiptSha256,dependencies:Object.freeze([...c]),dialectArtifactKinds:Object.freeze([...i]),extendsPluginId:s.extendsPluginId,bundleSha256:s.bundleSha256,bundleByteLength:s.bundleByteLength,entry:s.entry})});return n.some((r,s)=>s>0&&utf8OrderV1(n[s-1].pluginId,r.pluginId)>=0)?refuse$1("index is not in strictly ascending plugin order"):Object.freeze({schema:t.schema,generationId:t.generationId,modules:Object.freeze(n)})}const refuse=e=>{throw new TrustedPluginModuleRefusalV1(`plugin store ${e}`)};function exactRecord(e,t){if(e===null||typeof e!="object"||Array.isArray(e))return refuse("record requires an object");const n=e;return Object.keys(n).length!==t.length||t.some(r=>!Object.hasOwn(n,r))?refuse("record fields differ from its schema"):n}const validDigest=e=>typeof e=="string"&&/^[0-9a-f]{64}$/u.test(e),STORE_RECORD_SCHEMA=document.$defs.PluginModuleStoreRecordV1.properties.schema.const,STORE_RECORD_KEYS=document.$defs.PluginModuleStoreRecordV1.required,STORE_RECORD_TIME_MAX=document.$defs.PluginModuleStoreRecordV1.properties.installedAtMs.maximum;function validatePluginModuleStoreRecordV1(e){const t=exactRecord(e,STORE_RECORD_KEYS);if(t.schema!==STORE_RECORD_SCHEMA||!validDigest(t.generationId)||typeof t.installedAtMs!="number"||!Number.isSafeInteger(t.installedAtMs)||t.installedAtMs<0||t.installedAtMs>STORE_RECORD_TIME_MAX)return refuse("store record is invalid");const n=validateTrustedPluginModuleIndexV1({schema:TRUSTED_PLUGIN_MODULE_INDEX_SCHEMA,generationId:t.generationId,modules:[t.entry]});return Object.freeze({schema:STORE_RECORD_SCHEMA,generationId:t.generationId,entry:n.modules[0],installedAtMs:t.installedAtMs})}const DIGEST=/^[0-9a-f]{64}$/u;function pluginModuleStoreKeysV1(e){const t=`${e}${PLUGIN_MODULE_STORE_V1.storeRoot}`;return Object.freeze({recordPrefix:`${t}/record/`,manifestPrefix:`${t}/manifest/`,blobPrefix:`${t}/blob/`,record:(n,r)=>`${t}/record/${n}/${r}`,manifest:n=>`${t}/manifest/${n}`,blob:n=>`${t}/blob/${n}`})}function parseStoredPluginModuleUrlV1(e){const t=`${PLUGIN_MODULE_STORE_V1.serveRoute}/`;if(!e.startsWith(t))return null;const n=e.slice(t.length).split("/");if(n.length<3)return null;const[r,s,...c]=n;let i;try{i=c.map(o=>decodeURIComponent(o)).join("/")}catch{return null}return!DIGEST.test(r)||!DIGEST.test(s)||c.some(o=>o.length===0)||!validTrustedPluginModulePathV1(i)?null:Object.freeze({generationId:r,bundleSha256:s,path:i})}function storedPluginModuleContentTypeV1(e){const t=e.slice(e.lastIndexOf(".")+1);return t==="js"||t==="mjs"?"text/javascript; charset=utf-8":t==="wasm"?"application/wasm":t==="json"?"application/json":"application/octet-stream"}async function bytesOf(e){return e===void 0?null:new Uint8Array(await e.arrayBuffer())}async function readStoredPluginModuleBundleV1(e,t,n){const r=pluginModuleStoreKeysV1(t),s=await bytesOf(await e.match(r.manifest(n.entry.bundleSha256)));if(s===null||await trustedPluginModuleBundleSha256V1(s)!==n.entry.bundleSha256)return null;let c;try{c=decodeTrustedPluginModuleBundleV1(s,trustedPluginModuleSourceOfEntryV1(n.entry))}catch{return null}const i=[];for(const o of c.files)await e.match(r.blob(o.sha256))===void 0&&i.push(o);return Object.freeze({bundle:c,missing:Object.freeze(i)})}async function serveStoredPluginModuleFileV1(e,t,n){const r=parseStoredPluginModuleUrlV1(n);if(r===null)return{status:404,problem:"plugin-module-store.not-a-module-path"};const s=pluginModuleStoreKeysV1(t),c=s.record(r.generationId,r.bundleSha256),i=await bytesOf(await e.match(c));if(i===null)return{status:404,problem:"plugin-module-store.missing"};const o=async(...w)=>{for(const A of[c,...w])await e.delete(A);return{status:404,problem:"plugin-module-store.corrupt"}};let a;try{a=validatePluginModuleStoreRecordV1(JSON.parse(new TextDecoder("utf-8",{fatal:!0}).decode(i)))}catch{return o()}if(a.generationId!==r.generationId||a.entry.bundleSha256!==r.bundleSha256)return o();const l=await readStoredPluginModuleBundleV1(e,t,a);if(l===null)return o(s.manifest(r.bundleSha256));const u=l.bundle.files.find(w=>w.path===r.path);if(u===void 0)return{status:404,problem:"plugin-module-store.missing"};const d=await bytesOf(await e.match(s.blob(u.sha256)));return d===null?o():await verifyTrustedPluginModuleFileV1(u,d)?{status:200,body:d,contentType:storedPluginModuleContentTypeV1(u.path)}:o(s.blob(u.sha256))}const scope=globalThis;scope.addEventListener("install",e=>{const t=e,n=t.addRoutes&&scope.URLPattern?t.addRoutes([{condition:{urlPattern:new scope.URLPattern({pathname:`${PLUGIN_MODULE_STORE_V1.serveRoute}/*`})},source:"fetch-event"},{condition:{urlPattern:new scope.URLPattern({pathname:"/*"})},source:"network"}]).catch(()=>{}):Promise.resolve();t.waitUntil(n.then(()=>scope.skipWaiting()))}),scope.addEventListener("activate",e=>{e.waitUntil(scope.clients.claim())}),scope.addEventListener("fetch",e=>{const t=e,n=new URL(t.request.url);n.origin!==scope.location.origin||!n.pathname.startsWith(`${PLUGIN_MODULE_STORE_V1.serveRoute}/`)||t.request.method!=="GET"||t.respondWith((async()=>{const r=await serveStoredPluginModuleFileV1(await scope.caches.open(PLUGIN_MODULE_STORE_V1.name),scope.location.origin,n.pathname);return r.status===200?new Response(r.body,{status:200,headers:{"content-type":r.contentType,"content-length":String(r.body.byteLength),"cache-control":"no-store"}}):new Response(JSON.stringify({error:r.problem}),{status:404,headers:{"content-type":"application/json","cache-control":"no-store"}})})())});
