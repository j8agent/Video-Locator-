(() => {
  if (globalThis.VideoLocatorMedia?.audioOnly) return;

  function httpUrl(value) {
    if (typeof value !== "string" || value.length > 8192) return null;
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
      url.hash = "";
      return url.href;
    } catch {
      return null;
    }
  }

  function isDouyin(host) {
    return host === "douyin.com" || host.endsWith(".douyin.com");
  }

  function isTikTok(host) {
    return host === "tiktok.com" || host.endsWith(".tiktok.com");
  }

  function isVideoSite(host) {
    return isDouyin(host) || isTikTok(host);
  }

  function isTikTokCdn(host) {
    return /(?:^|\.)(?:tiktokcdn(?:-us|-eu)?\.com|tiktokv\.(?:com|eu|us))$/.test(host);
  }

  function isDouyinCdn(host) {
    return host === "douyinvod.com" || host.endsWith(".douyinvod.com")
      || host === "v.smtcdns.com" || host.endsWith(".v.smtcdns.com");
  }

  const formats = {
    mp4: "MP4", m4v: "M4V", webm: "WebM", mov: "MOV",
    mkv: "MKV", ogv: "OGV", mpg: "MPEG", flv: "FLV", "3gp": "3GP",
  };
  const videoTypes = {
    "video/mp4": "mp4", "video/x-m4v": "m4v", "video/webm": "webm",
    "video/quicktime": "mov", "video/x-matroska": "mkv", "video/ogg": "ogv",
    "video/mpeg": "mpg", "video/x-flv": "flv", "video/3gpp": "3gp",
  };

  function audioOnly(value, type = "") {
    const mime = type.split(";")[0].trim().toLowerCase();
    if (mime.startsWith("audio/") && !mime.includes("mpegurl")) return true;
    const safe = httpUrl(value);
    if (!safe) return false;
    const url = new URL(safe);
    const path = url.pathname.toLowerCase();
    if (/\.(?:mp3|m4a|aac|opus|wav|weba|oga|flac|aiff|ac3)$/.test(path)) return true;
    if (!isDouyinCdn(url.hostname) && !isTikTokCdn(url.hostname) && !isVideoSite(url.hostname)) return false;
    if (/(?:^|\/)media[-_]audio(?:[-_.][^/]*)?\/?$/.test(path)) return true;
    const declared = (url.searchParams.get("mime_type") || "").toLowerCase();
    return /^audio[/_-]/.test(declared) && !declared.includes("mpegurl");
  }

  function isAudioOnlyVideo(video) {
    return video.readyState >= 2 && !video.error && Number.isFinite(video.duration) && video.duration > 0
      && !video.videoWidth && !video.videoHeight;
  }

  function classify(value, type = "", confirmedVideo = false) {
    const safe = httpUrl(value);
    if (!safe) return null;
    const url = new URL(safe);
    const path = url.pathname.toLowerCase();
    const suffix = path.split(".").at(-1);
    const mime = type.split(";")[0].trim().toLowerCase();
    const tiktokCdn = isTikTokCdn(url.hostname);
    const tiktokStatic = /(?:^|\.)ttwstatic\.com$/.test(url.hostname);
    if ((tiktokCdn || tiktokStatic) && path.includes("/webapp/") && /\/playback\d+\.mp4$/.test(path)) return null;
    if (audioOnly(safe, mime) || mime.startsWith("image/") || /^(vtt|srt)$/.test(suffix)) return null;
    if (mime.includes("mpegurl") || (suffix === "m3u8" && (!mime || mime === "text/plain" || mime === "application/octet-stream"))) {
      return {kind: "playlist", format: "HLS"};
    }
    if (suffix === "mpd" || mime === "application/dash+xml") return {kind: "playlist", format: "DASH"};
    if (["m4s", "cmfv", "cmfa", "ts"].includes(suffix)
        || /(?:^|\/)(?:init|(?:chunk|segment)[-_]\d+)\.(?:mp4|webm)$/.test(path)
        || ["video/iso.segment", "video/mp2t"].includes(mime)) {
      return {kind: "segment", format: "视频分片"};
    }
    const filenameFormat = Object.hasOwn(formats, suffix) ? suffix : null;
    if (mime && mime !== "application/octet-stream" && !mime.startsWith("video/")) return null;
    const cdnType = isDouyinCdn(url.hostname) || tiktokCdn || isTikTok(url.hostname) ? url.searchParams.get("mime_type") : null;
    const ext = videoTypes[mime] || filenameFormat
      || (cdnType === "video_mp4" ? "mp4" : cdnType === "video_webm" ? "webm" : null);
    if (ext) return {kind: "file", format: formats[ext], ext};
    if (confirmedVideo || mime.startsWith("video/")) return {kind: "unknown", format: "视频"};
    if ((isDouyinCdn(url.hostname) && path.includes("/video/"))
        || (isDouyin(url.hostname) && /^\/aweme\/v\d+\/play\/?$/.test(path))) {
      return {kind: "unknown", format: "抖音视频"};
    }
    return null;
  }

  const evidenceStrength = {network: 4, player: 3, buffer: 3, douyin: 3, performance: 2, source: 1};

  function douyinMediaKey(value) {
    const safe = httpUrl(value);
    if (!safe) return null;
    const url = new URL(safe);
    if (!isDouyinCdn(url.hostname)) return null;
    const resource = url.pathname.match(/\/video\/tos\/.+\/[A-Za-z0-9_-]{12,}\/?$/);
    return resource?.[0].replace(/\/$/, "") || null;
  }

  function isDouyinMediaUrl(value) {
    const safe = httpUrl(value);
    if (!safe) return false;
    const url = new URL(safe);
    return url.protocol === "https:" && (isDouyinCdn(url.hostname) || isDouyin(url.hostname));
  }

  function isTikTokMediaUrl(value) {
    const safe = httpUrl(value);
    if (!safe) return false;
    const url = new URL(safe);
    return url.protocol === "https:" && (isTikTok(url.hostname) || isTikTokCdn(url.hostname));
  }

  function isSiteMediaUrl(value, pageHost) {
    if (isDouyin(pageHost)) return isDouyinMediaUrl(value);
    return isTikTok(pageHost) && isTikTokMediaUrl(value);
  }

  function siteMediaKey(value) {
    if (!isTikTokMediaUrl(value)) return douyinMediaKey(value);
    const path = new URL(value).pathname;
    const object = path.match(/\/video\/tos\/.+\/([A-Za-z0-9_-]{16,})\/?$/)?.[1];
    return object && "tiktok:" + object;
  }

  function matchesVideoHeader(bytes, ext) {
    if (bytes.length < 12) return false;
    const first = String.fromCharCode(...bytes.subarray(0, 4));
    if (["mp4", "m4v", "mov", "3gp"].includes(ext)) {
      const atom = String.fromCharCode(...bytes.subarray(4, 8));
      return ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(atom);
    }
    if (ext === "webm" || ext === "mkv") return first === "\x1a\x45\xdf\xa3";
    if (ext === "flv") return first.startsWith("FLV");
    if (ext === "ogv") return first === "OggS";
    return ext === "mpg" && (first === "\x00\x00\x01\xba" || first === "\x00\x00\x01\xb3");
  }

  function combineResources(resources) {
    const byUrl = new Map();
    for (const resource of resources) {
      if (!resource) continue;
      const url = httpUrl(resource.url);
      if (!url) continue;
      const previous = byUrl.get(url);
      if (!previous) {
        byUrl.set(url, {...resource, url});
        continue;
      }
      const strongest = evidenceStrength[resource.evidence] > evidenceStrength[previous.evidence]
        ? resource : previous;
      const format = strongest.kind === "unknown"
        ? [resource, previous].find(item => item.kind !== "unknown") || strongest : strongest;
      const ambiguousTitle = previous.ambiguousTitle || (previous.workId && resource.workId && previous.workId !== resource.workId);
      const earlier = previous.firstSeen || previous.updated;
      const later = resource.firstSeen || resource.updated;
      byUrl.set(url, {
        ...previous, ...strongest, url,
        kind: format.kind, format: format.format, ext: format.ext,
        bytes: strongest.bytes || previous.bytes || resource.bytes || 0,
        poster: previous.poster || resource.poster,
        duration: previous.duration || resource.duration,
        workId: previous.workId || resource.workId,
        title: ambiguousTitle ? undefined : previous.title || resource.title,
        ambiguousTitle,
        firstSeen: earlier && later ? Math.min(earlier, later) : earlier || later,
        updated: Math.max(previous.updated || 0, resource.updated || 0),
      });
    }
    return byUrl;
  }

  function selectPlayer(players) {
    return players.filter(player => player.visible && !player.pureAudio && player.state !== "未就绪").sort((a, b) =>
      b.priority - a.priority
      || Number(b.state === "正在播放") - Number(a.state === "正在播放")
      || b.prominence - a.prominence
    )[0] || null;
  }

  const filenameLimits = Object.freeze({min: 1, max: 120, defaultValue: 60});

  function isFilenameLimit(value) {
    return Number.isInteger(value) && value >= filenameLimits.min && value <= filenameLimits.max;
  }

  function shortenFilename(text, maxLength) {
    let result = "";
    let length = 0;
    for (const {segment} of new Intl.Segmenter().segment(text)) {
      if (length === maxLength || result.length + segment.length > 240) break;
      result += segment;
      length += 1;
    }
    return result.replace(/[. ]+$/g, "");
  }

  function filename(title, ext, limit) {
    const maxLength = isFilenameLimit(limit) ? limit : filenameLimits.defaultValue;
    const cleaned = (title || "").split(/[#＃]/, 1)[0]
      .replace(/[<>:"/\\|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
      .replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
    let base = shortenFilename(cleaned, maxLength) || shortenFilename("网页视频", maxLength);
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(base)) {
      base = shortenFilename("_" + base, maxLength);
    }
    return base + "." + ext;
  }

  globalThis.VideoLocatorMedia = {
    httpUrl, isDouyin, isDouyinMediaUrl, isTikTok, isTikTokMediaUrl, isVideoSite, isSiteMediaUrl,
    classify, audioOnly, isAudioOnlyVideo, douyinMediaKey, siteMediaKey, matchesVideoHeader, combineResources, selectPlayer,
    filename, filenameLimits, isFilenameLimit, resourceLimit: 30,
  };
})();
