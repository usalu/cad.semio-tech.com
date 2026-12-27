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

import{ak as D,am as B,q as C}from"./j0oNkQ_j.js";class I extends Error{name="PluginModuleUnavailableError";sourceId;pluginId;constructor(t,n,r){super(`plugin module ${n} is unavailable from source ${t}: ${r}`),this.sourceId=t,this.pluginId=n}}async function W(e,t,n,r){const s=await fetch(B(n),{method:"HEAD",signal:r,cache:"no-store"});if(await s.arrayBuffer(),!s.ok)throw new I(e,t,`descriptor answered HTTP ${s.status}`)}function N(e,t=e){const n=new Map(e.map(a=>[a.pluginId,a])),r=Date.now(),s={kind:"snapshot",plugins:t.map(a=>({pluginId:a.pluginId,rebuiltAt:void 0,moduleUrl:a.moduleUrl}))};return{id:"bundled",async list(){return e},async acquireModule(a,i,o){const u=n.get(a);if(!u)throw new I("bundled",a,"no registry entry");await W("bundled",a,u.moduleUrl,o.signal);const f=u.moduleUrl.includes("?")?"&":"?",g=i??r;return{moduleUrl:`${u.moduleUrl}${f}v=${g}`,rebuiltAt:g}},subscribe(a){return queueMicrotask(()=>a(s)),()=>{}}}}function F(e){return e.extensions.map(t=>({pluginId:t.pluginId,moduleUrl:e.extensionModuleUrl(t.pluginId),contributes:t.contributes,consumes:t.consumes,activationEvents:t.activationEvents,...t.tags===void 0?{}:{tags:t.tags},dependencies:D(t.dependsOn)}))}function G(...e){if(e.length===0)throw new Error("multiplexPluginSources requires at least one source");if(e.length===1){const t=e[0];if(!t)throw new Error("multiplexPluginSources requires an occupied source");return t}return{id:e.map(t=>t.id).join("+"),async list(){const t=new Map;for(const n of await Promise.all(e.map(r=>r.list())))for(const r of n)t.set(r.pluginId,r);return[...t.values()]},async acquireModule(t,n,r){const s=[];for(const a of e)try{return await a.acquireModule(t,n,r)}catch(i){if(!(i instanceof I))throw i;s.push(i.message)}throw new I(e.map(a=>a.id).join("+"),t,s.join("; "))},subscribe(t){const n=e.map(r=>r.subscribe(t));return()=>{for(const r of n)r()}}}}const z={HubProgramIdV1:{maxLength:321,pattern:"^\\S(?:.*\\S)?@[0-9a-f]{64}$"},PluginModuleStoreRecordV1:{required:["schema","generationId","entry","installedAtMs"],properties:{schema:{const:"semio.os.plugin-module-store-record/v1"},installedAtMs:{maximum:9007199254740991}}}},y={$defs:z,"x-semio-constants":{name:"semio-plugin-module-store-v1",storeRoot:"/_semio/plugin-module-store/v1",serveRoute:"/_semio/plugin-modules",lockPrefix:"semio.plugin-module:",storeLock:"semio.plugin-module-store",programSeparator:"@"},"x-semio-transfer-retry":{transientStatuses:[502,503,504],maxAttempts:4,backoffInitialMs:500,backoffMaxMs:8e3}},R=Object.freeze({...y["x-semio-constants"]}),K=Object.freeze({...y["x-semio-transfer-retry"]}),v=new RegExp(y.$defs.HubProgramIdV1.pattern,"u"),E=y.$defs.HubProgramIdV1.maxLength,O=new TextEncoder;class J extends Error{name="TrustedPluginModuleRefusalV1"}function Q(e,t){const n=O.encode(e),r=O.encode(t);for(let s=0;s<Math.min(n.length,r.length);s++)if(n[s]!==r[s])return n[s]-r[s];return n.length-r.length}function X(e){return{pluginId:e.pluginId,packageId:e.packageId,version:e.version,componentSha256:e.componentSha256,descriptorByteSha256:e.descriptorByteSha256,receiptSha256:e.receiptSha256}}async function U(e){const t=new Uint8Array(await crypto.subtle.digest("SHA-256",e));return Array.from(t,n=>n.toString(16).padStart(2,"0")).join("")}async function q(e,t){return t.byteLength===e.byteLength&&await U(t)===e.sha256&&C(t)===e.blake3}function Y(e){return U(e)}function Z(e,t){if(e===void 0||e.pluginId!==t.pluginId||e.generationId!==t.generationId||e.bundleSha256!==t.bundleSha256)return!1;const n=Object.entries(t.peers);return Object.keys(e.peers).length===n.length&&n.every(([r,s])=>Object.hasOwn(e.peers,r)&&e.peers[r]===s)}function ee(e,t){const n=`${e}${R.programSeparator}${t}`;if(n.length>E||!v.test(n))throw new Error(`hub program id for ${e} is invalid`);return n}function te(e){if(e.length>E||!v.test(e))return null;const t=e.lastIndexOf(R.programSeparator);return Object.freeze({pluginId:e.slice(0,t),bundleSha256:e.slice(t+1)})}function ne(e,t){const n=e.split(/[?#]/u)[0];let r;try{r=decodeURI(n)}catch{return null}return r.endsWith(`/${t}`)?r.slice(0,r.length-t.length):null}async function re(e){if(e.storedComplete)return{source:"store"};if(e.readLocal===null)return{source:"hub"};const t=`${e.bundle.moduleDirectory}/`,n=[...e.bundle.files.filter(s=>s.path.startsWith(t)),...e.bundle.files.filter(s=>!s.path.startsWith(t))],r=[];for(const s of n){e.signal.throwIfAborted();const a=await e.readLocal(s);if(e.signal.throwIfAborted(),a===null||!await q(s,a))return{source:"hub"};e.onVerified?.(a.byteLength),r.push([s,a])}return{source:"local",files:r}}function se(e,t){const n=e.modules.filter(r=>r.dialectArtifactKinds.includes(t));return n.length===1?n[0]:null}function ie(e,t){const n=new Map(e.modules.map(o=>[o.pluginId,o])),r=new Set,s=new Set,a=[],i=o=>{if(r.has(o))return!0;const u=n.get(o);return u===void 0||s.has(o)||(s.add(o),!u.dependencies.every(i))?!1:(s.delete(o),r.add(o),a.push(u),!0)};if(!i(t))return null;for(let o=!0;o;){o=!1;for(const u of e.modules)if(!(u.extendsPluginId===null||!r.has(u.extendsPluginId)||r.has(u.pluginId))){if(!i(u.pluginId))return null;o=!0}}return a}const oe={id:{maxLength:256},reference:{required:["$schema","spaceId","artifactId","kind","pin"]}},b={const:{topic:"os.artifact.request",capabilities:{list:"registry-query",kinds:"registry-query",describe:"artifact-read",read:"artifact-read",unwatch:"artifact-read",write:"artifact-write",cancel:"artifact-write"},maximumRequestBytes:4194304,maximumWrites:4096},$defs:oe},ae=b.const.topic;class _ extends Error{constructor(t,n){super(`${t}: ${n}`),this.code=t,this.reason=n,this.name="ArtifactAccessErrorV1"}code;reason}const A=e=>e!==null&&typeof e=="object"&&!Array.isArray(e),l=e=>typeof e=="string"&&e.length>0&&e.length<=b.$defs.id.maxLength,$=(e,t)=>Object.keys(e).every(n=>t.includes(n)),P=e=>e===void 0||typeof e=="boolean";function T(e){if(!A(e)||!$(e,b.$defs.reference.required))return!1;const t=e.pin;return e.$schema==="artifact"&&l(e.spaceId)&&l(e.artifactId)&&l(e.kind)&&(t==="live"||A(t)&&$(t,["checkpoint"])&&l(t.checkpoint))}function ce(e){return!A(e)||!l(e.mutationId)||!A(e.inputs)||e.op!=="create"&&e.op!=="update"||[e.kind,e.spaceId,e.artifactId,e.mutation].some(t=>t!==void 0&&!l(t))||e.name!==void 0&&typeof e.name!="string"?!1:e.op==="create"?l(e.kind):l(e.artifactId)}function ue(e){if(e.length>b.const.maximumRequestBytes)return null;let t;try{t=JSON.parse(new TextDecoder("utf-8",{fatal:!0}).decode(Uint8Array.from(e)))}catch{return null}if(!A(t)||!l(t.requestId)||!l(t.responseAction))return null;const n=(...s)=>$(t,["requestId","responseAction","op",...s]);return(t.op==="kinds"?n():t.op==="list"?n("spaceId")&&(t.spaceId===void 0||l(t.spaceId)):t.op==="describe"?n("artifact","kind","progress")&&P(t.progress)&&(t.artifact===void 0?l(t.kind):t.kind===void 0&&T(t.artifact)):t.op==="read"?n("artifact","watch","progress")&&T(t.artifact)&&P(t.watch)&&P(t.progress):t.op==="unwatch"?n("watchId")&&l(t.watchId):t.op==="cancel"?n("cancelId")&&l(t.cancelId):t.op==="write"&&n("writes","progress")&&P(t.progress)&&Array.isArray(t.writes)&&t.writes.length>0&&t.writes.length<=b.const.maximumWrites&&t.writes.every(ce))?t:null}function le(e,t){for(const[n,r]of e)t(n.slice(0,n.indexOf("\0")))&&(e.delete(n),r())}async function de({payload:e,owner:t,capabilities:n,port:r,watches:s,reply:a}){const i=ue(e);if(i===null)return!1;const{requestId:o,responseAction:u}=i,f=c=>a(u,{requestId:o,ok:!0,value:c}),g=(c,d)=>a(u,{requestId:o,ok:!1,error:{code:c,...d===void 0?{}:{reason:d}}}),L=i.op==="describe"&&i.kind!==void 0?b.const.capabilities.write:b.const.capabilities[i.op];if(!n.includes(L))return await g("capability"),!0;if(r===void 0)return await g("unavailable"),!0;const p=c=>`${t}\0${c}`,k=c=>{s.get(p(c))?.(),s.delete(p(c))},m=new AbortController,x=()=>m.abort(),j=()=>{s.get(p(o))===x&&s.delete(p(o))},S=async(c,d,h)=>{i.progress===!0&&!await a(u,{requestId:o,ok:!0,progress:{done:c,total:d,...h===void 0?{}:{phase:h}}})&&m.abort()},V={signal:m.signal,opening:()=>S(0,1,"opening")};try{if(i.op==="kinds")await f(await r.kinds());else if(i.op==="list")await f(await r.list(i.spaceId));else if(i.op==="unwatch"||i.op==="cancel")k(i.op==="unwatch"?i.watchId:i.cancelId),await f(null);else if(i.op==="describe"){s.set(p(o),x);const c=await r.describe(i.artifact===void 0?{kind:i.kind}:{artifact:i.artifact},V);m.signal.aborted||await f(c)}else if(i.op==="read"){k(o),s.set(p(o),x);const c=i.watch===!0?h=>{f(h).then(M=>{M||k(o)})}:null,d=await r.read(i.artifact,c,V);m.signal.aborted?d.stop():(c===null?d.stop():s.set(p(o),d.stop),await f(d.snapshot)||k(o))}else{const c=[],d=[];for(const w of i.writes)await r.mayWrite(w)?c.push(w):d.push({mutationId:w.mutationId,code:"missing-right"});s.set(p(o),x);let h=0;const M=(w,H)=>(h=w,S(w,H));await f([...c.length>0?await r.write(c,{signal:m.signal,progress:M,opening:()=>S(h,c.length,"opening")}):[],...d])}}catch(c){m.signal.aborted||(c instanceof _?await g(c.code,c.reason):await g("unavailable"))}finally{(i.op==="read"||i.op==="describe"||i.op==="write")&&j()}return!0}export{ae as A,R as P,J as T,se as a,ie as b,N as c,Z as d,F as e,de as f,y as g,ee as h,X as i,I as j,re as k,ne as l,G as m,K as n,_ as o,te as p,le as r,Y as t,Q as u,q as v};
