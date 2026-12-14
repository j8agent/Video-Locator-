importScripts("media.js", "catalog.js", "detection.js");
const detector = globalThis.VideoLocatorDetection;
const fromPanel = sender => ["popup.html", "sidebar.html"].some(page => sender.url === chrome.runtime.getURL(page));
const validMark = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
function remember(mark) {
  if (!validMark(mark) || chrome.extension?.inIncognitoContext) return;
  return serialize("marks", async () => {
    const {savedVideos = []} = await chrome.storage.local.get("savedVideos");
    await chrome.storage.local.set({savedVideos: [mark, ...savedVideos.filter(id => id !== mark)].slice(0, 1000)});
  });
}


const {classify, audioOnly, httpUrl, isVideoSite, isSiteMediaUrl, resourceLimit} = globalThis.VideoLocatorMedia;
const captureFilter = {urls: chrome.runtime.getManifest().host_permissions};
const writes = new Map();
const redirects = new Map();
const retention = 5 * 60_000;

function serialize(tabId, callback) {
  const previous = writes.get(tabId) || Promise.resolve();
  const next = previous.then(callback).catch(error => console.warn("Video Locator:", error.message));
  writes.set(tabId, next);
  next.then(() => {
    if (writes.get(tabId) === next) writes.delete(tabId);
  });
  return next;
}

function fromVideoSite(request) {
  if (request.tabId < 0 || !request.documentId || !request.initiator?.startsWith("https://")) return false;
  return isSiteMediaUrl(request.url, new URL(request.initiator).hostname);
}

async function storeAudio(tabId, item) {
  const key = "audio:" + tabId;
  const videoKey = "video:" + tabId;
  const stored = await chrome.storage.session.get([key, videoKey]);
  const earlier = (stored[key] || []).find(old => old.url === item.url && old.documentId === item.documentId);
  const aliases = [...new Set([...item.aliases, ...(earlier?.aliases || [])])].slice(0, 5);
  const blocked = new Set([item.url, ...aliases]);
  const recent = (stored[key] || []).filter(old => old !== earlier && item.updated - old.updated < retention);
  const videos = (stored[videoKey] || []).filter(video => video.documentId !== item.documentId || !blocked.has(video.url));
  await chrome.storage.session.set({[key]: [{...item, aliases}, ...recent].slice(0, 96), [videoKey]: videos});
}

chrome.webRequest.onBeforeRedirect.addListener(request => {
  if (!fromVideoSite(request)) return;
  if (redirects.size >= 192) redirects.delete(redirects.keys().next().value);
  const aliases = redirects.get(request.requestId) || [];
  if (aliases.length < 5) aliases.push(request.url);
  redirects.set(request.requestId, aliases);
}, captureFilter);

chrome.webRequest.onCompleted.addListener(({requestId}) => redirects.delete(requestId), captureFilter);
chrome.webRequest.onErrorOccurred.addListener(({requestId}) => redirects.delete(requestId), captureFilter);

chrome.webRequest.onHeadersReceived.addListener(request => {
  if (!fromVideoSite(request) || ![200, 206, 304].includes(request.statusCode) || request.method !== "GET") return;
  const url = httpUrl(request.url);
  const headers = Object.fromEntries((request.responseHeaders || []).map(header => [header.name.toLowerCase(), header.value]));
  const type = headers["content-type"] || "";
  const aliases = (redirects.get(request.requestId) || []).map(httpUrl).filter(Boolean);
  if (audioOnly(url, type) || aliases.some(alias => audioOnly(alias))) {
    serialize(request.tabId, () => storeAudio(request.tabId, {url, aliases, updated: request.timeStamp, documentId: request.documentId}));
    return;
  }
  const media = classify(url, type);
  if (!media || media.kind === "segment") return;

  // Some sites send the same file in HTTP byte ranges. Store the full length when supplied.
  const rangeTotal = headers["content-range"]?.match(/\/(\d+)$/)?.[1];
  const length = request.statusCode === 200 ? headers["content-length"] : null;
  const bytes = Number(rangeTotal || length || 0);
  const resource = {
    ...media, url, aliases, evidence: "network", documentId: request.documentId,
    firstSeen: request.timeStamp, updated: request.timeStamp,
    bytes: Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0,
  };
  const key = "video:" + request.tabId;
  serialize(request.tabId, async () => {
    const stored = (await chrome.storage.session.get(key))[key] || [];
    const old = stored.find(item => item.url === url && item.documentId === request.documentId
      && resource.updated - item.updated < retention);
    if (old) {
      resource.firstSeen = old.firstSeen || old.updated;
      resource.aliases = [...new Set([...aliases, ...old.aliases])].slice(0, 5);
      resource.bytes ||= old.bytes;
      if (resource.kind === "unknown") {
        resource.kind = old.kind;
        resource.format = old.format;
        resource.ext = old.ext;
      }
    }
    const recent = stored.filter(item => resource.updated - item.updated < retention
      && (item.url !== url || item.documentId !== request.documentId));
    // Leave one extra capture slot for the resource associated with the current player.
    const kept = [resource, ...recent].sort((a, b) => (b.firstSeen || b.updated) - (a.firstSeen || a.updated));
    await chrome.storage.session.set({[key]: kept.slice(0, resourceLimit + 1)});
  });
}, captureFilter, ["responseHeaders"]);

chrome.tabs.onRemoved.addListener(tabId => {
  serialize(tabId, () => chrome.storage.session.remove(["video:" + tabId, "audio:" + tabId, "site-download:" + tabId]));
});

function siteBlob(url) {
  if (typeof url !== "string" || !url.startsWith("blob:https://")) return false;
  try {
    return isVideoSite(new URL(new URL(url).origin).hostname);
  } catch {
    return false;
  }
}

function siteDownloadStatus(tabId, jobId, state, message, progress, filename) {
  const key = "site-download:" + tabId;
  return serialize(tabId, async () => {
    const stored = (await chrome.storage.session.get(key))[key];
    const jobs = Array.isArray(stored) ? stored : [];
    const previous = jobs.find(job => job.jobId === jobId);
    const running = job => ["loading", "reading", "saving"].includes(job.state);
    if (state !== "loading" && (!previous || !running(previous))) return;
    if (state === "reading" && previous.state === "saving") return;
    const updated = Date.now();
    const job = {jobId, state, message, progress, updated,
      filename: filename || previous?.filename, started: previous?.started || updated};
    const recent = [job, ...jobs.filter(item => item.jobId !== jobId && updated - item.updated < 600_000)];
    // Keep independent active transfers and up to 20 recent results.
    const completed = recent.filter(item => !running(item)).slice(0, 20);
    await chrome.storage.session.set({[key]: [...recent.filter(running), ...completed]});
  });
}

async function startNative(url, filename, mark) {
  if (!httpUrl(url) || !safeFilename(filename)) return false;
  const key = "native-video-name:" + url;
  await chrome.storage.session.set({[key]: {filename, mark, updated: Date.now()}});
  try {
    await chrome.downloads.download({url, filename, conflictAction: "uniquify"});
    return true;
  } catch {
    await chrome.storage.session.remove(key);
    return false;
  }
}

function safeFilename(filename) {
  return typeof filename === "string" && filename.length > 0 && filename.length <= 250
    && !/[<>:"/\\|?*\p{Cc}]/u.test(filename) && filename !== "." && filename !== "..";
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "decoded-audio" || sender.id !== chrome.runtime.id || !fromPanel(sender)) return;
  const {tabId} = message;
  const url = httpUrl(message.url);
  if (!Number.isInteger(tabId) || tabId < 0 || !url) return;
  serialize(tabId, async () => {
    const key = "video:" + tabId;
    const entries = (await chrome.storage.session.get(key))[key] || [];
    const found = entries.find(item => item.url === url || item.aliases.includes(url));
    if (found) await storeAudio(tabId, {url: found.url, aliases: found.aliases, documentId: found.documentId, updated: Date.now()});
  }).then(() => reply(true));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "native-video-download" || sender.id !== chrome.runtime.id
      || !fromPanel(sender)) return;
  const url = httpUrl(message.url);
  const {filename} = message;
  if (!url || !safeFilename(filename)) {
    reply({ok: false});
    return;
  }
  startNative(url, filename, message.mark).then(ok => reply({ok}), () => reply({ok: false}));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!["site-download-status", "site-download-prepare"].includes(message?.type)
      || sender.id !== chrome.runtime.id || !sender.tab || !sender.origin || sender.frameId !== 0
      || !sender.origin.startsWith("https://") || !isVideoSite(new URL(sender.origin).hostname)
      || typeof message.jobId !== "string") return;

  const tabId = sender.tab.id;
  const {jobId, blobUrl, filename} = message;
  const handle = async () => {
    if (message.type === "site-download-status") {
      if (!["loading", "reading", "failed"].includes(message.state) || typeof message.message !== "string") return false;
      const {received, total} = message.progress || {};
      const progress = message.state === "reading" && Number.isSafeInteger(received) && received >= 0
        && Number.isSafeInteger(total) && total >= 0 ? {received, total} : undefined;
      await siteDownloadStatus(tabId, jobId, message.state, message.message.slice(0, 180), progress,
        message.state === "loading" && safeFilename(filename) ? filename : undefined);
      return true;
    }
    if (!siteBlob(blobUrl) || new URL(blobUrl).origin !== sender.origin || !safeFilename(filename)) {
      return false;
    }
    await chrome.storage.session.set({["site-blob:" + blobUrl]: {tabId, jobId, filename, mark: message.mark}});
    await siteDownloadStatus(tabId, jobId, "saving", "视频已读取，正在保存「" + filename + "」…");
    return true;
  };
  handle().then(ok => reply({ok}), () => reply({ok: false}));
  return true;
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const blob = siteBlob(item.url);
  if (!blob && item.byExtensionId !== chrome.runtime.id) return;
  const key = (blob ? "site-blob:" : "native-video-name:") + item.url;
  chrome.storage.session.get(key).then(async saved => {
    const record = saved[key];
    if (record && (blob || Date.now() - record.updated < 5 * 60_000)) {
      if (blob) await chrome.storage.session.set({["site-download-id:" + item.id]: item.url});
      else if (!item.incognito && validMark(record.mark)) await chrome.storage.session.set({["native-mark:" + item.id]: record.mark});
      suggest({filename: record.filename, conflictAction: "uniquify"});
    } else {
      suggest();
    }
    if (!blob && record) void chrome.storage.session.remove(key).catch(() => {});
  }).catch(() => suggest());
  return true;
});

chrome.downloads.onChanged.addListener(async delta => {
  const terminal = delta.state?.current;
  if (terminal !== "complete" && terminal !== "interrupted") return;
  try {
    const idKey = "site-download-id:" + delta.id;
    const blobUrl = (await chrome.storage.session.get(idKey))[idKey];
    if (!blobUrl) {
      const nativeKey = "native-mark:" + delta.id;
      const mark = (await chrome.storage.session.get(nativeKey))[nativeKey];
      if (mark) {
        if (terminal === "complete") await remember(mark);
        await chrome.storage.session.remove(nativeKey);
      }
      return;
    }
    const [item] = await chrome.downloads.search({id: delta.id});
    const key = "site-blob:" + blobUrl;
    const record = (await chrome.storage.session.get(key))[key];
    if (!record) return;
    if (terminal === "complete" && !item?.incognito) await remember(record.mark);
    const savedName = item?.filename?.split(/[/\\]/).at(-1) || record.filename;
    const message = terminal === "complete"
      ? "已保存「" + savedName + "」。"
      : "浏览器未保存视频，请在下载列表查看失败原因。";
    await siteDownloadStatus(record.tabId, record.jobId, terminal, message);
    await chrome.storage.session.remove([idKey, key]);
    await chrome.tabs.sendMessage(record.tabId, {type: "site-download-release", blobUrl}, {frameId: 0}).catch(() => {});
  } catch {
    // The user's download can continue independently of the popup's status.
  }
});


// Shortcuts use a fresh, visible player from the active tab, never a preloaded list item.
const inFlight = new Set();
const badgeTimers = new Map();
function notify(tabId, text, title) {
  const action = chrome.action;
  clearTimeout(badgeTimers.get(tabId));
  const paint = (text, title) => {
    void action.setBadgeText({tabId, text}).catch(() => {});
    void action.setTitle({tabId, title}).catch(() => {});
  };
  paint(text, title);
  badgeTimers.set(tabId, setTimeout(() => {
    badgeTimers.delete(tabId);
    paint("", "视频定位器");
  }, 5000));
}

async function quickDownload(tab) {
  const tabId = tab.id;
  if (inFlight.has(tabId)) return;
  inFlight.add(tabId);
  try {
    if (!/^https?:/.test(tab.url || "")) throw Error("请在视频网页使用快捷键");
    const settings = await chrome.storage.local.get(["qualityPreference", "downloadFilenameLimit", "savedVideos"]);
    const {player} = await detector.capture(tab);
    if (!player || player.protectedMedia) throw Error("未找到可保存的当前视频");
    const option = detector.choose(player.resource, player.options, settings.qualityPreference || "auto");
    const resource = option?.resource || player.resource;
    if (resource?.kind !== "file" || !resource.ext || !httpUrl(resource.url)) throw Error("尚未确认当前视频文件");
    const hostname = new URL(tab.url).hostname;
    const mark = await detector.fingerprint(resource, player.id || resource.workId, hostname);
    if (settings.savedVideos?.includes(mark)) {
      notify(tabId, "已存", "此作品已下载，若需再次保存，请从面板下载");
      return;
    }
    const [now] = await chrome.tabs.query({active: true, windowId: tab.windowId});
    if (now?.id !== tabId || now.url !== tab.url) throw Error("页面已切换，请重试");
    const {url, ext} = resource;
    const filename = globalThis.VideoLocatorMedia.filename(player.title, ext, settings.downloadFilenameLimit);
    if (isSiteMediaUrl(url, hostname)) {
      await chrome.scripting.executeScript({target: {tabId, frameIds: [0]}, files: ["media.js", "site-download.js"]});
      const reply = await chrome.tabs.sendMessage(tabId, {
        type: "site-download-variants", jobId: crypto.randomUUID(), url, filename, ext, mark,
        alternatives: option?.urls,
      }, {frameId: 0});
      if (!reply?.ok) throw Error("未能启动下载，请刷新视频网页");
    } else if (!await startNative(url, filename, mark)) throw Error("浏览器未接受下载任务");
    notify(tabId, "↓", "下载已提交，可在面板或浏览器中查看进度");
  } catch {
    notify(tabId, "!", "未能下载，请打开面板确认当前视频和链接");
  } finally {
    inFlight.delete(tabId);
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-panel") {
    void chrome.sidePanel.open({windowId: tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT})
      .catch(() => { if (tab?.id != null) notify(tab.id, "!", "请通过扩展面板打开侧边栏"); });
  } else if (command === "download-current") {
    if (tab?.id != null) void quickDownload(tab);
    else void chrome.tabs.query({active:true, currentWindow:true}).then(([current]) => current && quickDownload(current));
  }
});
