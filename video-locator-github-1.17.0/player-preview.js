(() => {
  const {isVideoSite, isSiteMediaUrl, isAudioOnlyVideo} = globalThis.VideoLocatorMedia;
  const dialog = document.getElementById("video-preview-dialog");
  const title = document.getElementById("video-preview-title");
  const stage = document.getElementById("video-preview-stage");
  const canvas = document.getElementById("video-preview-frames");
  const status = document.getElementById("video-preview-status");
  const controls = document.getElementById("video-preview-controls");
  const toggle = document.getElementById("video-preview-toggle");
  const seek = document.getElementById("video-preview-seek");
  const time = document.getElementById("video-preview-time");
  const audio = document.getElementById("video-preview-audio");
  const volume = document.getElementById("video-preview-volume");
  let active;
  let onClose;

  function fitFrame(width, height) {
    dialog.classList.toggle("portrait", !!(width && height && height > width));
    stage.style.aspectRatio = width && height && width >= height ? width + " / " + height : "";
  }

  function releaseVideo(session) {
    const video = session.video;
    session.video = null;
    if (!video) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  }

  function close() {
    if (!active) return;
    const session = active;
    active = null;
    clearTimeout(session.timer);
    releaseVideo(session);
    session.port?.disconnect();
    canvas.hidden = true;
    controls.hidden = true;
    onClose?.();
  }

  function setStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function clock(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    const part = value => String(value).padStart(2, "0");
    const mins = part(Math.floor(total / 60) % 60);
    const secs = part(total % 60);
    return total >= 3600 ? Math.floor(total / 3600) + ":" + mins + ":" + secs : mins + ":" + secs;
  }

  function updateControls(message) {
    if (!message.controls) return;
    controls.hidden = false;
    toggle.textContent = message.paused ? "播放" : "暂停";
    audio.textContent = message.muted ? "开启声音" : "静音";
    audio.setAttribute("aria-pressed", String(message.muted));
    if (!volume.matches(":active")) volume.value = message.volume;
    seek.disabled = !(message.duration > 0);
    seek.max = message.duration;
    if (!seek.matches(":active")) seek.value = message.time;
    time.textContent = clock(message.time) + (message.duration > 0 ? " / " + clock(message.duration) : "");
  }

  async function drawFrame(session, src) {
    session.latest = src;
    if (session.decoding) return;
    session.decoding = true;
    while (active === session && session.port && session.latest) {
      const image = new Image();
      image.src = session.latest;
      session.latest = null;
      try {
        await image.decode();
        if (active !== session || !session.port) break;
        fitFrame(image.naturalWidth, image.naturalHeight);
        if (canvas.width !== image.naturalWidth) canvas.width = image.naturalWidth;
        if (canvas.height !== image.naturalHeight) canvas.height = image.naturalHeight;
        canvas.getContext("2d", {alpha: false}).drawImage(image, 0, 0);
        canvas.hidden = false;
        setStatus("");
      } catch {
        // A later decoded frame can still be displayed.
      }
    }
    session.decoding = false;
  }

  function fail(session) {
    if (active !== session) return;
    const port = session.port;
    session.port = null;
    clearTimeout(session.timer);
    port?.disconnect();
    releaseVideo(session);
    canvas.hidden = true;
    controls.hidden = true;
    setStatus("暂时无法播放，可刷新网页后重试。");
  }

  function playFromPage(session) {
    const {tab, frameId, playerKey, width, height, sourceUrl, urls} = session;
    const hostname = new URL(tab.url).hostname;
    const allowed = urls.filter(url => isSiteMediaUrl(url, hostname) && !session.audioUrls.has(url));
    if (!isVideoSite(hostname) || (!allowed.length && !session.borrowOnly)) {
      fail(session);
      return;
    }
    releaseVideo(session);
    try {
      const port = chrome.tabs.connect(tab.id, {name: "video-locator-preview-v1151", frameId});
      session.port = port;
      session.timer = setTimeout(() => fail(session), 10_000);
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (session.port === port) fail(session);
      });
      port.onMessage.addListener(message => {
        if (active !== session || session.port !== port) return;
        if (message.type === "audio") globalThis.VideoLocatorHover.reportAudio(message.url);
        if (message.type === "failed") fail(session);
        if (message.type === "state") updateControls(message);
        if (message.type === "frame" && typeof message.src === "string" && message.src.length < 800_000
            && message.src.startsWith("data:image/jpeg;base64,")) {
          clearTimeout(session.timer);
          void drawFrame(session, message.src);
        }
      });
      port.postMessage({type: "start", mode: "player", urls: allowed, playerKey, width, height, sourceUrl});
    } catch {
      fail(session);
    }
  }

  async function playNative(session) {
    const video = session.video;
    const initial = session.urls.includes(video.src) ? video.src : null;
    const urls = initial ? [initial, ...session.urls.filter(url => url !== initial)] : session.urls;
    for (const url of urls) {
      if (active !== session) return;
      try {
        if (video.src !== url) video.src = url;
        const timeout = new Promise((_, reject) => {
          session.timer = setTimeout(() => reject(Error("Preview timed out")), 3200);
        });
        await Promise.race([video.play(), timeout]);
        if (active !== session || session.video !== video) return;
        if (isAudioOnlyVideo(video)) {
          session.audioUrls.add(url);
          globalThis.VideoLocatorHover.reportAudio(url);
        }
        if (!video.videoWidth || !video.videoHeight) continue;
        setStatus("");
        video.addEventListener("error", () => {
          if (active === session && session.video === video) {
            setStatus("正在尝试从网页播放…");
            playFromPage(session);
          }
        }, {once: true});
        return;
      } catch {
        // Try another address for the same rendition.
      } finally {
        clearTimeout(session.timer);
      }
    }
    if (active === session) playFromPage(session);
  }

  function open(preview, buffered) {
    if (!dialog.open && active) close();
    if (active) return;
    const session = {...preview, audioUrls: new Set()};
    active = session;
    title.textContent = session.title;
    title.title = session.title;
    setStatus("正在加载视频…");
    fitFrame(session.width, session.height);
    dialog.showModal();
    if (!session.urls.length) {
      playFromPage(session);
      return;
    }
    const video = buffered || document.createElement("video");
    session.video = video;
    video.className = "player-media";
    video.controls = true;
    video.muted = true;
    video.playsInline = true;
    video.loop = false;
    video.hidden = false;
    video.setAttribute("aria-label", session.title);
    if (session.poster) video.poster = session.poster;
    const resize = () => {
      if (active === session && session.video === video && video.videoWidth) fitFrame(video.videoWidth, video.videoHeight);
    };
    video.addEventListener("resize", resize);
    video.addEventListener("loadedmetadata", resize);
    resize();
    stage.prepend(video);
    void playNative(session);
  }

  function send(action, value) {
    try {
      active?.port?.postMessage({type: "command", action, value});
    } catch {
      if (active) fail(active);
    }
  }

  document.getElementById("video-preview-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", close);
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  window.addEventListener("pagehide", close);
  toggle.addEventListener("click", () => send("toggle"));
  seek.addEventListener("change", () => send("seek", seek.valueAsNumber));
  audio.addEventListener("click", () => send("mute"));
  volume.addEventListener("input", () => send("volume", volume.valueAsNumber));
  globalThis.VideoLocatorPlayer = {open, isOpen: () => Boolean(active), onClose: callback => { onClose = callback; }};
})();
