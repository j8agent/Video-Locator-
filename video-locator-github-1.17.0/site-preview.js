(() => {
  if (globalThis.videoLocatorPreviewV1151Ready) return;
  const {httpUrl, isVideoSite, isSiteMediaUrl, isAudioOnlyVideo} = globalThis.VideoLocatorMedia;
  if (!isVideoSite(location.hostname)) return;
  globalThis.videoLocatorPreviewV1151Ready = true;
  let parkedPlayer;
  let parkTimer;

  function startPlayback(video) {
    let timeout;
    const ready = new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error("Preview timed out")), 4500);
    });
    return Promise.race([video.play(), ready]).finally(() => clearTimeout(timeout));
  }

  function dispose(video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  }

  function clearParkedPlayer() {
    clearTimeout(parkTimer);
    if (parkedPlayer) dispose(parkedPlayer);
    parkedPlayer = null;
  }

  function makePlayer() {
    const video = document.createElement("video");
    video.dataset.videoLocatorPreview = "true";
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.crossOrigin = "anonymous";
    video.preload = "metadata";
    video.setAttribute("aria-hidden", "true");
    Object.assign(video.style, {
      position: "fixed", left: "-1000px", top: "0", width: "160px", height: "100px", pointerEvents: "none",
    });
    document.documentElement.append(video);
    return video;
  }

  function findPlayingVideo(message, urls) {
    const findCurrent = () => globalThis.videoLocatorFindPreviewPlayer?.(message.playerKey);
    const match = video => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
      && !video.paused && !video.ended && !video.mediaKeys;
    if (Number.isInteger(message.playerKey)) {
      const video = findCurrent();
      if (!video || !match(video)) return null;
      const sameVersion = () => message.width && message.height
        ? video.videoWidth === message.width && video.videoHeight === message.height
        : urls.includes(httpUrl(video.currentSrc)) || urls.includes(httpUrl(message.sourceUrl));
      if (sameVersion()) {
        return {video, isSameSource: () => findCurrent() === video && sameVersion() && !video.mediaKeys};
      }
      return null;
    }
    const video = Array.from(document.querySelectorAll("video:not([data-video-locator-preview])"))
      .find(candidate => match(candidate) && urls.includes(httpUrl(candidate.currentSrc)));
    const source = video?.currentSrc;
    return video ? {video, isSameSource: () => video.isConnected && video.currentSrc === source && !video.mediaKeys} : null;
  }

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== "video-locator-preview-v1151" || port.sender?.id !== chrome.runtime.id
        || !["popup.html", "sidebar.html"].some(page => port.sender.url === chrome.runtime.getURL(page))) return;
    let disconnected = false;
    let ownedPlayer;
    let interval;
    let canPark = false;
    let interactive = false;

    function clearPlayer(keepBuffer) {
      clearInterval(interval);
      if (!ownedPlayer) return;
      const video = ownedPlayer;
      ownedPlayer = null;
      if (keepBuffer && canPark && video.readyState >= 2 && !video.error) {
        clearParkedPlayer();
        video.pause();
        parkedPlayer = video;
        parkTimer = setTimeout(clearParkedPlayer, 30_000);
      } else {
        dispose(video);
      }
    }

    function disconnect() {
      disconnected = true;
      clearPlayer(!interactive);
    }

    function notify(message) {
      if (disconnected) return;
      try {
        port.postMessage(message);
      } catch {
        disconnect();
      }
    }

    function showFrames(video, isSameSource) {
      const canvas = document.createElement("canvas");
      const scale = Math.min(720 / video.videoWidth, 520 / video.videoHeight, 1);
      canvas.width = interactive ? Math.max(1, Math.round(scale * video.videoWidth)) : 400;
      canvas.height = interactive ? Math.max(1, Math.round(scale * video.videoHeight)) : 264;
      const context = canvas.getContext("2d");
      context.imageSmoothingQuality = "high";
      let previousTime = -1;
      let lastState = -Infinity;
      function draw() {
        if (isSameSource && !isSameSource()) {
          clearInterval(interval);
          if (interactive) notify({type: "failed"});
          return;
        }
        if (interactive && performance.now() - lastState >= 200) {
          lastState = performance.now();
          notify({type: "state", controls: video === ownedPlayer, paused: video.paused, muted: video.muted,
            volume: video.volume, time: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : 0});
        }
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.currentTime === previousTime) return;
        const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
        const width = canvas.width / scale;
        const height = canvas.height / scale;
        context.drawImage(video, (video.videoWidth - width) / 2, (video.videoHeight - height) / 2,
          width, height, 0, 0, canvas.width, canvas.height);
        previousTime = video.currentTime;
        const src = canvas.toDataURL("image/jpeg", 0.92);
        notify({type: "frame", src});
      }
      draw();
      if (disconnected) return;
      interval = setInterval(() => {
        try {
          draw();
        } catch {
          clearPlayer(false);
          notify({type: "failed"});
        }
      }, 50);
    }

    async function preview(message, urls) {
      const playing = findPlayingVideo(message, urls);
      if (playing && (!interactive || !urls.length)) {
        try {
          showFrames(playing.video, playing.isSameSource);
          return;
        } catch {
          // A cross-origin player can decode a video without allowing canvas reads.
        }
      }
      if (!urls.length) {
        notify({type: "failed"});
        return;
      }
      if (parkedPlayer && urls.includes(httpUrl(parkedPlayer.src))) {
        ownedPlayer = parkedPlayer;
        parkedPlayer = null;
        clearTimeout(parkTimer);
        urls = [ownedPlayer.src, ...urls.filter(url => url !== ownedPlayer.src)];
      } else {
        ownedPlayer = makePlayer();
      }
      const video = ownedPlayer;
      if (interactive) {
        video.loop = false;
        video.muted = true;
      }
      for (const url of urls) {
        if (disconnected) return;
        try {
          if (video.src !== url) video.src = url;
          await startPlayback(video);
          if (disconnected) return;
          if (isAudioOnlyVideo(video)) {
            notify({type: "audio", url});
            continue;
          }
          showFrames(video);
          canPark = true;
          return;
        } catch {
          // Try another link for this quality if the page cannot play this one.
        }
      }
      clearPlayer(false);
      notify({type: "failed"});
    }

    let started = false;
    port.onMessage.addListener(message => {
      if (interactive && ownedPlayer && message?.type === "command") {
        const video = ownedPlayer;
        if (message.action === "toggle") {
          if (video.paused) void video.play().catch(() => {});
          else video.pause();
        } else if (message.action === "mute") video.muted = !video.muted;
        else if (message.action === "volume" && Number.isFinite(message.value)) {
          video.volume = Math.min(1, Math.max(0, message.value));
          video.muted = video.volume === 0;
        } else if (message.action === "seek" && Number.isFinite(message.value) && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(video.duration, Math.max(0, message.value));
        }
        return;
      }
      if (started || message?.type !== "start" || !Array.isArray(message.urls)) return;
      started = true;
      interactive = message.mode === "player";
      const urls = [...new Set(message.urls.slice(0, 4).map(httpUrl).filter(url => isSiteMediaUrl(url, location.hostname)))];
      void preview(message, urls);
    });
    port.onDisconnect.addListener(disconnect);
  });
})();
