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

const BROWSER_ACTOR_CHILD_LIMITS=Object.freeze({actors:2,actorBytes:67108864,messageBytes:262144,outputBytes:1048576,bootMs:3e4,loadMs:15e3,loadBytesPerMs:1024,invokeMs:5e3,wasiOutputBytes:65536,wasiOutputWrites:128}),BROWSER_ACTOR_CHILD_LOAD_STAGES=Object.freeze(["received","verified","importing","imported","decode","compile","instantiate","activating","active"]),BROWSER_ACTOR_CHILD_SCHEMA="semio.os.browser-actor-child/v1",BROWSER_ACTOR_CHILD_REJECTION_LIMITS=Object.freeze({pathBytes:128,classBytes:64,messageBytes:512,frameBytes:256,frames:4});function childRecord(e,t){if(!e||typeof e!="object"||![Object.prototype,null].includes(Object.getPrototypeOf(e)))return!1;const r=Object.getOwnPropertyDescriptors(e);return Reflect.ownKeys(e).length===t.length&&t.every(o=>Object.hasOwn(r,o)&&Object.hasOwn(r[o],"value"))}const WIT_NUMERIC_LIST_TYPES=[Uint8Array,Int8Array,Uint16Array,Int16Array,Uint32Array,Int32Array,BigUint64Array,BigInt64Array,Float32Array,Float64Array];function isWitNumericList(e){return WIT_NUMERIC_LIST_TYPES.some(t=>e instanceof t)}function measureChildValue(e,t){let r=0,o=0;const i=new Set,a=[],d=n=>{if(r+=n,r>t)throw new Error("browser actor child: message bound")},l=(n,f)=>{if(++o>4096||f>32)throw new Error("browser actor child: value depth/nodes");if(d(8),n==null||typeof n=="boolean")return;if(typeof n=="number"){if(!Number.isFinite(n))throw new Error("browser actor child: non-finite value");return}if(typeof n=="bigint"){if(n<-0x8000000000000000n||n>0xffffffffffffffffn)throw new Error("browser actor child: bigint bound");return}if(typeof n=="string"){if(n.length>t-r)throw new Error("browser actor child: string bound");d(new TextEncoder().encode(n).length);return}if(typeof n!="object")throw new Error("browser actor child: unsupported value type "+typeof n);if(i.has(n))throw new Error("browser actor child: value alias");if(i.add(n),n instanceof ArrayBuffer||isWitNumericList(n)){const s=n instanceof ArrayBuffer?n:n.buffer;if(!(s instanceof ArrayBuffer)||s.resizable||!(n instanceof ArrayBuffer)&&(n.byteOffset!==0||n.byteLength!==s.byteLength)||a.includes(s))throw new Error("browser actor child: exclusive fixed buffer required");new Uint8Array(s),d(s.byteLength),a.push(s);return}const c=Object.getOwnPropertyDescriptors(n),u=Reflect.ownKeys(n);if(Array.isArray(n)){if(u.length!==n.length+1||n.length>4096)throw new Error("browser actor child: dense array required");for(let s=0;s<n.length;s++){const h=c[String(s)];if(!h||!Object.hasOwn(h,"value"))throw new Error("browser actor child: own array data required");l(h.value,f+1)}return}if(![Object.prototype,null].includes(Object.getPrototypeOf(n))||u.length>4096)throw new Error("browser actor child: record required");for(const s of u){if(typeof s!="string"||!Object.hasOwn(c[s],"value"))throw new Error("browser actor child: own record data required");l(s,f+1),l(c[s].value,f+1)}};return l(e,0),{bytes:r,transfers:a}}function childBindingMatches(e,t){if(!e||typeof e!="object")return!1;const r=Object.getOwnPropertyDescriptors(e);return r.schema?.value===t.schema&&r.nonce?.value===t.nonce&&r.generation?.value===t.generation}function boundChildText(e,t){if(new TextEncoder().encode(e).byteLength<=t)return e;let r=e.length;for(;r>0&&new TextEncoder().encode(e.slice(0,r)).byteLength>t-3;)r-=1;return e.slice(0,r)+"..."}function childRejectionReason(e,t,r){const o=n=>{try{const f=n();return typeof f=="string"?f:null}catch{return null}},i=t.filter(n=>typeof n=="string").join("/"),a=o(()=>r?.name)||o(()=>r?.constructor?.name)||typeof r,l=o(()=>{const n=r?.payload;return n===void 0?void 0:JSON.stringify(n,(f,c)=>typeof c=="bigint"?c.toString():c instanceof Uint8Array?`<${c.byteLength} bytes>`:c)})??o(()=>r?.message)??o(()=>String(r))??"";return Object.freeze({phase:e,path:boundChildText(i,BROWSER_ACTOR_CHILD_REJECTION_LIMITS.pathBytes),errorClass:boundChildText(a,BROWSER_ACTOR_CHILD_REJECTION_LIMITS.classBytes),message:boundChildText(l,BROWSER_ACTOR_CHILD_REJECTION_LIMITS.messageBytes),frame:boundChildText(childRejectionFrame(o(()=>r?.stack)),BROWSER_ACTOR_CHILD_REJECTION_LIMITS.frameBytes)})}function childRejectionFrame(e){const t=[];for(const r of(e??"").split(`
`).slice(1)){const o=/^\s*at\s+(?:(?:async\s+)?([^\s(]+)\s+)?\(?.*?:(\d+):(\d+)\)?\s*$/u.exec(r);if(o&&t.push((o[1]??"<anonymous>").split("/").pop()+"@"+o[2]+":"+o[3]),t.length>=BROWSER_ACTOR_CHILD_REJECTION_LIMITS.frames)break}return t.join("<")}async function childSha256(e){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",e)),t=>t.toString(16).padStart(2,"0")).join("")}const child=globalThis;let port=null,binding=null,actor=null,phase="boot",sequence=0,busy=!1,actorId="",moduleUrl=null;const control=new AbortController,send=(e,t=[])=>port?.postMessage({...binding,...e},t),retire=()=>{if(phase==="closed")return;phase="closed",control.abort(),moduleUrl&&URL.revokeObjectURL(moduleUrl),moduleUrl=null;const e=actor;actor=null,e?.close().catch(()=>{}),port&&(port.onmessage=null,port.onmessageerror=null,port.close(),port=null),child.close()},fault=e=>{try{send(e?{kind:"fault",reason:e}:{kind:"fault"})}finally{retire()}},denied=()=>{throw new Error("browser actor child: host effect denied")};let wasiOutputBytes=0,wasiOutputWrites=0;const wasiPort=Object.freeze({nowNs(){if(phase!=="loading"&&phase!=="active")throw new Error("browser actor child: retired WASI clock");return BigInt(Math.floor(performance.now()*1e6))},wallNs(){if(phase!=="loading"&&phase!=="active")throw new Error("browser actor child: retired WASI clock");return BigInt(Date.now())*1000000n},write(e,t){if(phase!=="loading"&&phase!=="active"||e!=="stdout"&&e!=="stderr"||!(t instanceof Uint8Array)||t.byteLength>BROWSER_ACTOR_CHILD_LIMITS.wasiOutputBytes-wasiOutputBytes||wasiOutputWrites>=BROWSER_ACTOR_CHILD_LIMITS.wasiOutputWrites)throw new Error("browser actor child: WASI output capacity");measureChildValue(t,BROWSER_ACTOR_CHILD_LIMITS.messageBytes),wasiOutputBytes+=t.byteLength,wasiOutputWrites++,t.byteLength&&(e==="stdout"?console.log:console.warn)("[browser actor "+e+"] "+new TextDecoder().decode(t))},exit(){fault()}}),hostPort=Object.freeze({dispatch:denied,cancelEffect:()=>"closed",log:denied,traceSpan:denied,nowMs:()=>BigInt(Date.now()),operationClockUs:()=>BigInt(Math.floor(performance.now()*1e3)),wasi:wasiPort});let announcedStage=null,announcedBytes=0;const LOAD_PROGRESS_UNIT_BYTES=4*1024*1024,announce=(e,t,r)=>{phase!=="loading"||!BROWSER_ACTOR_CHILD_LOAD_STAGES.includes(e)||!Number.isSafeInteger(t)||!Number.isSafeInteger(r)||t<0||t>r||e===announcedStage&&t<r&&t-announcedBytes<LOAD_PROGRESS_UNIT_BYTES||(announcedStage=e,announcedBytes=t,send({kind:"progress",stage:e,completedBytes:t,totalBytes:r}))};function bundleProgress(e){if(!e||typeof e!="object")return;const{phase:t,completed:r,total:o}=e;if(typeof t!="string"||!BROWSER_ACTOR_CHILD_LOAD_STAGES.includes(t))return;const i=typeof r=="number"?r:0,a=typeof o=="number"?o:0;announce(t,Math.min(i,a),a)}async function receive(e){if(!binding||phase==="closed"||!childBindingMatches(e,binding))return;const t=(...r)=>childRecord(e,["schema","nonce","generation","kind",...r]);if(e.kind==="close"&&t()){retire();return}if(e.kind==="load"&&t("bytes","sha256")&&phase==="ready"){phase="loading";const r=e.bytes;try{if(!(r instanceof ArrayBuffer)||r.byteLength<1||r.byteLength>BROWSER_ACTOR_CHILD_LIMITS.actorBytes||r.resizable||typeof e.sha256!="string"||!/^[0-9a-f]{64}$/.test(e.sha256))throw new Error("load shape");const o=r.byteLength;announce("received",o,o);const i=await childSha256(r);if(i!==e.sha256||phase!=="loading")throw new Error("load digest");announce("verified",o,o),moduleUrl=URL.createObjectURL(new Blob([r],{type:"text/javascript"}));let a;announce("importing",0,o);try{a=await import(moduleUrl)}finally{URL.revokeObjectURL(moduleUrl),moduleUrl=null,new Uint8Array(r).fill(0)}if(phase!=="loading"||typeof a.activate!="function")throw new Error("load activation");if(announce("imported",o,o),announce("activating",0,o),actor=await a.activate({actorId,activationGeneration:BigInt(binding.generation)},hostPort,{signal:control.signal,onProgress:bundleProgress}),!actor||typeof actor.invoke!="function"||typeof actor.close!="function"||phase!=="loading")throw new Error("activation shape");announce("active",o,o),phase="active",send({kind:"loaded",byteLength:o,sha256:i})}catch(o){try{new Uint8Array(r).fill(0)}catch{}fault(childRejectionReason("load",["activate"],o))}return}if(e.kind==="invoke"&&t("sequence","path","args")&&phase==="active"&&!busy&&Number.isSafeInteger(e.sequence)&&e.sequence===sequence+1){if(!Array.isArray(e.path)||e.path.length<1||e.path.length>2||e.path.some(r=>typeof r!="string"||r.length<1||r.length>256)||!Array.isArray(e.args)||e.args.length>64){fault();return}sequence=e.sequence,busy=!0;try{measureChildValue([e.path,e.args],BROWSER_ACTOR_CHILD_LIMITS.messageBytes);const r=await actor.invoke(e.path,e.args);if(phase!=="active")return;const o=measureChildValue(r,BROWSER_ACTOR_CHILD_LIMITS.outputBytes);send({kind:"result",sequence,value:r},o.transfers),send({kind:"transferred",sequence,detached:o.transfers.filter(i=>i.byteLength===0).length})}catch(r){phase==="active"&&send({kind:"rejected",sequence,reason:childRejectionReason("invoke",e.path,r)})}finally{busy=!1}return}fault()}child.onmessage=e=>{const t=e.data;if(phase!=="boot"||!childRecord(t,["schema","nonce","generation","kind","actorId","port"])||t.schema!==BROWSER_ACTOR_CHILD_SCHEMA||t.kind!=="init"||typeof t.nonce!="string"||!/^[0-9a-f-]{36}$/.test(t.nonce)||typeof t.generation!="string"||!/^[1-9][0-9]{0,19}$/.test(t.generation)||BigInt(t.generation)>0xffffffffffffffffn||typeof t.actorId!="string"||t.actorId.length<1||t.actorId.length>512||/[\x00-\x1f\x7f]/.test(t.actorId)||!(t.port instanceof MessagePort)){fault();return}binding={schema:BROWSER_ACTOR_CHILD_SCHEMA,nonce:t.nonce,generation:t.generation},actorId=t.actorId,port=t.port,phase="ready",child.onmessage=null,port.onmessage=r=>{receive(r.data).catch(o=>fault(childRejectionReason(phase==="loading"?"load":"invoke",[],o)))},port.onmessageerror=()=>fault(),port.start(),send({kind:"ready"})};
