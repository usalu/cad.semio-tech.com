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

import{_ as j}from"./j0oNkQ_j.js";import{s as Ve,f as Ue,d as he,p as je,a as Ce}from"./B4yOCyGk.js";import{u as Q,T,g as Z,t as ee,i as te,P as R,v as we,j as F,l as Be,k as ze,h as We,n as C,o as ne}from"./CjtC4okf.js";const Ke="semio.os.directory.access-policy/v1",Fe=[{effect:"allow",roles:["authenticated"],actions:["space.create","preference.record","preference.read"]},{effect:"allow",roles:["admin"],actions:["space.create","space.rename","space.visibility","space.archive","space.delete","member.upsert","member.remove","invite.create","invite.revoke","document.announce"]},{effect:"allow",roles:["owner"],actions:["space.archive","space.delete"]},{effect:"allow",roles:["author"],actions:["space.rename","space.visibility","member.upsert","member.remove","invite.create","invite.revoke","document.announce","agent.delegate","document.read","document.write","document.check-in","artifact.create","blob.read","blob.write"]},{effect:"allow",roles:["spectator"],actions:["document.read","blob.read"]},{effect:"allow",roles:["share"],actions:["document.read"]},{effect:"allow",roles:["agent-reader"],actions:["document.read","blob.read"]},{effect:"allow",roles:["agent-editor"],actions:["document.announce","document.read","document.write","document.check-in","artifact.create","blob.read","blob.write"]},{effect:"deny",roles:["admin","owner","author","agent-editor"],actions:["document.write","document.check-in","artifact.create","blob.write"],spaceKinds:["archive"]}],Ge={schema:Ke,grants:Fe},qe={DirectoryAccessRoleV1:{enum:["admin","owner","author","spectator","share","authenticated","agent-reader","agent-editor"]},DirectoryAccessActionV1:{enum:["space.create","space.rename","space.visibility","space.archive","space.delete","member.upsert","member.remove","invite.create","invite.revoke","document.announce","document.read","document.write","document.check-in","artifact.create","blob.read","blob.write","agent.delegate","preference.record","preference.read"]},DirectoryAccessGrantV1:{properties:{spaceKinds:{items:{enum:["atelier","studio","archive"]}}}},DirectoryAccessPolicyV1:{properties:{schema:{const:"semio.os.directory.access-policy/v1"},grants:{minItems:1,maxItems:64}}}},G={$defs:qe};function be(e,n,r=[]){if(e===null||typeof e!="object"||Array.isArray(e))throw new Error("access policy requires an object");const c=e;if(n.some(o=>!Object.hasOwn(c,o))||Object.keys(c).some(o=>!n.includes(o)&&!r.includes(o)))throw new Error("access policy fields differ from its schema");return c}function re(e,n){if(!Array.isArray(e)||e.length===0||e.some(r=>typeof r!="string"||!n.includes(r))||new Set(e).size!==e.length)throw new Error("access policy choices must be known, nonempty and unique");return[...e]}function Ye(e){const n=be(e,["schema","grants"]),r=G.$defs.DirectoryAccessPolicyV1.properties;if(n.schema!==r.schema.const||!Array.isArray(n.grants)||n.grants.length<r.grants.minItems||n.grants.length>r.grants.maxItems)throw new Error("access policy schema or grant count is invalid");return{schema:"semio.os.directory.access-policy/v1",grants:n.grants.map(o=>{const u=be(o,["effect","roles","actions"],["spaceKinds"]);if(u.effect!=="allow"&&u.effect!=="deny")throw new Error("access policy effect is invalid");const f=re(u.roles,G.$defs.DirectoryAccessRoleV1.enum),w=re(u.actions,G.$defs.DirectoryAccessActionV1.enum);return{effect:u.effect,roles:f,actions:w,...Object.hasOwn(u,"spaceKinds")?{spaceKinds:re(u.spaceKinds,G.$defs.DirectoryAccessGrantV1.properties.spaceKinds.items.enum)}:{}}})}}function He(e,n,r,c){let o=!1;for(const u of e.grants)if(!(!u.actions.includes(r)||!u.roles.some(f=>n.includes(f)))&&!(u.spaceKinds!==void 0&&c===void 0)){if(u.effect==="deny")return!1;o=!0}return o}const Xe={operationRevealDelay:{anyOf:[{type:"integer",minimum:0,maximum:2e3,multipleOf:50},{type:"null"}],default:400}},Je={DataClasses:{const:{appearance:"persistedShared",layout:"persistedLocalOnly",driverId:"persistedShared",customDrivers:"persistedShared",locale:"persistedShared",terminology:"persistedShared",operationRevealDelay:"persistedLocalOnly",themeId:"persistedShared",customThemes:"persistedShared",keybindingOverrides:"persistedShared",namedLayouts:"persistedShared"}}},Ie={properties:Xe,$defs:Je},Qe=(()=>{const e=Ie.properties.operationRevealDelay,n=e.anyOf.find(r=>r.type==="integer");if(n?.minimum===void 0||n.maximum===void 0||n.multipleOf===void 0)throw Error("operationRevealDelay declares no integer range in the ui-preferences schema");return Object.freeze({default:e.default,minimum:n.minimum,maximum:n.maximum,step:n.multipleOf})})(),Ze=Ie.$defs.DataClasses.const,et=JSON.parse('{"PreferenceKeys":{"$comment":"The one UiPreferences key each mutation writes; its data class is that key\'s (`../../../🎨️ui-preferences/🔣️.json` DataClasses).","const":{"setAppearance":"appearance","setLayout":"layout","setDriver":"driverId","setCustomDriver":"customDrivers","setLocale":"locale","setTerminology":"terminology","setOperationRevealDelay":"operationRevealDelay","setTheme":"themeId","setCustomTheme":"customThemes","setKeybindingOverride":"keybindingOverrides","setNamedLayout":"namedLayouts"}},"SetAppearance":{"type":"object","additionalProperties":false,"required":["mutation","appearance"],"properties":{"mutation":{"type":"string","const":"setAppearance","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"appearance":{"anyOf":[{"type":"string","enum":["system","light","dark"]},{"type":"null"}],"x-semio-ui":{"widget":"segmented","role":"value","label":{"en":"Appearance","de":"Erscheinungsbild"},"options":{"system":{"en":"System","de":"System"},"light":{"en":"Light","de":"Hell"},"dark":{"en":"Dark","de":"Dunkel"}},"group":"shell","order":20}}},"x-semio-ui":{"label":{"en":"Appearance","de":"Erscheinungsbild"}}},"SetLayout":{"type":"object","additionalProperties":false,"required":["mutation","layout"],"properties":{"mutation":{"type":"string","const":"setLayout","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"layout":{"anyOf":[{"type":"string","enum":["desktop","tablet"]},{"type":"null"}],"x-semio-ui":{"widget":"segmented","role":"value","label":{"en":"Layout","de":"Layout"},"options":{"desktop":{"en":"Desktop","de":"Desktop"},"tablet":{"en":"Tablet","de":"Tablet"}},"group":"shell","order":20}}},"x-semio-ui":{"label":{"en":"Layout","de":"Layout"}}},"SetDriver":{"type":"object","additionalProperties":false,"required":["mutation","driverId"],"properties":{"mutation":{"const":"setDriver","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"driverId":{"anyOf":[{"type":"string"},{"type":"null"}],"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Driver","de":"Treiber"},"description":{"en":"Id of the input driver; empty resets to the default.","de":"ID des Eingabetreibers; leer setzt auf den Standard zurück."},"group":"shell","order":20}}},"x-semio-ui":{"label":{"en":"Driver","de":"Treiber"}}},"SetCustomDriver":{"type":"object","additionalProperties":false,"required":["mutation","driverId","driver"],"properties":{"mutation":{"const":"setCustomDriver","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"driverId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Driver ID","de":"Treiber-ID"},"group":"identity","order":20}},"driver":{"anyOf":[{"$ref":"#/$defs/UiDriver"},{"type":"null"}],"x-semio-ui":{"role":"value","label":{"en":"Driver","de":"Treiber"},"group":"record","order":30}}},"x-semio-ui":{"label":{"en":"Custom driver","de":"Eigener Treiber"}}},"SetLocale":{"type":"object","additionalProperties":false,"required":["mutation","locale"],"properties":{"mutation":{"type":"string","const":"setLocale","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"locale":{"anyOf":[{"type":"string","enum":["en","de"]},{"type":"null"}],"x-semio-ui":{"widget":"segmented","role":"value","label":{"en":"Language","de":"Sprache"},"options":{"en":{"en":"English","de":"Englisch"},"de":{"en":"German","de":"Deutsch"}},"group":"shell","order":20}}},"x-semio-ui":{"label":{"en":"Language","de":"Sprache"}}},"SetTerminology":{"type":"object","additionalProperties":false,"required":["mutation","terminology"],"properties":{"mutation":{"const":"setTerminology","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"terminology":{"anyOf":[{"type":"string"},{"type":"null"}],"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Terminology","de":"Terminologie"},"description":{"en":"Terminology the shell names things with; empty resets it.","de":"Terminologie, mit der die Oberfläche Dinge benennt; leer setzt sie zurück."},"group":"shell","order":20}}},"x-semio-ui":{"label":{"en":"Terminology","de":"Terminologie"}}},"SetOperationRevealDelay":{"type":"object","additionalProperties":false,"required":["mutation","operationRevealDelay"],"properties":{"mutation":{"const":"setOperationRevealDelay","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"operationRevealDelay":{"anyOf":[{"type":"integer","minimum":0,"maximum":2000,"multipleOf":50},{"type":"null"}],"default":400,"x-semio-ui":{"widget":"stepper","role":"value","label":{"en":"Operation reveal delay","de":"Einblendeverzögerung für Vorgänge"},"description":{"en":"Milliseconds an operation must run before its progress and Cancel control appear; 0 shows them at once, empty restores the default.","de":"Millisekunden, die ein Vorgang laufen muss, bevor sein Fortschritt und Abbrechen erscheinen; 0 zeigt sie sofort, leer stellt den Standard wieder her."},"step":50,"unit":"ms","group":"shell","order":30}}},"x-semio-ui":{"label":{"en":"Operation reveal delay","de":"Einblendeverzögerung für Vorgänge"}}},"SetTheme":{"type":"object","additionalProperties":false,"required":["mutation","themeId"],"properties":{"mutation":{"const":"setTheme","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"themeId":{"anyOf":[{"type":"string"},{"type":"null"}],"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Theme","de":"Design"},"group":"shell","order":20}}},"x-semio-ui":{"label":{"en":"Theme","de":"Design"}}},"SetCustomTheme":{"type":"object","additionalProperties":false,"required":["mutation","themeId","theme"],"properties":{"mutation":{"const":"setCustomTheme","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"themeId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Theme ID","de":"Design-ID"},"group":"identity","order":20}},"theme":{"anyOf":[{"$ref":"#/$defs/UiTheme"},{"type":"null"}],"x-semio-ui":{"role":"value","label":{"en":"Theme","de":"Design"},"group":"record","order":30}}},"x-semio-ui":{"label":{"en":"Custom theme","de":"Eigenes Design"}}},"SetKeybindingOverride":{"type":"object","additionalProperties":false,"required":["mutation","controlId","keys"],"properties":{"mutation":{"const":"setKeybindingOverride","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"controlId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Control","de":"Steuerelement"},"description":{"en":"Id of the remappable control.","de":"ID des umbelegbaren Steuerelements."},"group":"keybinding","order":20}},"keys":{"anyOf":[{"type":"string"},{"type":"null"}],"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Key binding","de":"Tastenkürzel"},"description":{"en":"Chord such as Ctrl+Shift+Z; empty restores the default.","de":"Tastenkombination wie Strg+Umschalt+Z; leer stellt den Standard wieder her."},"group":"keybinding","order":30}}},"x-semio-ui":{"label":{"en":"Key binding","de":"Tastenkürzel"}}},"SetNamedLayout":{"type":"object","additionalProperties":false,"required":["mutation","appId","layoutId","layout"],"properties":{"mutation":{"const":"setNamedLayout","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Preference","de":"Einstellung"}}},"appId":{"type":"string","minLength":1,"x-semio-ui":{"widget":"text","role":"value","label":{"en":"App","de":"App"},"group":"identity","order":20}},"layoutId":{"type":"string","minLength":1,"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Layout ID","de":"Layout-ID"},"group":"identity","order":30}},"layout":{"anyOf":[{"$ref":"#/$defs/UserNamedLayout"},{"type":"null"}],"x-semio-ui":{"role":"value","label":{"en":"Named layout","de":"Benanntes Layout"},"group":"record","order":40}}},"x-semio-ui":{"label":{"en":"Named layout","de":"Benanntes Layout"}}},"UiDriver":{"type":"object","additionalProperties":false,"required":["driverId","label","config"],"properties":{"driverId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Driver ID","de":"Treiber-ID"},"group":"identity","order":10}},"label":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Label","de":"Bezeichnung"},"group":"identity","order":20}},"config":{"x-semio-ui":{"role":"value","label":{"en":"Configuration","de":"Konfiguration"},"group":"record","order":30}}}},"UiTheme":{"type":"object","additionalProperties":false,"required":["themeId","label","config"],"properties":{"themeId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Theme ID","de":"Design-ID"},"group":"identity","order":10}},"label":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Label","de":"Bezeichnung"},"group":"identity","order":20}},"config":{"x-semio-ui":{"role":"value","label":{"en":"Configuration","de":"Konfiguration"},"group":"record","order":30}}}},"UserNamedLayout":{"$comment":"Same shape as `../../../🎨️ui-preferences/🔣️.json` $defs.UserNamedLayout.","type":"object","additionalProperties":false,"required":["label","layout"],"properties":{"label":{"type":"string","minLength":1,"maxLength":256,"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Label","de":"Bezeichnung"},"group":"identity","order":10}},"layout":{"$ref":"#/$defs/WindowLayout","x-semio-ui":{"role":"value","label":{"en":"Window layout","de":"Fensterlayout"},"group":"record","order":20}}}},"WindowLayout":{"type":"object","additionalProperties":false,"required":["root"],"properties":{"root":{"oneOf":[{"$ref":"#/$defs/WindowLayoutStackNode"},{"$ref":"#/$defs/WindowLayoutSplitNode"}],"x-semio-ui":{"role":"value","label":{"en":"Root","de":"Wurzel"},"group":"record","order":10}}}},"WindowLayoutSplitNode":{"type":"object","additionalProperties":false,"required":["kind","axis","children"],"properties":{"kind":{"const":"split","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Kind","de":"Art"}}},"axis":{"enum":["horizontal","vertical"],"x-semio-ui":{"widget":"segmented","role":"value","label":{"en":"Direction","de":"Richtung"},"options":{"horizontal":{"en":"Horizontal","de":"Horizontal"},"vertical":{"en":"Vertical","de":"Vertikal"}},"group":"layout","order":10}},"size":{"type":"number","exclusiveMinimum":0,"maximum":1,"x-semio-ui":{"widget":"stepper","role":"value","label":{"en":"Size","de":"Größe"},"description":{"en":"Fraction of the parent split\'s extent.","de":"Anteil an der Ausdehnung des Elternknotens."},"step":0.05,"precision":2,"group":"layout","order":20}},"children":{"type":"array","items":{"oneOf":[{"$ref":"#/$defs/WindowLayoutStackNode"},{"$ref":"#/$defs/WindowLayoutSplitNode"}]},"x-semio-ui":{"role":"value","label":{"en":"Children","de":"Kinder"},"group":"record","order":30},"minItems":2}},"x-semio-ui":{"label":{"en":"Split","de":"Aufteilung"}}},"WindowLayoutStackNode":{"type":"object","additionalProperties":false,"required":["kind","children"],"properties":{"kind":{"const":"stack","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Kind","de":"Art"}}},"size":{"type":"number","exclusiveMinimum":0,"maximum":1,"x-semio-ui":{"widget":"stepper","role":"value","label":{"en":"Size","de":"Größe"},"description":{"en":"Fraction of the parent split\'s extent.","de":"Anteil an der Ausdehnung des Elternknotens."},"step":0.05,"precision":2,"group":"layout","order":20}},"activeWindowId":{"type":"string","minLength":1,"x-semio-ui":{"widget":"text","role":"value","label":{"en":"Active window","de":"Aktives Fenster"},"group":"layout","order":25}},"children":{"type":"array","items":{"$ref":"#/$defs/WindowLayoutWindowNode"},"x-semio-ui":{"role":"value","label":{"en":"Children","de":"Kinder"},"group":"record","order":30}}},"x-semio-ui":{"label":{"en":"Window stack","de":"Fensterstapel"}}},"WindowLayoutWindowNode":{"type":"object","additionalProperties":false,"required":["kind","windowKindId"],"properties":{"kind":{"const":"window","x-semio-ui":{"widget":"hidden","role":"discriminator","label":{"en":"Kind","de":"Art"}}},"windowKindId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Window kind","de":"Fensterart"},"group":"window","order":20}},"title":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Title","de":"Titel"},"group":"window","order":30}},"instanceId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Window instance","de":"Fensterinstanz"},"group":"window","order":40}},"templateId":{"type":"string","x-semio-ui":{"widget":"text","role":"value","label":{"en":"Template","de":"Vorlage"},"group":"window","order":50}},"corner":{"enum":["topLeft","topRight","bottomLeft","bottomRight"],"x-semio-ui":{"widget":"select","role":"value","label":{"en":"Corner","de":"Ecke"},"options":{"topLeft":{"en":"Top left","de":"Oben links"},"topRight":{"en":"Top right","de":"Oben rechts"},"bottomLeft":{"en":"Bottom left","de":"Unten links"},"bottomRight":{"en":"Bottom right","de":"Unten rechts"}},"group":"window","order":60}}}}}'),tt={$defs:et},oe=tt.$defs.PreferenceKeys.const;function nt(e){return Ze[oe[e.mutation]]}const rt={ComponentProfilePolicies:{const:{release:{directory:"dist/components/release",maximumBytes:1073741824,shipped:!0},prototype:{directory:"dist/components/prototype",maximumBytes:536870912,shipped:!1}}}},ot={$defs:rt},it="🧾️receipt.json",ve=Object.freeze(Object.fromEntries(Object.entries(ot.$defs.ComponentProfilePolicies.const).map(([e,n])=>[e,Object.freeze({directory:n.directory,maximumBytes:n.maximumBytes,shipped:n.shipped})])));ve.release.maximumBytes,ve.prototype.maximumBytes;const D=Ve.$defs,B=D.TrustedPluginModuleBundleV1.properties,Se=D.TrustedPluginModuleIndexEntryV1.properties,st=B.schema.const,Ee=D.TrustedPluginModuleIndexV1.properties.schema.const,ie=D.TrustedPluginModuleIndexEntryV1.properties.bundleByteLength.maximum,Pe=D.TrustedPluginModuleFileV1.properties.byteLength.maximum,at=D.TrustedPluginModuleIndexV1.properties.modules.maxItems,lt="🔣️.json",dt="🛂️.descriptor.semio",ct=it,ut=D.PluginModuleIdentityV1.maxLength,mt=D.TrustedPluginModulePathV1.maxLength,ft=new RegExp(D.TrustedPluginModulePathV1.pattern,"u"),pt=B.moduleDirectory.maxLength,gt=new RegExp(B.moduleDirectory.pattern,"u"),yt=new RegExp(D.PluginModuleDigestV1.pattern,"u"),ht=B.files.minItems,wt=B.files.maxItems,bt=Se.dependencies.maxItems,It=Se.dialectArtifactKinds.maxItems,vt=D.TrustedPluginModuleBundleV1.required,St=D.TrustedPluginModuleFileV1.required,Et=D.TrustedPluginModuleIndexV1.required,Pt=D.TrustedPluginModuleIndexEntryV1.required,E=e=>{throw new T(`trusted plugin module ${e}`)},xe=new TextEncoder;function q(e,n){if(e===null||typeof e!="object"||Array.isArray(e))return E("record is not an object");const r=e;return Object.keys(r).sort().join("\0")!==[...n].sort().join("\0")?E("record fields differ from the schema"):r}function _(e){return typeof e=="string"&&e.length>0&&xe.encode(e).length<=ut&&e.trim()===e}function Ae(e){if(!_(e)||!e.startsWith("semio:"))return!1;const n=e.slice(6);return n.length>0&&!n.startsWith("-")&&!n.endsWith("-")&&!n.includes("--")&&/^[a-z0-9-]+$/u.test(n)}const O=e=>typeof e=="string"&&yt.test(e),De=(e,n)=>typeof e=="number"&&Number.isSafeInteger(e)&&e>=1&&e<=n;function se(e){return typeof e=="string"&&[...e].length<=mt&&ft.test(e)}function xt(e){const n=q(e,St);return!se(n.path)||!De(n.byteLength,Pe)||!O(n.sha256)||!O(n.blake3)?E("file record is invalid"):Object.freeze({path:n.path,byteLength:n.byteLength,sha256:n.sha256,blake3:n.blake3})}function At(e,n){const r=q(e,vt);if(r.schema!==st||!_(r.pluginId)||!Ae(r.packageId)||!_(r.version)||!O(r.sourceComponentSha256)||!O(r.sourceDescriptorByteSha256))return E("identity or schema is invalid");if(typeof r.moduleDirectory!="string"||[...r.moduleDirectory].length>pt||!gt.test(r.moduleDirectory)||!se(r.entry))return E("directory or entry is not a canonical path");if(!Array.isArray(r.files)||r.files.length<ht||r.files.length>wt)return E("file count is out of bounds");const c=r.files.map(xt),o=`${r.moduleDirectory}/`,u=`${Ue}/`;if(c.some(w=>!w.path.startsWith(o)&&!w.path.startsWith(u)))return E("file lies outside its module directory and the vendor root");if(c.some((w,S)=>S>0&&Q(c[S-1].path,w.path)>=0))return E("files are not in strictly ascending byte order");const f=w=>c.find(S=>S.path===`${o}${w}`);return r.entry!==`${o}${he}`||!f(he)||!f(lt)?E("entry or JSON descriptor is missing"):f(dt)?.sha256!==r.sourceDescriptorByteSha256?E("packed descriptor is not the package's own descriptor"):f(ct)?.sha256!==n.receiptSha256?E("component receipt is not the package's own receipt"):r.pluginId!==n.pluginId||r.packageId!==n.packageId||r.version!==n.version||r.sourceComponentSha256!==n.componentSha256||r.sourceDescriptorByteSha256!==n.descriptorByteSha256?E("was not derived from its package"):Object.freeze({schema:r.schema,pluginId:r.pluginId,packageId:r.packageId,version:r.version,sourceComponentSha256:r.sourceComponentSha256,sourceDescriptorByteSha256:r.sourceDescriptorByteSha256,moduleDirectory:r.moduleDirectory,entry:r.entry,files:Object.freeze(c)})}function Dt(e){const n={schema:e.schema,pluginId:e.pluginId,packageId:e.packageId,version:e.version,sourceComponentSha256:e.sourceComponentSha256,sourceDescriptorByteSha256:e.sourceDescriptorByteSha256,moduleDirectory:e.moduleDirectory,entry:e.entry,files:e.files.map(r=>({path:r.path,byteLength:r.byteLength,sha256:r.sha256,blake3:r.blake3}))};return xe.encode(`${JSON.stringify(n)}
`)}function ae(e,n){if(e.byteLength===0||e.byteLength>ie)return E("manifest exceeds its bound");let r;try{r=JSON.parse(new TextDecoder("utf-8",{fatal:!0}).decode(e))}catch{return E("manifest is not UTF-8 JSON")}const c=At(r,n),o=Dt(c);return o.byteLength!==e.byteLength||o.some((u,f)=>u!==e[f])?E("manifest is not canonical"):c}function Le(e){const n=q(e,Et);if(n.schema!==Ee||!O(n.generationId)||!Array.isArray(n.modules)||n.modules.length>at)return E("index shape is invalid");const r=n.modules.map(c=>{const o=q(c,Pt),u=o.dependencies,f=o.dialectArtifactKinds;return!_(o.pluginId)||!Ae(o.packageId)||!_(o.version)||!O(o.componentSha256)||!O(o.descriptorByteSha256)||!O(o.receiptSha256)||!O(o.bundleSha256)||!De(o.bundleByteLength,ie)||!se(o.entry)||!Array.isArray(u)||u.length>bt||!u.every(_)||new Set(u).size!==u.length||!Array.isArray(f)||f.length>It||!f.every(_)||f.some((w,S)=>S>0&&Q(f[S-1],w)>=0)||o.extendsPluginId!==null&&(!_(o.extendsPluginId)||!u.includes(o.extendsPluginId))?E("index entry is invalid"):Object.freeze({pluginId:o.pluginId,packageId:o.packageId,version:o.version,componentSha256:o.componentSha256,descriptorByteSha256:o.descriptorByteSha256,receiptSha256:o.receiptSha256,dependencies:Object.freeze([...u]),dialectArtifactKinds:Object.freeze([...f]),extendsPluginId:o.extendsPluginId,bundleSha256:o.bundleSha256,bundleByteLength:o.bundleByteLength,entry:o.entry})});return r.some((c,o)=>o>0&&Q(r[o-1].pluginId,c.pluginId)>=0)?E("index is not in strictly ascending plugin order"):Object.freeze({schema:n.schema,generationId:n.generationId,modules:Object.freeze(r)})}const le=e=>{throw new T(`plugin store ${e}`)};function Lt(e,n){if(e===null||typeof e!="object"||Array.isArray(e))return le("record requires an object");const r=e;return Object.keys(r).length!==n.length||n.some(c=>!Object.hasOwn(r,c))?le("record fields differ from its schema"):r}const Tt=e=>typeof e=="string"&&/^[0-9a-f]{64}$/u.test(e),de=Z.$defs.PluginModuleStoreRecordV1.properties.schema.const,Ot=Z.$defs.PluginModuleStoreRecordV1.required,_t=Z.$defs.PluginModuleStoreRecordV1.properties.installedAtMs.maximum;function Te(e){const n=Lt(e,Ot);if(n.schema!==de||!Tt(n.generationId)||typeof n.installedAtMs!="number"||!Number.isSafeInteger(n.installedAtMs)||n.installedAtMs<0||n.installedAtMs>_t)return le("store record is invalid");const r=Le({schema:Ee,generationId:n.generationId,modules:[n.entry]});return Object.freeze({schema:de,generationId:n.generationId,entry:r.modules[0],installedAtMs:n.installedAtMs})}function kt(e,n,r){return Te({schema:de,generationId:e,entry:n,installedAtMs:r})}class Oe extends Error{name="PluginModuleStoreQuotaError"}function V(e){const n=`${e}${R.storeRoot}`;return Object.freeze({recordPrefix:`${n}/record/`,manifestPrefix:`${n}/manifest/`,blobPrefix:`${n}/blob/`,record:(r,c)=>`${n}/record/${r}/${c}`,manifest:r=>`${n}/manifest/${r}`,blob:r=>`${n}/blob/${r}`})}function ce(e,n,r){return`${R.serveRoute}/${e}/${n}/${r.split("/").map(encodeURIComponent).join("/")}`}async function _e(e){return e===void 0?null:new Uint8Array(await e.arrayBuffer())}async function Y(e,n){const r=V(n),c=[];for(const o of await e.keys())if(o.url.startsWith(r.recordPrefix))try{const u=Te(JSON.parse(new TextDecoder("utf-8",{fatal:!0}).decode(await _e(await e.match(o.url)))));if(o.url!==r.record(u.generationId,u.entry.bundleSha256))throw new Error("record key differs from its content");c.push(u)}catch{await e.delete(o.url)}return c}async function H(e,n,r){const c=V(n),o=await _e(await e.match(c.manifest(r.entry.bundleSha256)));if(o===null||await ee(o)!==r.entry.bundleSha256)return null;let u;try{u=ae(o,te(r.entry))}catch{return null}const f=[];for(const w of u.files)await e.match(c.blob(w.sha256))===void 0&&f.push(w);return Object.freeze({bundle:u,missing:Object.freeze(f)})}async function ue(e,n,r){return await e.match(V(n).blob(r))!==void 0}async function me(e,n,r,c){try{await e.put(n,new Response(r,{headers:{"content-type":c,"content-length":String(r.byteLength)}}))}catch(o){throw o instanceof Error&&(o.name==="QuotaExceededError"||/quota/iu.test(o.message))?new Oe(`the plugin module store is full: ${o.message}`):o}}async function Mt(e,n,r,c){if(!await we(r,c))throw new Error(`plugin module file ${r.path} differs from its manifest`);await me(e,V(n).blob(r.sha256),c,"application/octet-stream")}async function $t(e,n,r,c){const o=V(n);if(await ee(c)!==r.entry.bundleSha256)throw new Error("plugin module manifest differs from its content address");const u=ae(c,te(r.entry));for(const f of u.files)if(!await ue(e,n,f.sha256))throw new Error(`plugin module file ${f.path} is not stored`);await me(e,o.manifest(r.entry.bundleSha256),c,"application/json"),await me(e,o.record(r.generationId,r.entry.bundleSha256),new TextEncoder().encode(JSON.stringify(r)),"application/json")}async function Rt(e,n,r,c){const o=V(n),u=[],f=[],w=[],S=[];for(const b of await Y(e,n))b.generationId!==r&&await c(b)?(await e.delete(o.record(b.generationId,b.entry.bundleSha256)),u.push(o.record(b.generationId,b.entry.bundleSha256))):S.push(b);const x=new Set(S.map(b=>o.manifest(b.entry.bundleSha256))),A=new Set;for(const b of S){const N=await H(e,n,b);for(const k of N?.bundle.files??[])A.add(o.blob(k.sha256))}for(const b of await e.keys())b.url.startsWith(o.manifestPrefix)&&!x.has(b.url)?(await e.delete(b.url),f.push(b.url)):b.url.startsWith(o.blobPrefix)&&!A.has(b.url)&&(await e.delete(b.url),w.push(b.url));return Object.freeze({records:Object.freeze(u),manifests:Object.freeze(f),blobs:Object.freeze(w)})}const Nt="/_semio/hub",fe="/trusted-catalog/plugin-modules",Vt=4*1024*1024,Ut=1e4;async function ke(e,n,r){const c=Number(e.headers.get("content-length")??"0");if(c>n)throw new T(`trusted plugin module response declares ${c} bytes against ${n}`);const o=e.body?.getReader();if(!o)return new Uint8Array(await e.arrayBuffer());const u=[];let f=0;for(;;){const{done:x,value:A}=await o.read();if(x)break;if(f+=A.byteLength,f>n)throw await o.cancel(),new T(`trusted plugin module response exceeds ${n} bytes`);u.push(A),r(A.byteLength)}const w=new Uint8Array(f);let S=0;for(const x of u)w.set(x,S),S+=x.byteLength;return w}class pe extends T{}async function ge(e,n,r,c=()=>{}){let o;try{o=await fetch(e,{signal:r})}catch(u){throw r.throwIfAborted(),new pe(`trusted plugin module ${e} failed before any answer: ${u instanceof Error?u.message:String(u)}`)}if(!o.ok){await o.body?.cancel();const u=`trusted plugin module ${e} answered HTTP ${o.status}`;throw C.transientStatuses.includes(o.status)?new pe(u):new T(u)}return ke(o,n,c)}function jt(e,n){const r=Math.min(C.backoffMaxMs,C.backoffInitialMs*2**(e-1));return new Promise((c,o)=>{n.throwIfAborted();const u=setTimeout(()=>{n.removeEventListener("abort",f),c()},r),f=()=>{clearTimeout(u),o(n.reason)};n.addEventListener("abort",f,{once:!0})})}async function ye(e,n,r=()=>{}){for(let c=1;;c+=1)try{return await e()}catch(o){if(!(o instanceof pe)||c>=C.maxAttempts)throw o;r(c+1,C.maxAttempts),await jt(c,n)}}function Ct(e,n,r){return`${e}${fe}/${n}/${r.split("/").map(encodeURIComponent).join("/")}`}function Bt(e){const n=e.now??(()=>Date.now()),r=new Set;let c=null;const o=()=>e.caches.open(R.name),u=()=>(c??=(async()=>{await e.serviceWorker.register(e.storeWorkerUrl,{type:"module",scope:"/"}),await e.serviceWorker.ready,!e.serviceWorker.controller&&await new Promise((m,g)=>{const y=setTimeout(()=>g(new Error("the plugin module store's service worker did not take control")),Ut);e.serviceWorker.addEventListener("controllerchange",()=>{clearTimeout(y),m()},{once:!0})})})(),c),f=m=>{r.has(m)||(r.add(m),e.locks.request(`${R.lockPrefix}${m}`,{mode:"shared"},()=>new Promise(()=>{})))},w=async(m,g)=>{await e.locks.request(R.storeLock,{mode:"exclusive"},()=>Rt(m,e.origin,g,y=>e.locks.request(`${R.lockPrefix}${y.entry.bundleSha256}`,{mode:"exclusive",ifAvailable:!0},t=>t!==null)))},S=async m=>{const g=await ye(()=>ge(`${e.hubMount}${fe}`,Vt,m),m);return Le(JSON.parse(new TextDecoder("utf-8",{fatal:!0}).decode(g)))},x=m=>(f(m.entry.bundleSha256),{moduleUrl:ce(m.generationId,m.entry.bundleSha256,m.entry.entry),rebuiltAt:n()}),A=async(m,g)=>{const y=await ye(()=>ge(`${e.hubMount}${fe}/${m.bundleSha256}`,ie,g),g);if(y.byteLength!==m.bundleByteLength||await ee(y)!==m.bundleSha256)throw new T("trusted plugin module manifest differs from its content address");const t=ae(y,te(m));if(t.entry!==m.entry)throw new T("trusted plugin module entry differs from its index");return{manifestBytes:y,bundle:t}},b=async(m,g,y,t)=>{const s=[];for(const a of y.files)await ue(m,e.origin,a.sha256)||s.push(a);const i=s.reduce((a,h)=>a+h.byteLength,0);let l=0;t.onProgress?.({completedBytes:l,totalBytes:i});const d=[];for(const a of s){t.signal.throwIfAborted();let h;const p=l,I=await ye(()=>(l=p,ge(Ct(e.hubMount,g.bundleSha256,a.path),Math.min(a.byteLength,Pe),t.signal,v=>{l+=v,t.onProgress?.({completedBytes:l,totalBytes:i,...h===void 0?{}:{retry:h}})})),t.signal,(v,P)=>{l=p,h={attempt:v,of:P},t.onProgress?.({completedBytes:l,totalBytes:i,retry:h})});if(h!==void 0&&t.onProgress?.({completedBytes:l,totalBytes:i}),!await we(a,I))throw new T(`trusted plugin module file ${a.path} differs from its manifest`);d.push([a,I])}return d},N=async(m,g,y,t,s,i)=>{i.throwIfAborted();const l=kt(g,y,n());try{await e.locks.request(R.storeLock,{mode:"exclusive"},async()=>{for(const[d,a]of s)await ue(m,e.origin,d.sha256)||await Mt(m,e.origin,d,a);await $t(m,e.origin,l,t)})}catch(d){throw d instanceof Oe&&e.onNotice({kind:"quota-exceeded",pluginId:y.pluginId}),d}return await e.persist?.().catch(()=>!1),l},k=async(m,g,y,t)=>{const{manifestBytes:s,bundle:i}=await A(y,t.signal);return N(m,g,y,s,await b(m,y,i,t),t.signal)},z=(m,g)=>async y=>{let t;try{t=await fetch(`${m}${y.path.split("/").map(encodeURIComponent).join("/")}`,{signal:g,cache:"no-store"})}catch{return g.throwIfAborted(),null}if(!t.ok)return await t.body?.cancel(),null;try{return await ke(t,y.byteLength,()=>{})}catch{return g.throwIfAborted(),null}},W=async(m,g,y)=>{const t=(await Y(m,e.origin)).find(i=>i.generationId===g&&i.entry.bundleSha256===y.bundleSha256),s=t?await H(m,e.origin,t):null;return{record:t,complete:t!==void 0&&s!==null&&s.missing.length===0}},U=async()=>Y(await o(),e.origin),M=async m=>{try{return await S(m)}catch{return m.throwIfAborted(),null}},J=(m,g)=>m.filter(y=>y.entry.pluginId===g).sort((y,t)=>t.installedAtMs-y.installedAtMs)[0];return{id:"hub",ready:u,async list(){const m=await M(new AbortController().signal);return(m?.modules.map(y=>({generationId:m.generationId,entry:y}))??(await U()).map(y=>({generationId:y.generationId,entry:y.entry}))).map(({generationId:y,entry:t})=>({pluginId:t.pluginId,moduleUrl:ce(y,t.bundleSha256,t.entry),dependencies:t.dependencies.map(s=>({pluginId:s}))}))},async ownerOfDialect(m){return((await M(new AbortController().signal))?.modules??(await U()).map(t=>t.entry)).find(t=>t.dialectArtifactKinds.includes(m))?.pluginId},catalog:M,async installProgram(m,g,y,t){try{await u()}catch(d){throw new F("hub",g.pluginId,d instanceof Error?d.message:String(d))}const s=await o(),i=await W(s,m,g);let l="store";if(!i.complete){const{manifestBytes:d,bundle:a}=await A(g,t.signal),h=y===null?null:Be(y,a.entry),p=a.files.reduce((P,$)=>P+$.byteLength,0);let I=0;const v=await ze({bundle:a,storedComplete:!1,readLocal:h===null?null:z(h,t.signal),signal:t.signal,onVerified:P=>{I+=P,t.onProgress?.({completedBytes:I,totalBytes:p})}});i.record&&e.onNotice({kind:"reinstalling",pluginId:g.pluginId}),l=v.source,await N(s,m,g,d,v.source==="local"?v.files:await b(s,g,a,t),t.signal)}return await w(s,m),f(g.bundleSha256),Object.freeze({programId:We(g.pluginId,g.bundleSha256),pluginId:g.pluginId,generationId:m,bundleSha256:g.bundleSha256,moduleUrl:ce(m,g.bundleSha256,g.entry),source:l})},async acquireModule(m,g,y){try{await u()}catch(p){throw new F("hub",m,p instanceof Error?p.message:String(p))}const t=await o(),s=await Y(t,e.origin),i=await M(y.signal);if(i===null){const p=J(s,m),I=p?await H(t,e.origin,p):null;if(p&&I&&I.missing.length===0)return x(p);throw new F("hub",m,"the hub index is unreachable and this device holds no complete copy")}const l=i.modules.find(p=>p.pluginId===m);if(!l)throw new F("hub",m,`generation ${i.generationId} carries no plugin module for it`);const d=s.find(p=>p.generationId===i.generationId&&p.entry.bundleSha256===l.bundleSha256),a=d?await H(t,e.origin,d):null;if(d&&a&&a.missing.length===0)return await w(t,i.generationId),x(d);d&&e.onNotice({kind:"reinstalling",pluginId:m});const h=await k(t,i.generationId,l,y);return await w(t,i.generationId),x(h)},subscribe(){return()=>{}}}}const zt="/r/9069a1f237f0/assets/DaqYJQXh.js",Wt="transaction.already-applied",Kt=4,Me=[500,1e3,2e3,4e3],X="local";function Ft(e,n){return n.filter(r=>r.slot===e.slot).length===1?e.slot:`${e.slot}:${e.childId}`}function Gt(e,n){return n.length===0||e===null||typeof e!="object"?e:Object.fromEntries([...Object.entries(e),...n.flatMap(r=>Object.entries(r.value!==null&&typeof r.value=="object"?r.value:{}).map(([c,o])=>[`${Ft(r,n)}/${c}`,o]))])}async function $e(e,n){if(n.length===0)return e;const r=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(n)));return`${e}:${Array.from(new Uint8Array(r,0,8),c=>c.toString(16).padStart(2,"0")).join("")}`}async function qt(e,n){const r=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(`${e}\0${n}`));return`artifact-${Array.from(new Uint8Array(r,0,16),c=>c.toString(16).padStart(2,"0")).join("")}`}const Yt=["transaction.unknown-mutation","transaction.member-rejected"];function Ht(e){const n=async t=>(await Promise.all(t.map(async i=>{const l=await e.identity(i).catch(()=>null);return l===null?null:{instance:i,...l}}))).filter(i=>i!==null),r=(t,s)=>`${t??X}\0${s}`,c=async(t,s)=>{const i=(await n(e.instances())).filter(l=>l.documentId===s&&(t===void 0||l.instance.spaceId===t));return i.find(l=>l.instance.writable)??i[0]},o=new Map,u=new Map,f=new Map,w=new Map,S=(t,s)=>{u.delete(t),s.unwatch?.(),w.set(t,e.release(s.instance).catch(()=>{}).finally(()=>w.delete(t)))},x=()=>{let t=[...u.values()].filter(s=>!s.shared).length;for(const[s,i]of u)if(!(i.unsaved||f.has(s)))if(i.shared)e.unsent(i.instance)?i.unwatch??=e.subscribe(i.instance,()=>{e.unsent(i.instance)||x()}):S(s,i);else{if(t<=Kt)continue;t-=1,S(s,i)}},A=(t,s)=>{const i=r(t,s);f.set(i,(f.get(i)??0)+1);const l=u.get(i);l!==void 0&&(u.delete(i),u.set(i,l));let d=!1;return()=>{if(d)return;d=!0;const a=f.get(i)-1;a>0?f.set(i,a):f.delete(i),x()}},b=async(t,s)=>{for(let i=0;;i++){const l=await e.openShared(t,s);if(l!=="offline"||i>=Me.length)return l;await e.pause(Me[i],s),s.throwIfAborted()}},N=(t,s,i)=>{const l=new AbortController,d={waiting:0,controller:l,result:Promise.resolve("")};return d.result=i(l.signal).then(async a=>{if(typeof a=="string")return a;u.set(t,{instance:a,unsaved:!1,shared:s});const h=(await n([a]))[0]??(s?"session":"closed");return f.has(t)||x(),h}).finally(()=>o.delete(t)),o.set(t,d),d},k=async(t,s,i,l)=>{const d=r(t,s);await w.get(d);const a=await c(t,s);if(a!==void 0)return a;const h=t!==void 0&&t!==X;if(h?i===void 0:!e.closed().some(P=>P.documentId===s))return"closed";await l.opening(),l.signal.throwIfAborted();const p=o.get(d)??N(d,h,P=>h?b({spaceId:t,artifactId:s,kind:i},P):e.open(s));p.waiting+=1;let I;const v=new Promise((P,$)=>{I=()=>$(l.signal.reason)});l.signal.addEventListener("abort",I,{once:!0});try{return await Promise.race([p.result,v])}finally{l.signal.removeEventListener("abort",I),p.waiting-=1,p.waiting===0&&l.signal.aborted&&p.controller.abort()}},z=async(t,s)=>$e(s,await e.children(t)),W=async(t,s)=>{if(t.pin!=="live")return{artifact:t,revision:s.revision,content:await e.content(s.instance,t.pin.checkpoint)};const i=await e.children(s.instance);return{artifact:t,revision:await $e(s.revision,i),content:Gt(await e.content(s.instance,void 0),i)}};let U=Promise.resolve();const M=(t,s)=>({mutationId:t.mutationId,artifactId:t.artifactId,code:Yt.includes(s)?"invalid":"conflict",reason:s}),J=async(t,s)=>{if(s.mutation!==void 0)return[[s.mutationId,{...s.inputs,mutation:s.mutation}]];const i=Object.keys(s.inputs);if(i.length===0)return[];const l=(await e.describe(t)).initial??[],d=i.find(a=>!l.some(h=>h.name===a));return d!==void 0?`unknown-input:${d}`:l.filter(a=>i.includes(a.name)).map(a=>[`${s.mutationId}/${a.name}`,{mutation:a.mutation,[a.argument]:s.inputs[a.name]}])},m=async(t,s)=>{const{mutationId:i}=t,l=await qt("local",i);if(await c(X,l)!==void 0||e.closed().some(p=>p.documentId===l))return{mutationId:i,artifactId:l,duplicate:!0};const a=await e.spawn(t.kind,t.name??t.kind);if(typeof a=="string")return{mutationId:i,code:"unavailable",reason:a};let h=!1;try{const p=await e.claim(a,l);if(p!==null)return{mutationId:i,code:"unavailable",reason:p};const I=await J(a,t);if(typeof I=="string")return{mutationId:i,code:"invalid",reason:I};for(const[P,$]of I){const L=await e.apply(a,P,$);if(L!==null)return M(t,L)}s.throwIfAborted(),await e.keep(a,s),h=!0;const v=await e.identity(a);return v===null?{mutationId:i,code:"unavailable",reason:"create"}:{mutationId:i,artifactId:l,revision:await z(a,v.revision),duplicate:!1}}finally{h||await e.discard(a)}},g=async(t,s)=>{const{mutationId:i,artifactId:l}=t;if(t.mutation===void 0)return{mutationId:i,artifactId:l,code:"invalid"};const d=A(t.spaceId,l);try{const a=await k(t.spaceId,l,t.kind,s);if(typeof a=="string")return{mutationId:i,artifactId:l,code:"unavailable",reason:a};if(!a.instance.writable)return{mutationId:i,artifactId:l,code:"missing-right"};const h=await e.apply(a.instance,i,{...t.inputs,mutation:t.mutation});if(h!==null&&h!==Wt)return M(t,h);const p=u.get(r(t.spaceId,l));(h===null||p?.unsaved)&&(p!==void 0&&(p.unsaved=!0),await e.publish(a.instance,s.signal),p!==void 0&&(p.unsaved=!1));const I=await z(a.instance,(await e.identity(a.instance))?.revision??a.revision);return{mutationId:i,artifactId:l,revision:I,duplicate:h!==null}}finally{d()}};return{describe:async(t,s)=>{const i=async(a,h,p)=>({kind:h,title:p,...await e.describe(a)});if(t.artifact!==void 0){const{spaceId:a,artifactId:h,kind:p}=t.artifact,I=A(a,h);try{const v=await k(a,h,p,s);if(typeof v=="string")throw new ne("unavailable",v);return await i(v.instance,v.instance.kind,v.instance.name)}finally{I()}}const l=e.instances().find(a=>a.kind===t.kind&&a.writable);if(l!==void 0)return i(l,t.kind,e.title(t.kind));const d=await e.spawn(t.kind,e.title(t.kind));if(typeof d=="string")throw new ne("unavailable",d);try{return await i(d,t.kind,e.title(t.kind))}finally{await e.discard(d)}},kinds:async()=>e.creatable(),async list(t){const i=[...(await n(e.instances().filter(d=>t===void 0||d.spaceId===t))).map(({instance:d,documentId:a})=>({...d,documentId:a})),...e.closed().filter(d=>t===void 0||d.spaceId===t)],l=new Set;return i.filter(d=>!l.has(d.documentId)&&l.add(d.documentId)!==void 0).map(d=>({artifact:{$schema:"artifact",spaceId:d.spaceId,artifactId:d.documentId,kind:d.kind,pin:"live"},name:d.name,writable:d.writable}))},async read(t,s,i){const l=A(t.spaceId,t.artifactId);let d,a;try{const L=await k(t.spaceId,t.artifactId,t.kind,i);if(typeof L=="string")throw new ne("unavailable",L);d=L,a=await W(t,d)}catch(L){throw l(),L}if(s===null||t.pin!=="live")return l(),{snapshot:a,stop(){}};let h=a.revision,p=!1,I=!1,v=!1;const P=async()=>{if(I){v=!0;return}I=!0;do{v=!1;const L=await e.identity(d.instance).catch(()=>null);if(p||L===null||L.documentId!==d.documentId)continue;const K=await W(t,{...d,revision:L.revision}).catch(()=>null);p||K===null||K.revision===h||(h=K.revision,s(K))}while(v&&!p);I=!1},$=e.subscribe(d.instance,()=>{P()});return P(),{snapshot:a,stop(){p=!0,$(),l()}}},mayWrite:async t=>{if(t.op==="create")return!0;const s=await c(t.spaceId,t.artifactId);return s!==void 0?s.instance.writable:t.spaceId!==void 0&&t.spaceId!==X?e.mayShare(t.spaceId):e.closed().find(i=>i.documentId===t.artifactId)?.writable!==!1},write(t,s){const i=U.then(async()=>{const l=[],d=t.filter(a=>a.op==="update").map(a=>A(a.spaceId,a.artifactId));try{for(const a of t){if(s.signal.aborted)break;const h=await(a.op==="create"?m(a,s.signal):g(a,s)).catch(()=>s.signal.aborted?null:{mutationId:a.mutationId,artifactId:a.artifactId,code:"unavailable"});if(h===null)break;l.push(h),await s.progress(l.length,t.length)}return l}finally{for(const a of d)a()}});return U=i.catch(()=>{}),i}}}const Xt=Object.freeze({surface:()=>j(()=>import("./BDB6jTO7.js"),[]),flow:async()=>{const[e,n]=await Promise.all([j(()=>import("./BnpwVPXg.js").then(r=>r._),[]),j(()=>import("./BnpwVPXg.js").then(r=>r._),[])]);return{core:e,browser:n}},editor:()=>j(()=>import("./h4RUNV6s.js"),[]),nodeGraph:()=>j(()=>import("./CKPmqqGB.js").then(e=>e.f),[])}),Jt=Ye(Ge),Re=Object.freeze({knows:e=>e in oe,keyOf:e=>oe[e.mutation],dataClassOf:nt}),Ne=Qe,Qt=Object.freeze({admit:Ce,catalogOf:je}),Zt=Object.freeze({hubPluginSource:({onNotice:e})=>typeof navigator<"u"&&"serviceWorker"in navigator&&typeof caches<"u"&&"locks"in navigator?Bt({hubMount:Nt,storeWorkerUrl:zt,origin:globalThis.location.origin,onNotice:e,caches,locks:navigator.locks,serviceWorker:navigator.serviceWorker,persist:()=>navigator.storage?.persist?.()??Promise.resolve(!1)}):null}),en=Object.freeze({permitsDocumentWrite:e=>He(Jt,[e],"document.write")});function tn(e={}){return Object.freeze({...e,catalogAdmission:Qt,pluginDistribution:Zt,documentAccess:en,artifactAccess:Ht,preferenceVocabulary:Re,operationRevealDelay:Ne,wasmBindings:Xt})}export{Ne as OPERATION_REVEAL_DELAY_BOUNDS_V1,Re as UI_PREFERENCE_VOCABULARY_V1,tn as createFrameworkOsHostPortsV1};
