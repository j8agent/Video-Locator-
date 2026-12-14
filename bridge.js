(() => {
  if (globalThis.videoLocatorSourceBridgeReady) return;
  globalThis.videoLocatorSourceBridgeReady = true;
  const requestEvent = "video-locator:resolve-source";
  const responseEvent = "video-locator:resolved-source";
  const payloads = new WeakMap();
  const objectSources = new Map();
  const bufferOwners = new WeakMap();
  const appended = new WeakMap();

  function rememberPayload(value, url, type) {
    if (value && typeof value === "object" && /^https?:\/\//.test(url) && url.length <= 8192
        && !/^(?:audio|image|text)\//i.test(type)) {
      payloads.set(value, {url, type});
    }
  }

  function watchPromise(promise, observer) {
    promise.then(observer).catch(() => {});
    return promise;
  }

  function wrapMethod(target, method, observer) {
    const descriptor = target && Object.getOwnPropertyDescriptor(target, method);
    if (!descriptor?.configurable || typeof descriptor.value !== "function") return;
    Object.defineProperty(target, method, {
      ...descriptor,
      value: function (...args) {
        const result = Reflect.apply(descriptor.value, this, args);
        try {
          observer.call(this, result, args);
        } catch {
          // Keep the site's native API result even if it cannot be observed.
        }
        return result;
      },
    });
  }

  for (const method of ["arrayBuffer", "bytes", "blob"]) {
    wrapMethod(Response.prototype, method, function (promise) {
      const url = this.url;
      const type = this.headers.get("content-type") || "";
      watchPromise(promise, value => {
        rememberPayload(value, url, type);
        if (ArrayBuffer.isView(value)) rememberPayload(value.buffer, url, type);
      });
    });
  }

  for (const method of ["arrayBuffer", "bytes", "slice"]) {
    wrapMethod(Blob.prototype, method, function (result) {
      const origin = payloads.get(this);
      if (!origin) return;
      const remember = value => {
        rememberPayload(value, origin.url, origin.type);
        if (ArrayBuffer.isView(value)) rememberPayload(value.buffer, origin.url, origin.type);
      };
      if (method === "slice") remember(result);
      else watchPromise(result, remember);
    });
  }

  const xhr = XMLHttpRequest.prototype;
  const response = Object.getOwnPropertyDescriptor(xhr, "response");
  if (response?.configurable) {
    Object.defineProperty(xhr, "response", {
      ...response,
      get() {
        const value = response.get.call(this);
        try {
          if (this.responseType === "arraybuffer" || this.responseType === "blob") {
            rememberPayload(value, this.responseURL, this.getResponseHeader("content-type") || "");
          }
        } catch {
          // Observe only responses the page has permission to read.
        }
        return value;
      },
    });
  }

  const mediaSource = globalThis.MediaSource;
  wrapMethod(URL, "createObjectURL", (url, [object]) => {
    const payload = payloads.get(object);
    if (!payload && !(mediaSource && object instanceof mediaSource)) return;
    if (objectSources.size >= 128) objectSources.delete(objectSources.keys().next().value);
    objectSources.set(url, payload ? {payload, at: performance.now()} : {mediaSource: object});
  });

  wrapMethod(mediaSource?.prototype, "addSourceBuffer", function (buffer, [type]) {
    if (typeof type === "string" && /^video\//i.test(type)) bufferOwners.set(buffer, this);
  });

  wrapMethod(globalThis.SourceBuffer?.prototype, "appendBuffer", function (_, [data]) {
    const owner = bufferOwners.get(this);
    const payload = payloads.get(data) || (ArrayBuffer.isView(data) && payloads.get(data.buffer));
    if (owner && payload) appended.set(owner, {payload, at: performance.now()});
  });

  document.addEventListener(requestEvent, event => {
    if (typeof event.detail !== "string" || event.detail.length > 24_000) return;
    try {
      const urls = JSON.parse(event.detail);
      if (!Array.isArray(urls)) return;
      const bindings = [];
      for (const url of urls.slice(0, 32)) {
        const source = objectSources.get(url);
        if (!source) continue;
        const latest = source.payload ? source : appended.get(source.mediaSource);
        if (latest) bindings.push([url, {...latest.payload, at: latest.at}]);
      }
      document.dispatchEvent(new CustomEvent(responseEvent, {detail: JSON.stringify(bindings)}));
    } catch {
      // The bridge can be ignored when the source is not observable.
    }
  });
})();
