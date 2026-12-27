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

import{aj as x,a9 as f,ak as A,aa as E,al as D}from"./j0oNkQ_j.js";function I(n){if(!n)return null;const e=/^(\d+)\.(\d+)\.(\d+)$/.exec(n.trim());return e?{major:Number(e[1]),minor:Number(e[2]),patch:Number(e[3])}:null}function j(n){const e=/^=(\d+\.\d+\.\d+)$/.exec(n.trim());return e?I(e[1]):null}function R(n,e){const s=j(e),t=I(n);return s!==null&&t!==null&&t.major===s.major&&t.minor===s.minor&&t.patch===s.patch}function h(n){const e=new Map(n.map(t=>[t.pluginId,t])),s=[];for(const t of n)for(const r of t.dependencies??[]){const u=e.get(r.pluginId);if(!u){s.push({code:"transaction.dependency-missing",pluginId:t.pluginId,dependsOn:r.pluginId});continue}r.version!==void 0&&u.version!==void 0&&!R(u.version,r.version)&&s.push({code:"transaction.version-mismatch",pluginId:t.pluginId,dependsOn:r.pluginId,required:r.version,actual:u.version})}return s}function k(n,e){const s=new Set,t=new Set,r=[];let u=null;function a(o){if(!(u||!e.has(o)||t.has(o))){if(s.has(o)){const i=r.indexOf(o);u=r.slice(i);return}s.add(o),r.push(o);for(const i of n.get(o)?.dependencies??[])if(e.has(i.pluginId)&&a(i.pluginId),u)return;r.pop(),s.delete(o),t.add(o)}}for(const o of[...e].sort())if(a(o),u)break;return u??[...e].sort()}function m(n){const e=h(n);if(e.length>0)return{order:[],errors:e};const s=new Map(n.map(d=>[d.pluginId,d])),t=new Map,r=new Map;for(const d of n){t.set(d.pluginId,t.get(d.pluginId)??0);for(const l of d.dependencies??[]){t.set(d.pluginId,(t.get(d.pluginId)??0)+1);const p=r.get(l.pluginId)??[];p.push(d.pluginId),r.set(l.pluginId,p)}}const u=[],a=new Map(t),o=[...t.entries()].filter(([,d])=>d===0).map(([d])=>d);for(;o.length>0;){o.sort();const d=o.shift();u.push(d);for(const l of r.get(d)??[]){const p=(a.get(l)??0)-1;a.set(l,p),p===0&&o.push(l)}}if(u.length===n.length)return{order:u,errors:[]};const i=new Set(n.map(d=>d.pluginId).filter(d=>!u.includes(d)));return{order:[],errors:[{code:"transaction.cycle",members:k(s,i)}]}}function q(n,e){return n.filter(s=>(s.dependencies??[]).some(t=>t.pluginId===e)).map(s=>s.pluginId).sort()}class S{nodes;constructor(e){this.nodes=e}validate(){return h(this.nodes)}loadOrder(){return m(this.nodes)}dependents(e){return q(this.nodes,e)}canUnload(e,s){return this.dependents(e).every(t=>!s.has(t))}}function v(n){const e=n.map(i=>({pluginId:i.pluginId,dependencies:i.dependencies===void 0?void 0:x(i)})),{order:s,errors:t}=new S(e).loadOrder(),r=new Map(n.map(i=>[i.pluginId,i]));if(t.length===0)return{order:s.map(i=>r.get(i)).filter(i=>i!==void 0),errors:[]};const u=new Set(t.flatMap(i=>i.code==="transaction.cycle"?i.members:[i.pluginId])),a=n.filter(i=>!u.has(i.pluginId)),o=v(a);return{order:o.order,errors:[...t,...o.errors]}}function g(n,e){return n[e]??n.en??Object.values(n)[0]??""}function U(n,e){switch(n.code){case"transaction.dependency-missing":return g({en:`Plugin "${n.pluginId}" needs "${n.dependsOn}", which is not installed.`,de:`Das Plugin „${n.pluginId}“ benötigt „${n.dependsOn}“, welches nicht installiert ist.`},e);case"transaction.version-mismatch":return g({en:`Plugin "${n.pluginId}" needs "${n.dependsOn}" ${n.required}, but ${n.actual} is installed.`,de:`Das Plugin „${n.pluginId}“ benötigt „${n.dependsOn}“ ${n.required}, installiert ist jedoch ${n.actual}.`},e);case"transaction.cycle":return g({en:`Plugin dependency cycle: ${n.members.join(" → ")}.`,de:`Zyklische Plugin-Abhängigkeit: ${n.members.join(" → ")}.`},e)}}function c(n,e){return n.playgrounds.find(s=>s.variant===e||s.aliases.includes(e))}function y(n,e){return c(n,e)?.pluginId??e}function P(n,e){return c(n,e)?.app}function w(n,e){return{pluginId:e.pluginId,moduleUrl:e.role==="extension"?n.extensionModuleUrl(e.pluginId):n.moduleUrl(e.pluginId),contributes:e.contributes,consumes:e.consumes,activationEvents:e.activationEvents,...e.tags===void 0?{}:{tags:e.tags},dependencies:A(e.dependsOn)}}function b(n){return[...n.plugins,...n.extensions].map(e=>w(n,e))}function G(n,e){return E(b(n),e).filter(D)}const $=16;class M{catalog;variant;targets;defaultAppId;registryPluginId;hostMode;rows=[];reused;cursor=0;phase="rows";expanded=[];order=[];errors=[];constructor(e,s,t,r="variant"){this.catalog=e,this.variant=s,this.defaultAppId=P(e,s),this.registryPluginId=y(e,s),this.hostMode=r==="all"||O(e,s)!==void 0,this.targets=[...e.plugins,...e.extensions],t?.variant===s&&(this.reused={variant:s,defaultAppId:t.defaultAppId??this.defaultAppId,plugins:t.plugins,dependencyErrors:[]},this.phase="done")}stage(){return this.phase==="rows"?`plugin-graph:rows ${Math.min(this.cursor+$,this.targets.length)}/${this.targets.length}`:`plugin-graph:${this.phase}`}completion(){return this.phase==="done"?1:this.phase==="rows"?this.targets.length===0?.8:this.cursor/this.targets.length*.8:this.phase==="closure"?.85:.95}step(){if(this.phase==="rows"){const e=Math.min(this.cursor+$,this.targets.length);for(;this.cursor<e;this.cursor++)this.rows.push(w(this.catalog,this.targets[this.cursor]));return this.cursor>=this.targets.length&&(this.phase="closure"),!0}if(this.phase==="closure"){const e=c(this.catalog,this.variant)?.guests;return this.expanded=e?f(this.rows,[this.registryPluginId,...e]):f(this.rows,this.hostMode?void 0:this.registryPluginId,this.hostMode),this.phase="order",!0}if(this.phase==="order"){const e=v(this.expanded);return this.order=e.order,this.errors=e.errors,this.phase="done",!1}return!1}finish(){for(;this.phase!=="done";)this.step();return this.reused??{variant:this.variant,defaultAppId:this.defaultAppId,plugins:this.order,dependencyErrors:this.errors}}}function N(n,e,s){return new M(n,e,s).finish()}function O(n,e){const s=c(n,e);if(s?.app!==void 0)return;const t=s?.pluginId??e;return n.hosts.find(r=>r.pluginId===t)}export{M as P,m as a,O as b,y as c,P as d,b as e,G as f,U as p,N as r,h as v};
