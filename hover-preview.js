(() => {
  const media = globalThis.VideoLocatorMedia;
  const previews = new WeakMap();
  const prepared = new Map();
  const attempted = new Set();
  const warmLimit = 2;
  let active;
  let onRelease;
  let onAudio;
  let results;
  let warmTimer;

  function makeNativePlayer() {
    const video = document.createElement("video");
    video.className = "preview-motion";
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.hidden = true;
    return video;
  }

  function dispose(video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  }

  function releasePrepared(url) {
    const entry = prepared.get(url);
    if (!entry) return;
    prepared.delete(url);
    clearTimeout(entry.timer);
    dispose(entry.video);
  }

  function queueVisible(root = results) {
    results = root;
    clearTimeout(warmTimer);
    if (!results || active || document.hidden || globalThis.VideoLocatorPlayer?.isOpen()) return;
    warmTimer = setTimeout(prepareVisible, 150);
  }

  function prepareVisible() {
    if (active || document.hidden || globalThis.VideoLocatorPlayer?.isOpen()) return;
    const wanted = new Map();
    const viewport = results.getBoundingClientRect();
    for (const box of results.querySelectorAll("#other-list .resource-preview")) {
      const preview = previews.get(box);
      if (!preview?.preloadUrl) continue;
      const bounds = box.getBoundingClientRect();
      if (Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top) < 24) continue;
      wanted.set(preview.preloadUrl, preview.bytes);
      if (wanted.size === warmLimit) break;
    }
    for (const url of prepared.keys()) {
      if (!wanted.has(url)) releasePrepared(url);
    }
    for (const url of attempted) {
      if (!wanted.has(url)) attempted.delete(url);
    }
    for (const [url, bytes] of wanted) {
      if (prepared.has(url) || attempted.has(url)) continue;
      attempted.add(url);
      const video = makeNativePlayer();
      const entry = {video};
      prepared.set(url, entry);
      video.dataset.videoLocatorWarm = "true";
      video.preload = bytes > 0 && bytes <= 8 * 1024 * 1024 ? "auto" : "metadata";
      video.addEventListener("loadeddata", () => {
        clearTimeout(entry.timer);
        if (prepared.get(url) !== entry) return;
        if (media.isAudioOnlyVideo(video)) {
          onAudio?.(url);
          releasePrepared(url);
        } else video.preload = "metadata";
      }, {once: true});
      video.addEventListener("error", () => {
        if (prepared.get(url) === entry) releasePrepared(url);
      }, {once: true});
      entry.timer = setTimeout(() => releasePrepared(url), 2600);
      document.body.append(video);
      video.src = url;
    }
  }

  function warmVideo(session) {
    const video = prepared.get(session.preloadUrl)?.video;
    return video && session.urls.includes(video.src) ? video : null;
  }

  function takeWarmVideo(session) {
    const video = warmVideo(session);
    if (!video) return null;
    clearTimeout(prepared.get(session.preloadUrl)?.timer);
    prepared.delete(session.preloadUrl);
    delete video.dataset.videoLocatorWarm;
    return video;
  }

  function stopSite(session) {
    clearTimeout(session.directTimer);
    clearTimeout(session.siteTimer);
    session.sitePending = false;
    const port = session.port;
    session.port = null;
    if (port) port.disconnect();
  }

  function stopDirect(session, keepBuffer = false) {
    const video = session.video;
    session.video = null;
    if (!video) return;
    if (!keepBuffer || !session.preloadUrl || session.route !== "direct" || video.readyState < 2 || video.error) {
      dispose(video);
      return;
    }
    video.pause();
    video.hidden = true;
    video.preload = "metadata";
    video.dataset.videoLocatorWarm = "true";
    releasePrepared(session.preloadUrl);
    if (prepared.size >= warmLimit) releasePrepared(prepared.keys().next().value);
    prepared.set(session.preloadUrl, {video});
    document.body.append(video);
  }

  function reset() {
    if (!active) return;
    const session = active;
    const {box, timer, loadingTimer, frame, status} = session;
    active = null;
    clearTimeout(timer);
    clearTimeout(loadingTimer);
    stopSite(session);
    stopDirect(session, !document.hidden);
    frame.hidden = true;
    status.hidden = true;
    delete box.dataset.previewLoading;
    delete box.dataset.previewPlaying;
    requestAnimationFrame(() => {
      if (!active) {
        onRelease?.();
        queueVisible();
      }
    });
  }

  function showFailure(session) {
    if (active !== session || session.sitePending || !session.directFailure) return;
    clearTimeout(session.loadingTimer);
    stopDirect(session);
    session.frame.hidden = true;
    delete session.box.dataset.previewLoading;
    delete session.box.dataset.previewPlaying;
    session.status.textContent = session.directFailure === "timeout" ? "预览超时" : "暂不可播放";
    session.status.title = session.directFailure === "decode"
      ? "浏览器无法解码此视频，可试试同一作品的其他清晰度。"
      : "浏览器未能加载这段视频，可重新播放原视频以刷新资源。";
    session.status.hidden = false;
  }

  function showPlayback(session) {
    if (active !== session) return;
    clearTimeout(session.loadingTimer);
    delete session.box.dataset.previewLoading;
    session.box.dataset.previewPlaying = "true";
    session.status.hidden = true;
  }

  async function drawPreview(session, src) {
    // Keep displaying the last complete frame while the latest one decodes.
    session.pendingFrame = src;
    if (session.decoding) return;
    session.decoding = true;
    while (active === session && session.port && session.pendingFrame) {
      const image = new Image();
      image.src = session.pendingFrame;
      session.pendingFrame = null;
      try {
        await image.decode();
        if (active !== session || !session.port) break;
        const frame = session.frame;
        if (frame.width !== image.naturalWidth || frame.height !== image.naturalHeight) {
          frame.width = image.naturalWidth;
          frame.height = image.naturalHeight;
        }
        frame.getContext("2d", {alpha: false}).drawImage(image, 0, 0);
        session.route = "site";
        clearTimeout(session.directTimer);
        stopDirect(session);
        frame.hidden = false;
        showPlayback(session);
      } catch {
        // Keep the previous frame if an individual image cannot be decoded.
      }
    }
    session.decoding = false;
  }

  function fallbackFromSite(session) {
    if (active !== session || session.route === "direct") return;
    stopSite(session);
    session.route = null;
    if (session.directFailure) showFailure(session);
    else void playDirectly(session);
  }

  function playOnSite(session) {
    try {
      const {frameId} = session;
      if (active !== session || !session.sitePending) return;
      const port = chrome.tabs.connect(session.tab.id, {name: "video-locator-preview-v1151", frameId});
      session.port = port;
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (active !== session || session.port !== port) return;
        fallbackFromSite(session);
      });
      port.onMessage.addListener(message => {
        if (active !== session) return;
        if (message.type === "audio") onAudio?.(message.url);
        if (message.type === "failed") {
          fallbackFromSite(session);
          return;
        }
        if (message.type === "frame" && typeof message.src === "string"
            && message.src.length <= 300_000 && message.src.startsWith("data:image/jpeg;base64,")) {
          void drawPreview(session, message.src);
        }
      });
      port.postMessage({
        type: "start", urls: session.urls, playerKey: session.playerKey,
        width: session.width, height: session.height, sourceUrl: session.sourceUrl,
      });
    } catch {
      fallbackFromSite(session);
    }
  }

  async function playDirectly(session) {
    if (active !== session || session.route === "site" || session.video) return;
    const buffered = takeWarmVideo(session);
    const video = buffered || makeNativePlayer();
    session.video = video;
    session.box.append(video);
    let reason = "media";
    const urls = buffered ? [video.src, ...session.urls.filter(url => url !== video.src)] : session.urls;
    for (const url of urls) {
      if (active !== session || session.video !== video) return;
      let timer;
      try {
        if (video.src !== url) video.src = url;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new DOMException("Preview timed out", "TimeoutError")), 3500);
        });
        await Promise.race([video.play(), timeout]);
        if (active !== session || session.video !== video) return;
        if (media.isAudioOnlyVideo(video)) onAudio?.(url);
        if (!video.videoWidth || !video.videoHeight) continue;
        session.route = "direct";
        stopSite(session);
        session.frame.hidden = true;
        video.hidden = false;
        showPlayback(session);
        video.addEventListener("error", () => {
          if (active !== session || session.video !== video) return;
          session.directFailure = video.error?.code === MediaError.MEDIA_ERR_DECODE ? "decode" : "media";
          showFailure(session);
        }, {once: true});
        return;
      } catch (error) {
        if (error.name === "TimeoutError") reason = "timeout";
        else if (video.error?.code === MediaError.MEDIA_ERR_DECODE) reason = "decode";
      } finally {
        clearTimeout(timer);
      }
    }
    if (active !== session || session.video !== video) return;
    session.directFailure = reason;
    stopDirect(session);
    showFailure(session);
  }

  function activate(box) {
    const preview = previews.get(box);
    if (!preview || document.hidden || active?.box === box || globalThis.VideoLocatorPlayer.isOpen()) return;
    reset();
    const session = {...preview, box};
    active = session;
    function start() {
      if (active !== session || !box.isConnected) return;
      box.dataset.previewLoading = "true";
      session.loadingTimer = setTimeout(() => {
        session.status.textContent = "加载预览…";
        session.status.title = "";
        session.status.hidden = false;
      }, 250);
      const hostname = new URL(session.tab.url).hostname;
      if (session.borrowOnly || session.urls.some(url => media.isSiteMediaUrl(url, hostname))) {
        session.sitePending = true;
        if (warmVideo(session)?.readyState >= 2) {
          session.siteTimer = setTimeout(() => playOnSite(session), 240);
          void playDirectly(session);
        } else {
          session.directTimer = setTimeout(() => void playDirectly(session), 1100);
          playOnSite(session);
        }
      } else {
        void playDirectly(session);
      }
    }
    if (warmVideo(session)?.readyState >= 2 || (session.playerKey && session.sitePlaying)) start();
    else session.timer = setTimeout(start, 65);
  }

  function mount(poster, resource, candidateUrls, tab, durationText, player, title) {
    const urls = resource?.kind === "file"
      ? [...new Set([...(candidateUrls || []), resource.url].map(media.httpUrl).filter(Boolean))].slice(0, 4)
      : [];
    const borrowOnly = !urls.length && player?.state === "正在播放" && player.width > 0 && player.height > 0
      && !player.protectedMedia && media.isVideoSite(new URL(tab.url).hostname);
    if (!poster && !urls.length && !durationText && !borrowOnly) return null;
    const playable = urls.length || borrowOnly;
    const box = document.createElement(playable ? "button" : "div");
    box.className = "resource-preview";
    const width = resource?.width || player?.width;
    const height = resource?.height || player?.height;
    if (player && width && height) box.classList.toggle("portrait", height > width);
    if (poster) {
      const cover = document.createElement("img");
      cover.alt = "";
      if (player && !(width && height)) cover.addEventListener("load", () => {
        box.classList.toggle("portrait", cover.naturalHeight > cover.naturalWidth);
      }, {once: true});
      cover.referrerPolicy = "no-referrer";
      cover.addEventListener("error", () => {
        cover.remove();
        if (!urls.length && !durationText && !borrowOnly) box.remove();
      }, {once: true});
      cover.src = poster;
      box.append(cover);
    }
    if (durationText) {
      const duration = document.createElement("span");
      duration.className = "preview-duration";
      duration.textContent = durationText;
      box.append(duration);
    }
    if (playable) {
      box.type = "button";
      box.title = "点击打开播放器，悬停快速预览";
      box.setAttribute("aria-label", "播放预览 " + title);
      const frame = document.createElement("canvas");
      frame.className = "preview-motion";
      frame.setAttribute("aria-hidden", "true");
      frame.hidden = true;
      const status = document.createElement("span");
      status.className = "preview-status";
      status.hidden = true;
      const hint = document.createElement("span");
      hint.className = "preview-hint";
      hint.append(panel.icon("play"));
      hint.setAttribute("aria-hidden", "true");
      box.append(hint, frame, status);
      const source = player?.resource;
      const hostname = new URL(tab.url).hostname;
      const preloadUrl = !player && ["mp4", "m4v", "webm"].includes(resource?.ext)
        ? urls.find(url => media.isSiteMediaUrl(url, hostname)) : null;
      previews.set(box, {
        urls, tab, status, frame, title, poster, borrowOnly, frameId: player?.frameId ?? 0, playerKey: player?.key,
        width: borrowOnly ? player.width : resource?.width, height: borrowOnly ? player.height : resource?.height,
        sourceUrl: ["player", "buffer"].includes(source?.evidence) ? source.url : undefined,
        preloadUrl, bytes: resource?.bytes, sitePlaying: player?.state === "正在播放" && media.isVideoSite(hostname),
      });
      box.addEventListener("click", () => {
        const preview = previews.get(box);
        const hovered = active?.box === box && active.route === "direct" ? active.video : null;
        if (hovered) active.video = null;
        const buffered = hovered || takeWarmVideo(preview);
        globalThis.VideoLocatorPlayer.open(preview, buffered);
        reset();
      });
      box.addEventListener("pointerenter", event => {
        if (event.pointerType !== "touch") activate(box);
      });
      for (const event of ["pointerleave", "pointercancel"]) {
        box.addEventListener(event, () => {
          if (active?.box === box) reset();
        });
      }
    }
    return box;
  }

  function clearPreviews() {
    reset();
    clearTimeout(warmTimer);
    for (const url of prepared.keys()) releasePrepared(url);
    attempted.clear();
  }

  window.addEventListener("pagehide", clearPreviews);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearPreviews();
    else queueVisible();
  });
  globalThis.VideoLocatorHover = {
    mount, queueVisible, isActive: () => Boolean(active), onRelease: callback => { onRelease = callback; },
    onAudio: callback => { onAudio = callback; }, reportAudio: url => onAudio?.(url),
  };
})();
