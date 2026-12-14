(() => {
  const {httpUrl, isDouyin, isDouyinMediaUrl, douyinMediaKey} = globalThis.VideoLocatorMedia;
  if (!isDouyin(location.hostname) || globalThis.videoLocatorDouyinCatalogReady) return;
  globalThis.videoLocatorDouyinCatalogReady = true;
  const videos = new Map();
  const watched = new WeakMap();
  const inspectedCards = new WeakMap();
  const inspectedLists = new WeakMap();
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  const nativeParse = JSON.parse;
  let hydration;

  function videoId(value) {
    return typeof value === "string" && /^\d{12,22}$/.test(value) ? value : null;
  }

  function mediaUrl(value) {
    const url = httpUrl(typeof value === "string" && value.startsWith("//") ? "https:" + value : value);
    return isDouyinMediaUrl(url) ? url : null;
  }

  function videoTitle(...values) {
    for (const value of values) {
      if (typeof value !== "string") continue;
      const title = value.replace(/\s+/g, " ").trim();
      if (title) return title.slice(0, 4096);
    }
    return "";
  }

  function addressUrls(node, depth = 0) {
    if (!node || depth > 5) return [];
    if (typeof node === "string") return [node];
    if (Array.isArray(node)) return node.slice(0, 6).flatMap(item => addressUrls(item, depth + 1));
    const address = node.src || node.url_list || node.urlList || node.urls || node.main_url || node.mainUrl || node.url;
    return addressUrls(address, depth + 1);
  }

  function declaredType(node, format) {
    const type = node?.mimeType || node?.mime_type || node?.type;
    if (typeof type === "string" && /^video\/[\w.-]+$/.test(type)) return type;
    const container = node?.vtype || node?.format || format;
    return typeof container === "string" && /^(mp4|webm)$/i.test(container) ? "video/" + container.toLowerCase() : "";
  }

  function collect(urls, node, group, ratio = {}) {
    if (Array.isArray(node)) {
      for (const variant of node.slice(0, 12)) collect(urls, variant, group, ratio);
      return;
    }
    const width = Number(node?.width || ratio.width || 0);
    const height = Number(node?.height || ratio.height || 0);
    const type = declaredType(node, ratio.vtype || ratio.format);
    const bytes = Number(node?.data_size || node?.dataSize || node?.size || ratio.data_size || ratio.size || 0);
    for (const value of addressUrls(node)) {
      const url = mediaUrl(value);
      if (url && !urls.has(url)) urls.set(url, {url, key: douyinMediaKey(url), width, height, type, group, bytes});
    }
  }

  function rememberItem(item) {
    const id = videoId(item.aweme_id ?? item.awemeId ?? item.awemeID ?? item.aweme?.id);
    const video = item.video || item.videoInfo;
    if (!id || !video || typeof video !== "object") return;
    const urls = new Map();
    collect(urls, video.play_addr || video.playAddr, "default", video);
    collect(urls, video.play_addr_h264 || video.playAddrH264, "default", video);
    collect(urls, video.play_addr_h265 || video.playAddrH265, "variant", video);
    const variants = video.bit_rate || video.bitRate || video.bitrateList || video.bitRateList;
    if (Array.isArray(variants)) {
      for (const variant of variants.slice(0, 25)) {
        if (variant) collect(urls, variant.play_addr || variant.playAddr, "variant", variant);
      }
    }
    collect(urls, item.download, "download");
    const covers = [video.cover, video.origin_cover, video.originCover, video.coverUrl, video.dynamic_cover,
      item.cover, item.coverUrl];
    const cover = covers.flatMap(value => addressUrls(value)).map(value => {
      const url = httpUrl(value.startsWith("//") ? "https:" + value : value);
      return url?.startsWith("https:") ? url : null;
    }).find(Boolean);
    const duration = Number(video.duration || item.duration) / 1000;
    remember(id, videoTitle(item.itemTitle, item.desc, item.caption), urls, {cover, duration});
  }

  function remember(id, title, urls, metadata = {}) {
    const old = videos.get(id);
    if (!old && !title && !urls.size) return;
    for (const entry of old?.variants || []) {
      if (!urls.has(entry.url)) urls.set(entry.url, entry);
    }
    videos.delete(id);
    videos.set(id, {
      title: title || old?.title || "",
      cover: metadata.cover || old?.cover,
      duration: metadata.duration > 0 ? metadata.duration : old?.duration,
      variants: [...urls.values()].slice(0, 40),
    });
    if (videos.size > 220) videos.delete(videos.keys().next().value);
  }

  function inspect(root, limit) {
    const queue = [root];
    const seen = new WeakSet();
    for (let index = 0; index < queue.length && index < limit; index += 1) {
      const item = queue[index];
      if (!item || typeof item !== "object" || seen.has(item)) continue;
      seen.add(item);
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null && !Array.isArray(item)) continue;
      if (!Array.isArray(item)) rememberItem(item);
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
        if (queue.length >= limit * 2) break;
        if (["children", "_owner", "_store", "ref", "props"].includes(key)) continue;
        if (descriptor.value && typeof descriptor.value === "object") queue.push(descriptor.value);
      }
    }
  }

  function inspectText(text, encoded = false) {
    if (typeof text !== "string" || !text || text.length > 12_000_000) return;
    if (!text.includes("aweme_id") && !text.includes("awemeId")) return;
    try {
      inspect(nativeParse(encoded && text.trim().startsWith("%") ? decodeURIComponent(text.trim()) : text), 7000);
    } catch {
      // Restrict this path to valid JSON.
    }
  }

  function feedRequest(value) {
    try {
      const url = new URL(value, location.origin);
      return url.origin === location.origin && /^\/aweme\/v\d+\/web\//.test(url.pathname);
    } catch {
      return false;
    }
  }

  const response = globalThis.Response?.prototype;
  for (const [method, consume] of [["json", data => inspect(data, 7000)], ["text", inspectText]]) {
    const native = response?.[method];
    if (typeof native !== "function") continue;
    response[method] = function (...args) {
      const result = Reflect.apply(native, this, args);
      if (feedRequest(this.url)) result.then(consume).catch(() => {});
      return result;
    };
  }

  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    const result = Reflect.apply(nativeOpen, this, [method, url, ...args]);
    watched.set(this, feedRequest(url));
    return result;
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (watched.get(this)) this.addEventListener("load", function () {
      try {
        if (this.responseType === "json") inspect(this.response, 7000);
        else if (!this.responseType || this.responseType === "text") inspectText(this.responseText);
      } catch {
        // The request still belongs to the original page.
      }
    }, {once: true});
    return Reflect.apply(nativeSend, this, args);
  };

  function inspectCard(card, id) {
    const active = new Map();
    const prior = inspectedCards.get(card);
    const now = performance.now();
    const readMetadata = prior?.id !== id || now - prior.time >= 4000;
    if (readMetadata) inspectedCards.set(card, {id, time: now});
    const titleNode = card.querySelector('[data-e2e="video-desc"], [data-e2e="video-description"]');
    for (const element of [card, card.querySelector("video"), card.querySelector("[data-xgplayerid]:not(video)")]) {
      if (!element) continue;
      const key = Object.keys(element).find(key => key.startsWith("__reactFiber$"));
      for (let fiber = key && element[key], depth = 0; fiber && depth < 10; fiber = fiber.return, depth += 1) {
        try {
          const props = fiber.memoizedProps;
          const definition = props?.value?.player?.curDefinition;
          if (videoId(definition?.vid) === id) {
            collect(active, definition, "definition", definition);
            collect(active, definition._mainURL, "definition", definition);
            collect(active, definition._backupURL, "definition", definition);
          }
          if (!readMetadata || !props) continue;
          if (props.item && typeof props.item === "object") rememberItem(props.item);
          const feed = props.swiper?.data;
          if (Array.isArray(feed)) {
            const previous = inspectedLists.get(feed);
            if (previous?.length !== feed.length || now - previous.time >= 4000) {
              inspectedLists.set(feed, {length: feed.length, time: now});
              for (const item of feed.slice(-60)) {
                if (item && typeof item === "object") rememberItem(item);
              }
            }
          }
          if (!videos.get(id)?.variants.length) inspect(props, 220);
        } catch {
          // Some React builds do not expose these objects on the element.
        }
      }
    }
    // Preserve verified URLs after the feed recycles this card.
    const known = videos.get(id);
    if (active.size || (!known?.title && titleNode)) {
      const loaded = new Map([...active].map(([url, variant]) => [url, {...variant, group: "variant"}]));
      remember(id, known?.title || videoTitle(titleNode?.textContent), loaded);
    }
    return active;
  }

  function titlesFor(urls) {
    const requests = urls.slice(0, 96).map(mediaUrl);
    const exact = new Map(requests.filter(Boolean).map(url => [url, new Set()]));
    const objects = new Map(requests.map(douyinMediaKey).filter(Boolean).map(key => [key, new Set()]));
    for (const [id, record] of videos) {
      for (const variant of record.variants) {
        exact.get(variant.url)?.add(id);
        if (variant.key) objects.get(variant.key)?.add(id);
      }
    }
    const answers = [];
    for (const [index, url] of requests.entries()) {
      if (!url) continue;
      let matches = exact.get(url);
      if (!matches.size) matches = objects.get(douyinMediaKey(url));
      if (matches?.size !== 1) continue;
      const [id] = matches;
      const title = videos.get(id).title;
      answers.push([index, {id, title}]);
    }
    return answers;
  }

  document.addEventListener("video-locator:resolve-douyin-catalog", event => {
    if (typeof event.detail !== "string" || event.detail.length > 800_000) return;
    try {
      const {visible, urls} = nativeParse(event.detail);
      if (!Array.isArray(visible) || !Array.isArray(urls)) return;
      const ids = new Set(visible.slice(0, 12).filter(videoId));
      const nextHydration = document.getElementById("RENDER_DATA") || document.getElementById("__NEXT_DATA__");
      if (nextHydration && nextHydration !== hydration) {
        hydration = nextHydration;
        inspectText(hydration.textContent, true);
      }
      const cards = new Map();
      for (const card of Array.from(document.querySelectorAll("[data-e2e-vid]")).slice(0, 30)) {
        const id = videoId(card.getAttribute("data-e2e-vid"));
        if (id && !cards.has(id)) cards.set(id, card);
      }
      const definitions = new Map();
      for (const [id, card] of cards) {
        const prior = inspectedCards.get(card);
        if (ids.has(id) || prior?.id !== id || performance.now() - prior.time >= 4000) {
          definitions.set(id, inspectCard(card, id));
        }
      }
      const matches = titlesFor(urls);
      const answers = [];
      const needed = [...new Set([...ids, ...matches.map(([, match]) => match.id)])].slice(0, 40);
      let budget = 560_000;
      for (const id of needed) {
        const active = definitions.get(id) || new Map();
        const record = videos.get(id);
        const known = (record?.variants || []).filter(candidate =>
          candidate.group !== "download" && !active.has(candidate.url)
        );
        const variants = [];
        for (const variant of [...active.values(), ...known].slice(0, 24)) {
          const cost = variant.url.length + (variant.key?.length || 0) + 200;
          if (budget < cost) break;
          budget -= cost;
          variants.push(variant);
        }
        answers.push([id, {variants, title: record?.title, cover: record?.cover, duration: record?.duration}]);
      }
      answers.push(["titles", matches]);
      document.dispatchEvent(new CustomEvent("video-locator:resolved-douyin-catalog", {detail: JSON.stringify(answers)}));
    } catch {
      // No metadata is better than associating the wrong feed item.
    }
  });
})();
