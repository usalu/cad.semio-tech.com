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

const k={PluginCatalogIdV1:{pattern:"^[A-Za-z0-9][A-Za-z0-9._:-]*$"},PluginCatalogTextsV1:{maxItems:128},PluginCatalogTargetV1:{properties:{tags:{maxItems:256,items:{maxLength:256,pattern:"^[a-z0-9]+(-[a-z0-9]+)*$"}}}}},E={$defs:k,"x-semio-admission":{maxJsonBytes:2097152,maxEdges:4096,maxWork:65536,maxRows:512,maxDurationMs:3e4,schemes:["http:","https:"]}},F=Object.freeze(E["x-semio-admission"]),B=new RegExp(E.$defs.PluginCatalogIdV1.pattern,"u"),L=E.$defs.PluginCatalogTargetV1.properties.tags,q=new RegExp(L.items.pattern,"u"),o=s=>{throw new Error(`plugin-catalog-invalid: ${s}`)};function W(s,t){const i=F;for(const[n,e]of[[t.maxBytes,i.maxJsonBytes],[t.maxRows,i.maxRows],[t.maxEdges,i.maxEdges],[t.maxWork,i.maxWork]])if(!Number.isSafeInteger(n)||n<=0||n>e)return o("finite authority");if(typeof t.now!="function"||typeof t.cancelled!="function"||typeof t.progress!="function"||!Number.isFinite(t.deadlineMs))return o("execution authority");const r=t.now();if(!Number.isFinite(r)||t.deadlineMs-r>i.maxDurationMs)return o("deadline authority");let d=0,f=0,w=0;const c=(n=1)=>{if(t.cancelled())return o("cancelled");const e=t.now();if(!Number.isFinite(e)||e>=t.deadlineMs)return o("deadline");if(d+=n,d>t.maxWork)return o("work credits")},b=(n,e,a=e)=>{if(c(),!n||typeof n!="object"||Array.isArray(n))return o("row shape");const u=n,l=Object.keys(u);return l.length>e.length||l.some(m=>!e.includes(m))||a.some(m=>!Object.hasOwn(u,m))?o("row fields"):u},g=(n,e=!1,a=e?256:2048)=>(c(),typeof n!="string"||n.length===0||n.length>a*2?o("string length"):(c(n.length),[...n].length>a||e&&!B.test(n)?o("string fields"):n)),h=(n,e=!1)=>{if(c(),!Array.isArray(n)||n.length>E.$defs.PluginCatalogTextsV1.maxItems)return o("edge count");if(f+=n.length,f>t.maxEdges)return o("edge credits");const a=n.map(u=>g(u,e));return new Set(a).size!==a.length?o("duplicate edge"):Object.freeze(a)};c();const y=b(s,["version","targets","hosts","playgrounds"]);if(y.version!==1)return o("version");const M=[y.targets,y.hosts,y.playgrounds];if(M.some(n=>!Array.isArray(n)||n.length>t.maxRows))return o("row count");const O=M.reduce((n,e)=>n+e.length,0);if(O>t.maxRows)return o("row credits");const j=()=>{c(),t.progress({completed:++w,total:O,work:d}),c()},x=new Set,z=new Set,D=y.targets.map(n=>{const e=b(n,["pluginId","wasmOut","moduleUrl","role","dependsOn","contributes","consumes","activationEvents","capabilities","extends","tags"],["pluginId","wasmOut","moduleUrl","role","dependsOn","contributes","consumes","activationEvents","capabilities"]),a=g(e.pluginId,!0),u=g(e.moduleUrl,!1,4096);if(x.has(a))return o("duplicate plugin identity");let l;try{l=new URL(u)}catch{return o("module URL")}if(!i.schemes.includes(l.protocol)||l.username||l.password||!l.hostname||l.pathname.endsWith("/")||l.href!==u||z.has(u))return o("module URL authority");if(e.role!=="plugin"&&e.role!=="extension")return o("role");x.add(a),z.add(u);const m=h(e.dependsOn,!0),I=e.role==="extension"?g(e.extends,!0):void 0;if(e.role==="plugin"&&e.extends!==void 0||I!==void 0&&m[0]!==I)return o("extension parent identity");const p=e.tags===void 0?void 0:h(e.tags);if(p&&(p.length>L.maxItems||p.some(V=>V.length>L.items.maxLength||!q.test(V))))return o("plugin tags");const _=Object.freeze({pluginId:a,moduleUrl:u,wasmOut:g(e.wasmOut),role:e.role,dependsOn:m,capabilities:h(e.capabilities),...I===void 0?{}:{extends:I},contributes:h(e.contributes),consumes:h(e.consumes),activationEvents:h(e.activationEvents),...p===void 0?{}:{tags:p}});return j(),_});for(const n of D)for(const e of n.dependsOn)if(c(),!x.has(e))return o("missing dependency identity");const P=new Set,C=y.hosts.map(n=>{const e=b(n,["pluginId","landingAppId","hostAppId"]),a=g(e.pluginId,!0);if(!x.has(a)||P.has(a))return o("host owner identity");P.add(a);const u=Object.freeze({pluginId:a,landingAppId:g(e.landingAppId,!0),hostAppId:g(e.hostAppId,!0)});return j(),u}),$=new Set,T=y.playgrounds.map(n=>{const e=b(n,["variant","pluginId","guests","aliases","app"],["variant","pluginId","aliases"]),a=g(e.pluginId,!0),u=g(e.variant,!0),l=h(e.aliases),m=e.guests===void 0?void 0:h(e.guests,!0);if(!x.has(a)||m?.some(p=>!x.has(p)))return o("playground owner identity");for(const p of[u,...l]){if(c(),$.has(p)||x.has(p)&&p!==a)return o("ambiguous playground identity");$.add(p)}const I=Object.freeze({pluginId:a,variant:u,aliases:l,...m===void 0?{}:{guests:m},...e.app===void 0?{}:{app:g(e.app)}});return j(),I}),R=Object.freeze({version:1,targets:Object.freeze(D),hosts:Object.freeze(C),playgrounds:Object.freeze(T)});return c(),new TextEncoder().encode(JSON.stringify(R)).byteLength>t.maxBytes?o("byte credits"):(c(),O===0&&(t.progress({completed:0,total:0,work:d}),c()),R)}function G(s){const t=new Map(s.targets.map(r=>[r.pluginId,r])),i=(r,d)=>{const f=t.get(r);return f?.role===d?f.moduleUrl:o(`module ${r} is absent`)};return Object.freeze({plugins:Object.freeze(s.targets.filter(r=>r.role==="plugin")),extensions:Object.freeze(s.targets.filter(r=>r.role==="extension")),hosts:s.hosts,playgrounds:s.playgrounds,moduleUrl:r=>i(r,"plugin"),extensionModuleUrl:r=>i(r,"extension")})}const J={DeploymentCatalogV1:{properties:{modules:{items:{properties:{pluginId:{type:"string",pattern:"^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\\s\\S])",maxLength:128}}}}}},DeploymentModuleRoutesV1:{properties:{plugin:{const:"/r/9069a1f237f0/🔌️plugin-modules"},extension:{const:"/🧩️extension-modules"}}},PluginModuleIdentityV1:{maxLength:256},PluginModuleDigestV1:{pattern:"^[0-9a-f]{64}$"},TrustedPluginModulePathV1:{maxLength:1024,pattern:"^(?:(?!\\.{1,2}/)[^/\\\\\\u0000-\\u001f\\u007f?#%]+/){0,15}(?!\\.{1,2}$)[^/\\\\\\u0000-\\u001f\\u007f?#%]+$"},TrustedPluginModuleFileV1:{required:["path","byteLength","sha256","blake3"],properties:{byteLength:{maximum:67108864}}},TrustedPluginModuleBundleV1:{required:["schema","pluginId","packageId","version","sourceComponentSha256","sourceDescriptorByteSha256","moduleDirectory","entry","files"],properties:{schema:{const:"semio.os.plugin-module/v1"},moduleDirectory:{maxLength:128,pattern:"^(?!\\.{1,2}$)[^/\\\\\\u0000-\\u001f\\u007f?#%]+$"},files:{minItems:4,maxItems:256}}},TrustedPluginModuleIndexEntryV1:{required:["pluginId","packageId","version","componentSha256","descriptorByteSha256","receiptSha256","dependencies","dialectArtifactKinds","extendsPluginId","bundleSha256","bundleByteLength","entry"],properties:{dependencies:{maxItems:256},dialectArtifactKinds:{maxItems:1024},bundleByteLength:{maximum:65536}}},TrustedPluginModuleIndexV1:{required:["schema","generationId","modules"],properties:{schema:{const:"semio.os.plugin-module-index/v1"},modules:{maxItems:4096}}}},A={$defs:J},K="/r/9069a1f237f0/🔌️plugin-modules",Y="/🧩️extension-modules",Z={plugin:K,extension:Y},X="string",H="^(?![📁📂📄])(?:\\p{Extended_Pictographic}\\uFE0F(?:\\u200D\\p{Extended_Pictographic}\\uFE0F)*|[0-9#*]\\uFE0F\\u20E3)[a-z0-9]+(?:-[a-z0-9]+)*$",Q=192,ee={type:X,pattern:H,maxLength:Q};function te(s){if(!s||s.type!=="string"||!Number.isSafeInteger(s.maxLength)||s.maxLength<1)throw new Error("Invalid installation directory schema snapshot");const t=new RegExp(s.pattern,"u"),i=s.maxLength;return r=>{if(typeof r!="string"||r.length>i*2||[...r].length>i||r!==r.normalize("NFC")||!t.test(r))throw new Error("Installation directory requires one explicit non-generic emoji and a portable slug");return r}}const ne=te(ee),se=new Intl.Segmenter("und",{granularity:"grapheme"});function v(s){return ne(s)}function S(s){return[...se.segment(v(s))][0].segment.replaceAll("️","")}const re=A.$defs.DeploymentCatalogV1,U=re.properties.modules.items.properties.pluginId,oe=new RegExp(U.pattern,"u");function ie(s){if(!s||typeof s!="object"||Array.isArray(s))throw new Error("Invalid module routes");const t=s,i=A.$defs.DeploymentModuleRoutesV1.properties;if(Object.keys(t).sort().join(",")!=="extension,plugin"||t.plugin!==i.plugin.const||t.extension!==i.extension.const)throw new Error("Module routes must match their exact schema authority");return Object.freeze({plugin:t.plugin,extension:t.extension})}const N=ie(Z),ae=N.plugin,de=N.extension;function ue(s){if(!s||typeof s!="object"||Array.isArray(s))throw new Error("Invalid module deployment catalog");const t=s;if(Object.keys(t).sort().join(",")!=="modules,version"||t.version!==1||!Array.isArray(t.modules)||t.modules.length>256)throw new Error("Invalid module deployment catalog fields");const i=new Set,r=new Set;return Object.freeze(t.modules.map(d=>{if(!d||typeof d!="object"||Array.isArray(d)||Object.keys(d).sort().join(",")!=="directoryName,pluginId")throw new Error("Invalid module deployment row");if(typeof d.pluginId!="string"||d.pluginId.length>U.maxLength||!oe.test(d.pluginId))throw new Error("Invalid public module identity");const f=v(d.directoryName),w=S(f);if(i.has(d.pluginId)||r.has(w))throw new Error("Duplicate module identity or sibling emoji");return i.add(d.pluginId),r.add(w),Object.freeze({pluginId:d.pluginId,directoryName:f})}))}const le="🌉️bridge.js",ce="🪞️vendor";function pe(s,t){const i=t.filter(d=>d.pluginId===s);if(i.length!==1)throw new Error(`Expected one declared module directory for ${JSON.stringify(s)}`);const r=i[0];return S(r.directoryName),r.directoryName}export{ae as M,W as a,v as b,ue as c,le as d,de as e,ce as f,pe as m,G as p,A as s};
