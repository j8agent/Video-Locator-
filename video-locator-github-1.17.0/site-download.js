(() => {
  if (globalThis.videoLocatorSiteDownloadReadyV112) return;
  const {httpUrl, isTikTok, isVideoSite, isSiteMediaUrl, matchesVideoHeader} = globalThis.VideoLocatorMedia;
  if (!isVideoSite(location.hostname)) return;
  const allowedUrl = url => isSiteMediaUrl(url, location.hostname);
  const siteName = isTikTok(location.hostname) ? "TikTok" : "抖音";
  globalThis.videoLocatorSiteDownloadReadyV112 = true;

  const transfers = new Set();
  const blobUrls = new Map();
  const videoTypes = {
    mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", "3gp": "video/3gpp",
    webm: "video/webm", mkv: "video/x-matroska", flv: "video/x-flv", ogv: "video/ogg", mpg: "video/mpeg",
  };

  function report(jobId, state, message, progress, filename) {
    return chrome.runtime.sendMessage({type: "site-download-status", jobId, state, message, progress, filename});
  }

  async function readVideo(response, jobId) {
    if (!response.body) throw Error("Response has no body");
    const size = Number(response.headers.get("content-length"));
    let total = !response.headers.get("content-encoding") && Number.isSafeInteger(size) && size > 0 ? size : 0;
    let received = 0;
    let lastUpdate = 0;
    const update = () => {
      lastUpdate = performance.now();
      return report(jobId, "reading", "正在下载视频…", {received, total}).catch(() => {});
    };
    await update();
    const body = response.body.pipeThrough(new TransformStream({
      async transform(chunk, controller) {
        received += chunk.byteLength;
        if (total && received > total) total = 0;
        controller.enqueue(chunk);
        if (performance.now() - lastUpdate >= 300) await update();
      },
      async flush() {
        await update();
      },
    }));
    return new Response(body).blob();
  }

  function release(url) {
    const timer = blobUrls.get(url);
    if (!timer) return;
    clearTimeout(timer);
    blobUrls.delete(url);
    URL.revokeObjectURL(url);
  }

  function refusedMessage(value) {
    const url = new URL(value);
    const pathExpiry = url.hostname.endsWith(".douyinvod.com")
      && url.pathname.match(/^\/[a-f0-9]{32}\/([a-f0-9]{8})\/video\//i)?.[1];
    const authExpiry = url.searchParams.get("auth_key")?.match(/^(\d{10})-[^-]+-[^-]+-[a-f0-9]{32}$/i)?.[1];
    const expiration = pathExpiry ? Number.parseInt(pathExpiry, 16) : Number(authExpiry);
    return expiration > 946684800 && expiration * 1000 < Date.now()
      ? "视频链接的签名已过期（HTTP 403）。"
      : "站点拒绝了视频请求（HTTP 403），链接可能已过期或未通过站点校验。";
  }

  async function fetchVideo(urls, ext, jobId) {
    let reason;
    for (const [index, url] of urls.entries()) {
      if (index > 0) await report(jobId, "reading", "正在尝试同清晰度的备用地址…");
      try {
        const response = await fetch(url, {credentials: "same-origin"});
        if (!response.ok) {
          response.body?.cancel().catch(() => {});
          reason = response.status === 403
            ? refusedMessage(url)
            : "视频请求失败（HTTP " + response.status + "）。";
          continue;
        }
        if (!allowedUrl(response.url) || /^(text\/|application\/(?:json|xml))/i.test(response.headers.get("content-type") || "")) {
          response.body?.cancel().catch(() => {});
          reason = "站点返回的内容不是视频文件。";
          continue;
        }
        const blob = await readVideo(response, jobId);
        if (response.status === 206 && response.headers.get("content-range") !== "bytes 0-" + (blob.size - 1) + "/" + blob.size) {
          reason = "站点只返回了部分视频，本次没有保存文件。";
          continue;
        }
        if (!matchesVideoHeader(new Uint8Array(await blob.slice(0, 16).arrayBuffer()), ext)) {
          reason = "未能确认返回内容是完整的视频文件，本次没有保存文件。";
          continue;
        }
        return {blob};
      } catch {
        reason = "浏览器未能读到视频，请求可能被站点或网络拦截。";
      }
    }
    return {reason: reason + (urls.length > 1 ? "已尝试 " + urls.length + " 条同清晰度链接。" : "")};
  }

  async function save({urls, filename, ext, jobId, mark}) {
    try {
      await report(jobId, "loading", "正在从 " + siteName + " 页面读取原视频…", undefined, filename);
      const {blob, reason} = await fetchVideo(urls, ext, jobId);
      if (!blob) {
        await report(jobId, "failed", reason + "请重新播放这条视频后重试。");
        return;
      }
      const blobUrl = URL.createObjectURL(blob.slice(0, blob.size, videoTypes[ext]));
      blobUrls.set(blobUrl, setTimeout(() => release(blobUrl), 10 * 60_000));
      const prepared = await chrome.runtime.sendMessage({type: "site-download-prepare", jobId, blobUrl, filename, mark});
      if (!prepared?.ok) {
        release(blobUrl);
        await report(jobId, "failed", "无法将视频文件交给浏览器保存。");
        return;
      }
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = filename;
      link.hidden = true;
      document.documentElement.append(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    } catch {
      await report(jobId, "failed", siteName + " 页面无法读取此视频，请刷新视频后重试。").catch(() => {});
    } finally {
      transfers.delete(urls[0]);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === "site-download-release") {
      release(message.blobUrl);
      return;
    }
    if (message.type !== "site-download-variants" || !(["popup.html", "sidebar.html", "background.js"].some(page => sender.url === chrome.runtime.getURL(page))
        || (!sender.url && !sender.tab))) return;
    const {filename, ext, jobId} = message;
    const url = httpUrl(message.url);
    const alternatives = Array.isArray(message.alternatives) ? message.alternatives.slice(0, 3).map(httpUrl) : [];
    if (!allowedUrl(url) || !Object.hasOwn(videoTypes, ext)
        || typeof filename !== "string" || !filename.endsWith("." + ext) || typeof jobId !== "string") {
      reply({ok: false});
      return;
    }
    if (transfers.has(url)) {
      reply({ok: true, duplicate: true});
      return;
    }
    transfers.add(url);
    const urls = [...new Set([url, ...alternatives.filter(allowedUrl)])];
    void save({urls, filename, ext, jobId, mark: message.mark});
    reply({ok: true});
  });
})();
