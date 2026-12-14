(() => {
  const {isTikTok, httpUrl, isTikTokMediaUrl, siteMediaKey} = globalThis.VideoLocatorMedia;
  const {readItem, postId} = globalThis.VideoLocatorTikTokData;
  if (!isTikTok(location.hostname) || globalThis.videoLocatorTikTokFeedReady) return;
  globalThis.videoLocatorTikTokFeedReady = true;
  const catalog = new Map();
  const requestEvent = "video-locator:resolve-tiktok-catalog";
  const responseEvent = "video-locator:resolved-tiktok-catalog";
  const feedPath = /^\/api\/(?:(?:recommend|preload|following|post)\/item_list|item\/detail)\/?$/;
  const nativeParse = JSON.parse;

  function isFeedResponse(value) {
    try {
      const url = new URL(value, location.href);
      return url.origin === location.origin && feedPath.test(url.pathname);
    } catch {
      return false;
    }
  }

  function remember(data) {
    const list = data?.itemList || data?.item_list || data?.data?.itemList;
    const detail = data?.itemInfo?.itemStruct || data?.data?.itemInfo?.itemStruct;
    const items = Array.isArray(list) ? list.slice(0, 80) : [detail];
    for (const item of items) {
      const record = readItem(item);
      if (!record) continue;
      const previous = catalog.get(record.id);
      const variants = new Map(record.variants.map(variant => [variant.url, variant]));
      for (const variant of previous?.variants || []) {
        if (!variants.has(variant.url)) variants.set(variant.url, variant);
      }
      catalog.delete(record.id);
      catalog.set(record.id, {...record, title: record.title || previous?.title, cover: record.cover || previous?.cover,
        duration: record.duration || previous?.duration, variants: [...variants.values()].slice(0, 32)});
      if (catalog.size > 160) catalog.delete(catalog.keys().next().value);
    }
  }

  function rememberText(text) {
    if (typeof text !== "string" || text.length > 6_000_000) return;
    try { remember(nativeParse(text)); } catch { /* Ignore non-JSON responses. */ }
  }

  for (const [method, consume] of [["json", remember], ["text", rememberText]]) {
    const native = Response.prototype[method];
    Response.prototype[method] = function (...args) {
      const result = Reflect.apply(native, this, args);
      if (isFeedResponse(this.url)) result.then(consume).catch(() => {});
      return result;
    };
  }

  const watched = new WeakSet();
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    const result = Reflect.apply(open, this, [method, url, ...args]);
    if (isFeedResponse(url)) watched.add(this);
    else watched.delete(this);
    return result;
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (watched.has(this)) this.addEventListener("load", function () {
      if (!isFeedResponse(this.responseURL)) return;
      try {
        if (this.responseType === "json") remember(this.response);
        else if (!this.responseType || this.responseType === "text") rememberText(this.responseText);
      } catch {
        // Leave the page's own request and response handling intact.
      }
    }, {once: true});
    return Reflect.apply(send, this, args);
  };

  document.addEventListener(requestEvent, event => {
    if (typeof event.detail !== "string" || event.detail.length > 800_000) return;
    try {
      const {visible, urls} = nativeParse(event.detail);
      if (!Array.isArray(visible) || !Array.isArray(urls)) return;
      const byUrl = new Map(urls.slice(0, 96).map((value, index) => [httpUrl(value), index]));
      const byObject = new Map();
      for (const url of byUrl.keys()) {
        const key = siteMediaKey(url);
        if (!key || !isTikTokMediaUrl(url)) continue;
        if (!byObject.has(key)) byObject.set(key, []);
        byObject.get(key).push(byUrl.get(url));
      }
      const ids = new Set(visible.slice(0, 16).map(postId).filter(Boolean));
      const labels = new Map();
      for (const record of catalog.values()) {
        for (const variant of record.variants) {
          const indexes = byObject.get(siteMediaKey(variant.url)) || [];
          for (const index of [...indexes, byUrl.get(variant.url)]) {
            if (!Number.isInteger(index)) continue;
            if (labels.has(index) && labels.get(index)?.id !== record.id) labels.set(index, null);
            else labels.set(index, {id: record.id, title: record.title});
          }
        }
      }
      const matches = [...labels].filter(([, record]) => record);
      for (const [, record] of matches) ids.add(record.id);
      const answers = [["titles", matches]];
      let budget = 700_000;
      for (const id of ids) {
        const record = catalog.get(id);
        if (!record) continue;
        const entry = {...record, variants: []};
        for (const variant of record.variants) {
          budget -= variant.url.length + 180;
          if (budget < 0) break;
          entry.variants.push(variant);
        }
        answers.push([id, entry]);
      }
      document.dispatchEvent(new CustomEvent(responseEvent, {detail: JSON.stringify(answers)}));
    } catch {
      // The scanner can still use the visible cards if the catalog is unavailable.
    }
  });
})();
