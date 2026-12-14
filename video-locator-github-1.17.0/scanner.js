(() => {
  const version = "1.17.0";
  if (globalThis.videoLocatorScanVersion === version) return;
  globalThis.videoLocatorScanVersion = version;
  const {httpUrl, isDouyin, isSiteMediaUrl, classify, audioOnly, isAudioOnlyVideo} = globalThis.VideoLocatorMedia;
  const douyin = isDouyin(location.hostname);
  const tiktok = globalThis.VideoLocatorTikTok;
  const identity = new WeakMap();
  const playback = new WeakMap();
  const previews = new WeakMap();
  let previewPlayers = new Map();
  let nextId = 0;

  const feedSelector = '[data-e2e="feed-active-video"]';
  const modalSelector = '[data-e2e="modal-video-container"], [role="dialog"]';
  const itemSelector = '[data-e2e-vid], [data-e2e="feed-active-video"], [data-e2e="feed-video"], [data-e2e="modal-video-container"]';
  const playerSelector = ".douyin-player-video-container, .douyin-player, .xgplayer, .xg-video-container";

  function parent(element) {
    return element.assignedSlot || element.parentElement || element.getRootNode().host;
  }

  function contains(ancestor, element) {
    for (let node = element; node; node = parent(node)) {
      if (node === ancestor) return true;
    }
    return false;
  }

  function closest(element, selector) {
    for (let node = element; node; node = parent(node)) {
      if (node.matches(selector)) return node;
    }
    return null;
  }

  function clip(rect, boundary, horizontal = true, vertical = true) {
    if (horizontal) {
      rect.left = Math.max(rect.left, boundary.left);
      rect.right = Math.min(rect.right, boundary.right);
    }
    if (vertical) {
      rect.top = Math.max(rect.top, boundary.top);
      rect.bottom = Math.min(rect.bottom, boundary.bottom);
    }
    return rect;
  }

  function area(rect) {
    return Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
  }

  function visibleBox(element) {
    const view = element.ownerDocument.defaultView;
    const bounds = element.getBoundingClientRect();
    const rect = clip({
      left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom,
    }, {left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight});
    for (let node = element; node && area(rect); node = parent(node)) {
      const style = view.getComputedStyle(node);
      if (style.display === "none" || style.visibility !== "visible"
          || Number(style.opacity) < 0.05 || style.contentVisibility === "hidden") return null;
      if (node === element) continue;
      const horizontal = /^(hidden|clip|scroll|auto)$/.test(style.overflowX);
      const vertical = /^(hidden|clip|scroll|auto)$/.test(style.overflowY);
      if (horizontal || vertical) clip(rect, node.getBoundingClientRect(), horizontal, vertical);
    }
    return area(rect) ? rect : null;
  }

  function exposure(element, scope, box) {
    const doc = element.ownerDocument;
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    const points = [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.25, 0.7], [0.75, 0.7]];
    return points.filter(([x, y]) => {
      const left = box.left + width * x;
      const topEdge = box.top + height * y;
      let top = doc.elementFromPoint(left, topEdge);
      for (let depth = 0; tiktok && top && top !== element && depth < 12; depth++) {
        const inner = tiktok.shadowRoot(top)?.elementFromPoint(left, topEdge);
        if (!inner || inner === top || !contains(top, inner)) break;
        top = inner;
      }
      if (!top) return false;
      if (contains(element, top) || contains(top, element)) return true;
      if (!scope || !contains(scope, top)) return false;
      const coveringPlayer = closest(top, playerSelector);
      return !coveringPlayer || contains(coveringPlayer, element);
    }).length / points.length;
  }

  function frameExposure(view) {
    let fraction = 1;
    for (let depth = 0; view !== view.top && depth < 12; depth += 1) {
      const frame = view.frameElement;
      if (!frame) return 0;
      const box = visibleBox(frame);
      if (!box) return 0;
      fraction *= exposure(frame, null, box) * area(box) / Math.max(1, area(frame.getBoundingClientRect()));
      view = frame.ownerDocument.defaultView;
    }
    return view === view.top ? fraction : 0;
  }

  function measure(video, frameVisibility) {
    if (document.pictureInPictureElement === video) return {priority: 4, prominence: 1, visible: true};
    const cinema = tiktok?.renderSurface(video, closest);
    const canvasBox = frameVisibility && cinema && visibleBox(cinema);
    const surface = canvasBox && area(canvasBox) >= 900 ? cinema : video;
    const box = surface === cinema ? canvasBox : frameVisibility && visibleBox(video);
    if (!box || area(box) < 900) return {priority: 0, prominence: 0, visible: false};
    const scope = tiktok && closest(surface, tiktok.playerScope) || closest(video, playerSelector) || parent(video);
    const visibleFraction = exposure(surface, scope, box) * frameVisibility;
    const prominence = area(box) * visibleFraction / Math.max(1, innerWidth * innerHeight);
    let priority = 0;
    if (document.fullscreenElement && contains(document.fullscreenElement, video)) priority = 3;
    else if (douyin && video.closest(modalSelector)) priority = 2;
    else if (douyin && video.closest(feedSelector)) priority = 1;
    return {priority, prominence, visible: visibleFraction > 0 && area(box) * visibleFraction >= 900};
  }

  function titleFor(video) {
    if (tiktok) return tiktok.details(video, parent);
    if (!douyin) return {title: video.getAttribute("title")?.trim() || document.title.trim() || "网页视频"};
    const root = video.closest(itemSelector) || video.closest(modalSelector);
    const pageId = location.pathname.match(/^\/video\/(\d+)/)?.[1];
    const modalId = new URL(location.href).searchParams.get("modal_id")?.match(/^\d+$/)?.[0];
    const anchors = root ? Array.from(root.querySelectorAll('a[href*="/video/"]')) : [];
    const links = anchors.map(anchor => {
      const safe = httpUrl(anchor.href);
      if (!safe) return null;
      const url = new URL(safe);
      const id = isDouyin(url.hostname) && url.pathname.match(/^\/video\/(\d+)/)?.[1];
      return id ? {id, anchor} : null;
    }).filter(Boolean);
    const cardId = root?.getAttribute("data-e2e-vid")?.match(/^\d{12,22}$/)?.[0];
    const localId = cardId || (new Set(links.map(link => link.id)).size === 1 ? links[0].id : null);
    const id = video.closest(modalSelector) ? modalId || localId : localId || pageId;
    const description = root?.querySelector('[data-e2e="video-desc"]')?.textContent
      || root?.querySelector('[data-e2e="video-description"]')?.textContent
      || links.find(link => link.id === id)?.anchor.getAttribute("title")
      || (pageId && pageId === id ? document.title.replace(/\s*[-–｜|]\s*抖音\s*$/, "") : "");
    const label = description?.replace(/\s+/g, " ").trim().slice(0, 4096);
    return {id, label, title: label || (id ? "抖音视频 " + id : "抖音视频")};
  }

  function attributes(video) {
    const {id, title, label, poster, postPath} = titleFor(video);
    const item = id || (tiktok && label) || null;
    const src = video.currentSrc || "";
    const signature = src + "|" + (item || "");
    const previous = identity.get(video);
    let record = previous;
    if (!previous || previous.signature !== signature) {
      // A recycled player can keep the same blob URL when its feed item changes.
      const sameSource = previous?.src === src;
      const changedItem = sameSource && previous.lastItem && item && previous.lastItem !== item;
      const earliestBinding = changedItem ? performance.now() : (sameSource ? previous.earliestBinding : 0);
      record = {lastItem: item || (sameSource ? previous.lastItem : null), signature, src, earliestBinding,
        firstSeen: performance.timeOrigin + performance.now(), key: ++nextId};
      identity.set(video, record);
    }
    return {title: title.slice(0, 4096), label: douyin || tiktok ? label : title, id, poster, postPath, ...record};
  }

  function sample(video, state) {
    const now = performance.now();
    const previous = playback.get(video);
    const canPlay = !video.paused && !video.ended && !video.seeking && video.readyState >= 2;
    const time = video.currentTime;
    let advance = time - (previous?.time ?? time);
    if (advance < 0 && video.loop && Number.isFinite(video.duration)) advance += video.duration;
    const duration = (now - (previous?.at ?? now)) / 1000;
    const same = previous?.key === state.key;
    const moving = canPlay && same && previous.canPlay && duration < 3
      && advance > 0.005 && advance < duration * Math.max(1, Math.abs(video.playbackRate)) * 1.8 + 0.10;
    playback.set(video, {canPlay, time, at: now, key: state.key});
    if (!video.currentSrc && !video.srcObject) return "未就绪";
    if (video.ended) return "已结束";
    if (video.paused) return video.readyState >= 1 ? "已暂停" : "未就绪";
    return moving ? "正在播放" : "缓冲中";
  }

  function bridgeQuery(request, response, payload) {
    if (!douyin && !tiktok) return new Map();
    let bindings = new Map();
    const onResponse = event => {
      if (typeof event.detail !== "string" || event.detail.length > 850_000) return;
      try {
        bindings = new Map(JSON.parse(event.detail));
      } catch {
        // Use the player's other signals when there is no valid binding.
      }
    };
    document.addEventListener(response, onResponse);
    try {
      document.dispatchEvent(new CustomEvent(request, {detail: JSON.stringify(payload)}));
    } finally {
      document.removeEventListener(response, onResponse);
    }
    return bindings;
  }

  function listVideos() {
    if (tiktok) return tiktok.listVideos();
    return Array.from(document.querySelectorAll("video:not([data-video-locator-preview])")).slice(0, 150);
  }

  globalThis.videoLocatorFindPreviewPlayer = key => {
    const video = previewPlayers.get(key);
    return video?.isConnected && attributes(video).key === key ? video : null;
  };

  function currentPreview(video, key) {
    const existing = previews.get(video);
    if (existing?.key === key) return existing.src;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    let src = null;
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(176 / video.videoWidth, 100 / video.videoHeight, 1);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      src = canvas.toDataURL("image/jpeg", 0.72);
    } catch {
      // Some video sources cannot be drawn onto a canvas.
    }
    previews.set(video, {key, src});
    return src;
  }

  globalThis.videoLocatorSnapshot = async (networkUrls = []) => {
    const initial = listVideos();
    for (const video of initial) sample(video, attributes(video));
    await new Promise(resolve => setTimeout(resolve, 260));
    const videos = tiktok && initial.length ? initial.filter(video => video.isConnected) : listVideos();
    const bindings = bridgeQuery("video-locator:resolve-source", "video-locator:resolved-source",
      videos.map(video => video.currentSrc).filter(src => src.startsWith("blob:")));
    const frameVisibility = frameExposure(window);
    const resources = [];
    const audioUrls = new Set();
    const candidates = new Map();
    const players = videos.map(video => {
      const attrs = attributes(video);
      candidates.set(attrs.key, video);
      const state = sample(video, attrs);
      const protectedMedia = Boolean(video.mediaKeys);
      const currentUrl = httpUrl(attrs.src);
      const candidate = bindings.get(attrs.src);
      const bound = candidate && candidate.at >= attrs.earliestBinding ? candidate : null;
      const url = protectedMedia ? null : currentUrl || httpUrl(bound?.url);
      const evidence = currentUrl ? "player" : "buffer";
      const elementSource = Array.from(video.querySelectorAll("source")).find(source => httpUrl(source.src) === url);
      const type = currentUrl ? elementSource?.type || "" : (typeof bound?.type === "string" ? bound.type : "");
      const pureAudio = isAudioOnlyVideo(video) || (url && audioOnly(url, type));
      if (pureAudio && url) audioUrls.add(url);
      const match = pureAudio ? null : classify(url, type, true);
      const presentation = {poster: httpUrl(video.poster) || attrs.poster, duration: Number.isFinite(video.duration) ? video.duration : null};
      const resource = match && {...match, ...presentation, url, evidence, title: attrs.label, workId: attrs.id,
        firstSeen: bound && !currentUrl ? performance.timeOrigin + bound.at : attrs.firstSeen};
      if (resource && match.kind !== "segment") resources.push(resource);
      if (!protectedMedia && !attrs.src) {
        for (const source of video.querySelectorAll("source[src]")) {
          const alternative = classify(source.src, source.type, true);
          if (alternative && alternative.kind !== "segment") {
            resources.push({...alternative, ...presentation, url: source.src, evidence: "source", title: attrs.label,
              workId: attrs.id, firstSeen: attrs.firstSeen});
          }
        }
        const source = httpUrl(video.getAttribute("src") ? video.src : null);
        const alternative = classify(source, "", true);
        if (alternative && alternative.kind !== "segment") {
          resources.push({...alternative, ...presentation, url: source, evidence: "source", title: attrs.label,
            workId: attrs.id, firstSeen: attrs.firstSeen});
        }
      }
      return {
        ...measure(video, frameVisibility), title: attrs.title, state, key: attrs.key, pureAudio,
        width: video.videoWidth, height: video.videoHeight,
        ...presentation, resource, protectedMedia, id: attrs.id, label: attrs.label, postPath: attrs.postPath,
      };
    });
    previewPlayers = candidates;
    for (const entry of performance.getEntriesByType("resource").slice(-250)) {
      if (!["video", "fetch", "xmlhttprequest", "other"].includes(entry.initiatorType)) continue;
      const media = entry.responseStatus >= 400 ? null : classify(entry.name);
      if (media && media.kind !== "segment") {
        resources.push({...media, url: entry.name, evidence: "performance", updated: performance.timeOrigin + entry.startTime});
      }
    }
    const titles = [];
    const works = [];
    const active = globalThis.VideoLocatorMedia.selectPlayer(players);
    if (tiktok && active && !active.protectedMedia) active.id ||= tiktok.pageId();
    if (douyin || tiktok) {
      const allowedUrl = url => isSiteMediaUrl(url, location.hostname);
      const visible = [...new Set(players.filter(player => (player.visible || tiktok) && !player.protectedMedia)
        .map(player => player.id).filter(Boolean))].slice(0, tiktok ? 16 : 8);
      const urls = [...new Set([...networkUrls, ...resources.slice(-96).map(item => item.url)]
        .map(httpUrl).filter(allowedUrl))].slice(0, 96);
      const site = tiktok ? "tiktok" : "douyin";
      const metadata = bridgeQuery("video-locator:resolve-" + site + "-catalog",
        "video-locator:resolved-" + site + "-catalog", {visible, urls});
      if (tiktok) {
        for (const id of visible) {
          const local = tiktok.metadata(id);
          if (!local) continue;
          const feed = metadata.get(id);
          const variants = new Map((Array.isArray(feed?.variants) ? feed.variants : []).filter(Boolean).map(variant => [variant.url, variant]));
          for (const variant of local.variants) variants.set(variant.url, variant);
          metadata.set(id, {...feed, ...local, title: local.title || feed?.title, cover: local.cover || feed?.cover,
            duration: local.duration || feed?.duration, variants: [...variants.values()]});
        }
      }
      for (const [id, match] of metadata) {
        if (!/^\d{12,22}$/.test(id) || !match) continue;
        works.push({
          id, cover: httpUrl(match.cover), duration: Number(match.duration) > 0 ? Number(match.duration) : null,
          variants: Array.isArray(match.variants) ? match.variants.filter(item => item && allowedUrl(item.url)) : [],
        });
      }
      for (const player of players) {
        const match = player.id && metadata.get(player.id);
        if (!match) continue;
        if (!player.label && typeof match.title === "string" && match.title.trim()) {
          player.title = match.title.trim().slice(0, 4096);
        }
        if (Array.isArray(match.variants)) {
          player.variants = match.variants.filter(item => item && allowedUrl(item.url));
        }
      }
      const labels = metadata.get("titles");
      if (Array.isArray(labels)) {
        for (const [index, match] of labels) {
          if (!Number.isInteger(index) || !urls[index] || !/^\d{12,22}$/.test(match?.id)) continue;
          const title = typeof match.title === "string" ? match.title.trim().slice(0, 4096) : "";
          titles.push({url: urls[index], id: match.id, title});
        }
      }
    }
    if (tiktok && active) active.linkState = tiktok.checkPost(active);
    if (active && !active.protectedMedia && !active.poster && !works.find(work => work.id === active.id)?.cover) {
      active.poster = currentPreview(videos[players.indexOf(active)], active.key);
    }
    return {players, resources, titles, works, audioUrls: [...audioUrls]};
  };
})();
