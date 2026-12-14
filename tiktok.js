(() => {
  const media = globalThis.VideoLocatorMedia;
  const version = "1.13.1";
  if (!media.isTikTok(location.hostname) || globalThis.VideoLocatorTikTok?.version === version) return;

  const playerScope = 'article, [data-e2e="recommend-list-item-container"], [data-e2e="feed-video"], [data-e2e="browse-video"]';
  const titleSelector = '[data-e2e="video-desc"], [data-e2e="browse-video-desc"], [data-e2e="feed-video-desc"], [data-e2e="video-description"]';
  const {readItem, postId: validId, label} = globalThis.VideoLocatorTikTokData;
  const feedCard = '[data-e2e="feed-video"]';
  const wrapperId = /^xgwrapper-\d+-(\d{12,22})$/;
  const scriptCache = new WeakMap();
  const lookups = new Map();
  let pending;

  function postId(url) {
    return media.isTikTok(url.hostname)
      ? url.pathname.match(/^\/@[^/]+\/video\/(\d{12,22})(?:\/|$)/)?.[1] : undefined;
  }

  function shadowRoot(element) {
    if (element?.shadowRoot) return element.shadowRoot;
    return element instanceof HTMLElement ? chrome.dom?.openOrClosedShadowRoot(element) : null;
  }

  function listVideos() {
    const roots = [document];
    const videos = [];
    let remaining = 20_000;
    for (const root of roots) {
      for (const video of root.querySelectorAll('video:not([data-video-locator-preview])')) {
        videos.push(video);
        if (videos.length === 150) return videos;
      }
      if (remaining < 1) continue;
      for (const node of root.querySelectorAll('*')) {
        const shadow = shadowRoot(node);
        if (shadow) roots.push(shadow);
        if (--remaining === 0) break;
      }
    }
    return videos;
  }

  function pageData(scriptId) {
    const script = document.getElementById(scriptId);
    if (!script) return null;
    const text = script.textContent;
    const cached = scriptCache.get(script);
    if (cached?.text === text) return cached.data;
    let data = null;
    if (text.length < 4_000_000) {
      try { data = JSON.parse(text); } catch { /* Hydration may still be in progress. */ }
    }
    scriptCache.set(script, {text, data});
    return data;
  }

  function detailRecord(data, id) {
    const record = readItem(data?.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct);
    return record?.id === id ? record : null;
  }

  function metadata(id) {
    if (!id) return null;
    const fetched = lookups.get(id);
    if (fetched?.record && fetched.until > Date.now()) return fetched.record;
    const detail = detailRecord(pageData("__UNIVERSAL_DATA_FOR_REHYDRATION__"), id);
    const legacy = detail || readItem(pageData("SIGI_STATE")?.ItemModule?.[id]);
    return legacy?.id === id ? legacy : null;
  }

  function hasFile(record) {
    return record?.variants?.some(item => media.classify(item.url, item.type || "", true)?.kind === "file");
  }

  function watchPath(player) {
    const current = new URL(location.href);
    if (postId(current) === player.id) return current.pathname;
    if (player.postPath) return player.postPath;
    const layer = document.querySelector('[data-e2e="anchoring-description-layer"]');
    const profile = media.httpUrl(layer?.querySelector('a[href^="/@"]')?.href);
    const handle = profile && new URL(profile).pathname.match(/^\/@[A-Za-z0-9_.]{1,32}\/?$/)?.[0];
    return handle && handle.replace(/\/$/, "") + "/video/" + player.id;
  }

  async function readPost(url, id, signal) {
    const response = await fetch(url, {signal, credentials: "same-origin", redirect: "error"});
    if (!response.ok || new URL(response.url).origin !== location.origin) return null;
    const html = await response.text();
    if (html.length > 8_000_000) return null;
    const json = html.match(/<script\b(?=[^>]*\sid\s*=\s*["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'])[^>]*>([\s\S]*?)<\/script\s*>/i)?.[1];
    return json ? detailRecord(JSON.parse(json), id) : null;
  }

  function checkPost(player) {
    if (!validId(player.id) || player.protectedMedia || player.resource?.kind === "file" || hasFile(player)) return undefined;
    const path = watchPath(player);
    if (!path) return undefined;
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || postId(url) !== player.id) return undefined;
    const id = player.id;
    const previous = lookups.get(id);
    if (previous?.until > Date.now()) return previous.state;
    if (pending) {
      pending.controller.abort();
      lookups.delete(pending.id);
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const job = {id, controller};
    pending = job;
    lookups.delete(id);
    lookups.set(id, {state: "checking", until: Date.now() + 6000});
    if (lookups.size > media.resourceLimit) lookups.delete(lookups.keys().next().value);
    readPost(url.href, id, signal).catch(() => null).then(record => {
      if (pending !== job) return;
      pending = null;
      const found = hasFile(record);
      lookups.set(id, {record: found ? record : null, state: found ? "ready" : "unavailable",
        until: Date.now() + (found ? 180_000 : 45_000)});
    });
    return "checking";
  }

  function details(video, parent) {
    let id;
    let title = label(video.getAttribute("title"));
    let cover;
    let postPath;
    for (let node = parent(video), depth = 0; node && depth < 12; node = parent(node), depth++) {
      if (node.matches('main, body, html, [role="main"]')) break;
      id ||= node.id.match(wrapperId)?.[1] || validId(node.getAttribute("data-video-id")) || validId(node.getAttribute("data-item-id"));
      if (node.matches(feedCard)) {
        const poster = node.querySelector("picture img[alt]");
        cover ||= poster;
      }
      const titles = node.querySelectorAll(titleSelector);
      if (titles.length > 1) break;
      if (!title && titles.length === 1) title = label(titles[0].textContent);
      if (!postPath && node.matches(playerScope)) {
        const links = new Map();
        for (const anchor of Array.from(node.querySelectorAll('a[href*="/video/"]')).slice(0, 12)) {
          const safe = media.httpUrl(anchor.href);
          if (!safe) continue;
          const url = new URL(safe);
          const linkedId = postId(url);
          if (linkedId && url.origin === location.origin) links.set(linkedId, url.pathname);
        }
        if (!id && links.size === 1) id = links.keys().next().value;
        postPath = links.get(id);
      }
      if (id && title) break;
    }
    const visibleDescription = id && id === postId(new URL(location.href))
      ? document.querySelector('[data-e2e="anchoring-description-layer"] [data-e2e="video-desc"]') : null;
    title ||= label(visibleDescription?.textContent) || label(cover?.alt) || metadata(id)?.title || "";
    return {id, postPath, label: title, poster: media.httpUrl(cover?.currentSrc || cover?.src),
      title: title || (id ? "TikTok 视频 " + id : "TikTok 视频")};
  }

  function renderSurface(video, closest) {
    const wrapper = closest(video, '[id^="xgwrapper-"]');
    if (!wrapper || !wrapperId.test(wrapper.id)) return null;
    const card = closest(wrapper, feedCard);
    if (!card) return null;
    // TikTok's upscaler paints this surface while the HTML video continues decoding below it.
    const canvases = card.querySelectorAll("tt-vod-sr-wrap canvas");
    return canvases.length === 1 ? canvases[0] : null;
  }

  globalThis.VideoLocatorTikTok = {version, details, shadowRoot, listVideos, playerScope, metadata, renderSurface, checkPost,
    pageId: () => postId(new URL(location.href))};
})();
