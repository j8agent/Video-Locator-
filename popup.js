const media = globalThis.VideoLocatorMedia;
const refresh = document.getElementById("refresh");
const results = document.getElementById("results");
const current = document.getElementById("current");
const others = document.getElementById("others");
const otherList = document.getElementById("other-list");
const feedback = document.getElementById("feedback");
const site = document.getElementById("site");
const count = document.getElementById("count");
const filenameSettings = document.getElementById("filename-settings");
const filenameInput = document.getElementById("filename-limit");
const filenameToggle = document.getElementById("filename-settings-toggle");
const filenameStorageKey = "downloadFilenameLimit";
let filenameLimit = media.filenameLimits.defaultValue;
let target;
let scanning = false;
const decodedAudio = new Set();
const detector = globalThis.VideoLocatorDetection;
const scanCache = {};
let unchanged = 0;
const sidebar = document.documentElement.dataset.mode === "sidebar";
let timeout;
let feedbackTimer;
let lastRender;
let renderedView;
const selectedQualities = new Map();
let resourceOrder = new Map();

filenameInput.min = media.filenameLimits.min;
filenameInput.max = media.filenameLimits.max;
filenameInput.value = filenameLimit;
filenameToggle.disabled = true;
const qualityDefault = document.getElementById("quality-default");
const appearance = document.getElementById("appearance");
let preference = "auto";
let theme = "dark";
const accentInput = document.getElementById("accent-color");
let accent = "mint";
let savedMarks = new Set();
const expanded = new Set();
const clearSaved = document.getElementById("clear-saved");
function setMarks(saved) {
  savedMarks = new Set(saved || []);
  document.getElementById("saved-count").textContent = String(savedMarks.size);
  clearSaved.disabled = !savedMarks.size;
  for (const button of results.querySelectorAll(".save-video")) updateMark(button);
}
function updateMark(button) {
  const marked = savedMarks.has(button.dataset.mark);
  button.classList.toggle("saved", marked);
  button.title = marked ? "此作品已下载，点击可再次保存" : "下载视频";
  button.setAttribute("aria-label", button.title + " " + button.dataset.videoTitle);
  const check = button.querySelector(".saved-check");
  check.hidden = !marked;
}
clearSaved.onclick = async () => {
  if (!confirm("清除所有已下载标记？本地视频文件会保留。")) return;
  await chrome.storage.local.set({savedVideos: []});
  setMarks([]);
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.savedVideos) setMarks(changes.savedVideos.newValue);
  if (changes.layout && !document.activeElement?.closest("#search-panel")) {
    panel.restore(changes.layout.newValue);
    if (renderedView) render(...renderedView);
  }
  if (changes.theme) document.documentElement.dataset.theme = theme = changes.theme.newValue;
  if (changes.accent) document.documentElement.dataset.accent = accent = changes.accent.newValue;
  if (changes[filenameStorageKey]) filenameLimit = changes[filenameStorageKey].newValue;
  if (changes.qualityPreference && preference !== changes.qualityPreference.newValue) {
    preference = changes.qualityPreference.newValue;
    selectedQualities.clear();
    if (renderedView) render(...renderedView);
  }
});
async function showCommands() {
  const container = document.getElementById("commands");
  const keys = await chrome.commands.getAll();
  const labels = {"_execute_action":"打开弹窗", "open-panel":"打开侧边栏", "download-current":"下载当前视频"};
  container.replaceChildren(...Object.entries(labels).map(([name,label]) => {
    const line = node("div","line",label);
    line.append(node("kbd","",keys.find(key => key.name === name)?.shortcut || "未分配"));
    return line;
  }));
}
document.getElementById("edit-keys").onclick = async () => {
  const page = (/Edg\//.test(navigator.userAgent) ? "edge" : "chrome") + "://extensions/shortcuts";
  try { await chrome.tabs.create({url:page}); } catch { report("请在地址栏打开 " + page); }
};
function makeHeading(title, key) {
  const heading = node("h3", "expand-title", title);
  heading.title = title;
  heading.tabIndex = 0;
  heading.setAttribute("role", "button");
  const sync = () => {
    heading.setAttribute("aria-expanded", String(expanded.has(key)));
    heading.classList.toggle("expanded", expanded.has(key));
  };
  sync();
  const toggle = () => {
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    sync();
    globalThis.VideoLocatorHover.queueVisible(results);
  };
  heading.addEventListener("click", toggle);
  heading.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
  });
  return heading;
}
function applySettings() {
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.accent = accent;
  accentInput.value = accent;
  qualityDefault.value = preference;
  appearance.value = theme;
  filenameInput.value = filenameLimit;
}
const filenameSettingsReady = chrome.storage.local.get([filenameStorageKey, "qualityPreference", "theme", "accent", "layout", "savedVideos"]).then(settings => {
  if (["mint","purple","blue","orange"].includes(settings.accent)) accent = settings.accent;
  setMarks(settings.savedVideos);
  panel.restore(settings.layout);
  const saved = settings[filenameStorageKey];
  if (media.isFilenameLimit(saved)) filenameLimit = saved;
  if (["auto","best","720","1080"].includes(settings.qualityPreference)) preference = settings.qualityPreference;
  if (["dark","light","auto"].includes(settings.theme)) theme = settings.theme;
}).catch(() => {}).finally(() => {
  applySettings();
  filenameToggle.disabled = false;
});

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content) element.textContent = content;
  return element;
}

function report(message) {
  clearTimeout(feedbackTimer);
  feedback.textContent = message;
  feedback.hidden = false;
  feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 6500);
}

function makeAction(label, action, primary = false) {
  const button = node("button", primary ? "action primary" : "action", label);
  button.type = "button";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await action();
    } catch {
      report("操作未完成，请重试或复制资源链接。");
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function actions(resource, title, alternatives, isCurrent, workId) {
  const url = media.httpUrl(resource?.url);
  if (!url) return null;
  const controls = node("div", "actions");
  if (resource.kind === "file" && resource.ext) {
    const hostname = new URL(target.url).hostname;
    const fromSite = media.isSiteMediaUrl(url, hostname);
    const siteName = media.isTikTok(hostname) ? "TikTok" : "抖音";
    const keyReady = detector.fingerprint(resource, workId || resource.workId, hostname);
    const save = makeAction(isCurrent ? "下载视频" : "", async () => {
      await filenameSettingsReady;
      const mark = await keyReady;
      if (savedMarks.has(mark) && !confirm("此作品已下载过，仍要再次保存吗？")) return;
      const filename = media.filename(title, resource.ext, filenameLimit);
      if (fromSite) {
        try {
          await chrome.scripting.executeScript({
            target: {tabId: target.id, frameIds: [0]}, files: ["media.js", "site-download.js"],
          });
          const result = await chrome.tabs.sendMessage(target.id, {
            type: "site-download-variants", jobId: crypto.randomUUID(), url, filename, ext: resource.ext, mark,
            alternatives,
          }, {frameId: 0});
          if (result?.duplicate) report("该视频正在读取，请在下载任务中查看。");
          else if (!result?.ok) report(siteName + " 页面没有接收下载请求，请刷新页面后重试。");
        } catch {
          report("未能启动页面下载，请重新加载扩展并刷新 " + siteName + " 页面。");
        }
        return;
      }
      const result = await chrome.runtime.sendMessage({type: "native-video-download", url, filename, mark});
      if (!result?.ok) throw Error("Browser download was not accepted");
      report("已提交下载，进度可在浏览器下载列表查看。");
    }, true);
    save.title = "下载视频";
    save.setAttribute("aria-label", "下载视频 " + title);
    save.className += " save-video";
    save.dataset.videoTitle = title;
    const check = node("span","saved-check");
    check.hidden = true;
    check.append(panel.icon("check"));
    save.prepend(panel.icon("download"));
    save.append(check);
    keyReady.then(mark => {
      save.dataset.mark = mark;
      updateMark(save);
    });
    controls.append(save);
  }
  const more = node("details", "resource-menu");
  const summary = node("summary", "action");
  summary.append(panel.icon("more"));
  summary.setAttribute("aria-label", "更多资源操作");
  summary.title = "更多操作 · " + sourceLabel(resource);
  const menu = node("div", "more-actions");
  const copy = makeAction(resource.kind === "playlist" ? "复制清单链接" : "复制链接", async () => {
    await navigator.clipboard.writeText(url);
    report("链接已复制。");
    more.open = false;
  });
  if (isCurrent || resource.kind !== "file") {
    copy.prepend(panel.icon("copy"));
    copy.title = sourceLabel(resource);
    controls.append(copy);
  } else menu.append(copy);
  if (resource.kind === "file" && resource.ext) {
    menu.append(makeAction("复制文件名", async () => {
      await navigator.clipboard.writeText(media.filename(title, resource.ext, filenameLimit));
      report("已复制文件名。");
      more.open = false;
    }));
  }
  if (!menu.childElementCount) return controls;
  more.append(summary, menu);
  more.addEventListener("toggle", () => {
    if (!more.open) return;
    const above = more.getBoundingClientRect().top - results.getBoundingClientRect().top;
    more.classList.toggle("expand-down", above < menu.offsetHeight + 6);
  });
  controls.append(more);
  return controls;
}

function showFilenameSettings(open) {
  panel.show(open ? "filename-settings" : "results");
  if (open) {
    applySettings();
    void showCommands();
    qualityDefault.focus();
  } else filenameToggle.focus();
}

document.getElementById("cancel-settings").onclick = () => showFilenameSettings(false);
filenameToggle.addEventListener("click", () => showFilenameSettings(filenameSettings.hidden));
filenameSettings.addEventListener("submit", async event => {
  event.preventDefault();
  const limit = filenameInput.valueAsNumber;
  if (!media.isFilenameLimit(limit)) return;
  const save = filenameSettings.querySelector("button[type=submit]");
  save.disabled = true;
  try {
    const next = {qualityPreference: qualityDefault.value, theme: appearance.value, accent: accentInput.value, [filenameStorageKey]: limit};
    await chrome.storage.local.set(next);
    if (preference !== next.qualityPreference) selectedQualities.clear();
    preference = next.qualityPreference;
    theme = next.theme;
    document.documentElement.dataset.accent = accent = next.accent;
    document.documentElement.dataset.theme = theme;
    filenameLimit = limit;
    showFilenameSettings(false);
    if (renderedView) render(...renderedView);
    report("设置已保存。");
  } catch {
    report("保存失败，请重试。");
  } finally {
    save.disabled = false;
  }
});

function fileSize(bytes) {
  if (!bytes) return "";
  const power = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** power).toLocaleString("zh-CN", {maximumFractionDigits: 1})
    + " " + ["B", "KB", "MB", "GB"][power];
}

function length(seconds) {
  if (!(seconds >= 1)) return "";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const clock = String(minutes % 60).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
  return minutes >= 60 ? Math.floor(minutes / 60) + ":" + clock : clock;
}

function sourceLabel(resource) {
  if (!resource) return "";
  const url = new URL(resource.url);
  return url.hostname;
}

function otherTitle(resource) {
  if (resource.title) return resource.title;
  const url = new URL(resource.url);
  const tail = url.pathname.split("/").filter(Boolean).at(-1);
  try {
    return tail?.includes(".") && !media.isDouyinMediaUrl(resource.url) && !media.isTikTokMediaUrl(resource.url)
      ? decodeURIComponent(tail).slice(0, 85) : "未识别标题";
  } catch {
    return "未识别标题";
  }
}

function selectedOption(base, options, key) {
  const preferred = selectedQualities.has(key) && options.find(option => option.key === selectedQualities.get(key));
  if (preferred) return preferred;
  return detector.choose(base, options, preference);
}

function filterList(list, filter) {
  const entries = list.map(item => {
    const option = selectedOption(item, item.options, otherKey(item));
    const resource = option?.resource || item;
    return {item, resource, option};
  }).filter(({item, resource, option}) => {
    if (filter.files && !(resource.kind === "file" && resource.ext && media.httpUrl(resource.url))) return false;
    if (!filter.query) return true;
    return [otherTitle(item), resource.format, sourceLabel(resource), option?.label]
      .join(" ").toLowerCase().includes(filter.query);
  });
  if (filter.sort === "size") entries.sort((a,b) => (b.resource.bytes || 0) - (a.resource.bytes || 0));
  if (filter.sort === "duration") {
    const duration = ({item}) => item.work?.duration || item.duration || 0;
    entries.sort((a,b) => duration(b) - duration(a));
  }
  return entries.map(entry => entry.item);
}

function cardLayout(card, poster, resource, urls, duration, title, player) {
  const layout = node("div", "resource-layout");
  const preview = globalThis.VideoLocatorHover.mount(poster, resource, urls, target, length(duration), player, title);
  if (preview) layout.append(preview);
  const body = node("div", "resource-body");
  layout.append(body);
  card.append(layout);
  return body;
}

function optionDetails(option, resource) {
  const quality = option?.label === "原始资源" ? "" : option?.label;
  return [quality, resource.format, fileSize(resource.bytes)].filter(Boolean).join(" · ");
}

function appendControls(body, base, options, key, title, chosen, workId) {
  const resource = chosen?.resource || base;
  const currentCard = !!body.closest(".current");
  const info = node("div", "info");
  if (options.length > 1) {
    const select = node("select", "quality");
    select.setAttribute("aria-label", "视频清晰度");
    for (const option of options) {
      const duplicated = options.some(other => other !== option && other.label === option.label);
      const entry = node("option", "", duplicated ? optionDetails(option, option.resource) : option.label);
      entry.title = optionDetails(option, option.resource);
      entry.value = option.key;
      select.append(entry);
    }
    select.value = chosen.key;
    select.addEventListener("change", () => {
      selectedQualities.set(key, select.value);
      render(...renderedView);
    });
    info.append(select);
    const details = optionDetails(null, resource);
    if (details) info.append(node("span", "quality-summary", details));
  } else if (resource) {
    const details = optionDetails(chosen, resource);
    if (details) info.append(node("span", "quality-summary", details));
  }
  if (info.childElementCount) body.append(info);
  const buttons = resource?.kind === "segment" ? null : actions(resource, title, chosen?.urls, currentCard, workId);
  if (buttons) (currentCard ? body : body.parentElement).append(buttons);
}

function showCurrent(player) {
  if (!player) return node("p", "empty", "未检测到可见的播放器。让网页开始播放视频后，再查看这里。");
  const {resource: base, title, state, duration, protectedMedia, work, options = []} = player;
  const key = player.id || base?.url || "current";
  const chosen = selectedOption(base, options, key);
  const resource = chosen?.resource || base;
  const card = node("article", "resource current");
  card.dataset.rowKey = "current:" + key;
  card.dataset.playing = String(state === "正在播放");
  const body = cardLayout(card, player.poster || work?.cover, resource, chosen?.previewUrls, duration || work?.duration, title, player);
  const heading = makeHeading(title, card.dataset.rowKey);
  const label = node("div", "current-label", "当前视频");
  label.append(node("span", "status", state));
  body.append(label, heading);

  let note;
  if (protectedMedia) note = "此播放器使用受保护的视频。";
  else if (resource?.kind === "segment") note = "已定位播放器，目前只能关联到视频分片。";
  else if (resource?.kind === "playlist") note = "此视频通过流媒体清单播放，可复制清单链接。";
  else if (player.linkState === "checking" && resource?.kind !== "file") note = "正在从 TikTok 作品页确认视频链接…";
  else if (!resource) note = "已定位播放器，暂未确认它使用的资源链接。";
  else if (resource.kind === "unknown") note = "已确认视频链接，资源格式暂未识别。";
  if (note) body.append(node("p", "note", note));
  appendControls(body, base, options, key, title, chosen, player.id);
  return card;
}

function otherKey(resource) {
  return (resource.ambiguousTitle ? null : resource.workId) || resource.url;
}

function showResource(base) {
  const card = node("article", "resource");
  const key = otherKey(base);
  card.dataset.rowKey = "other:" + key;
  const chosen = selectedOption(base, base.options, key);
  const resource = chosen?.resource || base;
  const title = otherTitle(base);
  const body = cardLayout(card, base.work?.cover || base.poster, resource, chosen?.previewUrls, base.work?.duration || base.duration, title);
  const heading = makeHeading(title, card.dataset.rowKey);
  body.append(heading);
  appendControls(body, base, base.options, key, base.title || "网页视频", chosen, base.workId);
  return card;
}

function render(player, list, message) {
  renderedView = [player, list, message];
  if (globalThis.VideoLocatorHover.isActive() || globalThis.VideoLocatorPlayer.isOpen()) return;
  const filter = panel.options();
  const allCount = list.length;
  const otherKeys = new Set(list.map(otherKey));
  const present = new Set(["current:" + (player?.id || player?.resource?.url || "current"), ...Array.from(otherKeys,key => "other:" + key)]);
  for (const key of expanded) if (!present.has(key)) expanded.delete(key);
  list = filterList(list, filter);
  const currentKey = player?.id || player?.resource?.url || "current";
  for (const key of selectedQualities.keys()) {
    if (key !== currentKey && !otherKeys.has(key)) selectedQualities.delete(key);
  }
  const rowSignature = item => [item.url, item.title, item.kind, item.ext, item.format, item.bytes, item.evidence, item.poster, item.duration, item.width, item.height];
  const variantSignature = options => options?.map(option => [option.key, option.label, rowSignature(option.resource), option.urls, option.previewUrls]);
  const signature = JSON.stringify([
    player?.id, player?.key, player?.frameId, player?.title, player?.state, player?.width, player?.height,
    player?.duration, player?.protectedMedia, player?.linkState, player?.resource && rowSignature(player.resource),
    player?.poster, player?.work?.cover, player?.work?.duration, variantSignature(player?.options),
    list.map(item => [rowSignature(item), item.workId, item.ambiguousTitle, item.work?.cover, item.work?.duration, variantSignature(item.options)]),
    [...selectedQualities], preference, filter, allCount, message,
  ]);
  if (lastRender === signature) return;
  lastRender = signature;
  resourceOrder = new Map();
  // Keep the discovery order separate from the user's filtered view.
  renderedView[1].forEach((item, index) => {
    resourceOrder.set("url:" + item.url, index);
    if (item.workId && !item.ambiguousTitle) resourceOrder.set("work:" + item.workId, index);
  });
  const openKey = results.querySelector(".resource-menu[open]")?.closest(".resource")?.dataset.rowKey;
  const focused = document.activeElement?.closest(".resource");
  const focusable = "select, button, summary";
  const focusedButton = focused && Array.from(focused.querySelectorAll(focusable)).indexOf(document.activeElement);
  const focusedResource = focused?.dataset.rowKey;
  const scrollTop = results.scrollTop;
  const scrollStart = results.getBoundingClientRect().top;
  const anchor = scrollTop && Array.from(otherList.children).find(row =>
    otherKeys.has(row.dataset.rowKey.slice("other:".length)) && row.getBoundingClientRect().bottom > scrollStart);
  const anchorTop = anchor && anchor.getBoundingClientRect().top;
  const previous = new Map(Array.from(results.querySelectorAll(".resource"), row => [row.dataset.rowKey, row]));
  function reuse(key, spec, create) {
    const old = previous.get(key);
    const fingerprint = JSON.stringify(spec);
    if (old && old.viewFingerprint === fingerprint) return old;
    const row = create();
    row.viewFingerprint = fingerprint;
    const menu = row.querySelector(".resource-menu");
    if (menu && key === openKey) menu.open = true;
    return row;
  }
  const activeCard = !player || message
    ? (message ? node("p", "empty", message) : showCurrent(null))
    : reuse("current:" + currentKey, [player.key, player.frameId, player.state, player.title,
      player.width, player.height, player.duration, player.poster, player.work?.cover, player.work?.duration,
      player.protectedMedia, player.linkState, player.resource && rowSignature(player.resource),
      variantSignature(player.options), preference, selectedQualities.get(currentKey)], () => showCurrent(player));
  activeCard.dataset.resource = "current:" + (player?.resource?.url || "");
  if (current.firstElementChild !== activeCard) current.replaceChildren(activeCard);
  const rows = list.map(resource => {
    const key = otherKey(resource);
    const row = reuse("other:" + key, [rowSignature(resource), resource.work?.cover, resource.work?.duration,
      variantSignature(resource.options), preference, selectedQualities.get(key)], () => showResource(resource));
    row.dataset.resource = resource.url;
    return row;
  });
  const keep = new Set(rows);
  for (const row of Array.from(otherList.children)) if (!keep.has(row)) row.remove();
  rows.forEach((row, index) => {
    if (otherList.children[index] !== row) otherList.insertBefore(row, otherList.children[index] || null);
  });
  others.hidden = !allCount && !filter.files && !filter.query && document.getElementById("search-panel").hidden;
  document.getElementById("no-match").hidden = list.length !== 0;
  count.textContent = list.length === allCount ? String(allCount) : list.length + " / " + allCount;
  if (focusedResource && focusedButton >= 0) {
    Array.from(document.querySelectorAll(".resource"))
      .find(item => item.dataset.rowKey === focusedResource)
      ?.querySelectorAll(focusable)[focusedButton]?.focus({preventScroll: true});
  }
  const nextAnchor = anchor && Array.from(otherList.children).find(row => row.dataset.rowKey === anchor.dataset.rowKey);
  results.scrollTop = nextAnchor
    ? results.scrollTop + nextAnchor.getBoundingClientRect().top - anchorTop
    : scrollTop;
  globalThis.VideoLocatorHover.queueVisible(results);
}

async function scan(force = false) {
  if (scanning || document.hidden) return;
  scanning = true;
  if (force) refresh.disabled = true;
  try {
    if (!target || (sidebar && force)) {
      const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
      if (target && target.id !== tab?.id) { location.reload(); return; }
      target = tab;
    }
    if (!target || !/^https?:/.test(target.url || "")) {
      render(null, [], "请在视频网页点击扩展图标，授权读取当前页面。");
      return;
    }
    const hostname = new URL(target.url).hostname;
    site.textContent = media.isDouyin(hostname) ? "抖音" : media.isTikTok(hostname) ? "TikTok" : hostname;
    site.title = hostname;
    if (media.isVideoSite(hostname)) panel.watch(target.id);
    const previous = lastRender;
    const {player, list, message} = await detector.capture(target, scanCache, force, decodedAudio, resourceOrder);
    render(player, list, message);
    unchanged = lastRender === previous ? unchanged + 1 : 0;
  } catch {
    scanCache.lastInject = 0;
    unchanged++;
    render(null, [], "暂时无法读取此页面。可刷新网页后重新检测。");
  } finally {
    scanning = false;
    refresh.disabled = false;
    results.setAttribute("aria-busy", "false");
    clearTimeout(timeout);
    if (!document.hidden && target?.url && /^https?:/.test(target.url)) {
      timeout = setTimeout(scan, detector.delay(renderedView, unchanged, results.hidden || globalThis.VideoLocatorPlayer.isOpen()));
    }
  }
}

refresh.addEventListener("click", () => {
  clearTimeout(timeout);
  scan(true);
});
results.addEventListener("scroll", () => globalThis.VideoLocatorHover.queueVisible(results), {passive: true});
globalThis.VideoLocatorHover.onRelease(() => {
  if (renderedView) render(...renderedView);
});
globalThis.VideoLocatorHover.onAudio(value => {
  const url = media.httpUrl(value);
  if (!url || decodedAudio.has(url)) return;
  decodedAudio.add(url);
  if (decodedAudio.size > 96) decodedAudio.delete(decodedAudio.values().next().value);
  if (target?.id !== undefined) void chrome.runtime.sendMessage({type: "decoded-audio", tabId: target.id, url}).catch(() => {});
  void scan();
});
globalThis.VideoLocatorPlayer.onClose(() => {
  if (renderedView) render(...renderedView);
  globalThis.VideoLocatorHover.queueVisible(results);
});
function wake() {
  if (document.hidden || scanning) return;
  clearTimeout(timeout);
  unchanged = 0;
  void scan();
}
document.addEventListener("visibilitychange", () => {
  clearTimeout(timeout);
  if (!document.hidden) wake();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && target && changes["video:" + target.id] && unchanged >= 3 && !results.hidden) wake();
});
const dock = document.getElementById("open-sidebar");
dock.hidden = sidebar || !chrome.sidePanel?.open;
dock.onclick = async () => {
  try {
    await chrome.sidePanel.open({windowId: target?.windowId ?? chrome.windows.WINDOW_ID_CURRENT});
    window.close();
  } catch { report("未能打开侧边栏，请在浏览器侧边栏中选择视频定位器。"); }
};
if (sidebar) {
  // A fresh document drops the old tab's preview ports, buffers and pending scan.
  chrome.tabs.onActivated.addListener(info => {
    if (target && info.windowId === target.windowId && info.tabId !== target.id) location.reload();
  });
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (target?.id !== id) return;
    if (change.status === "loading" || (tab.url && !target.url)) location.reload();
    else if (change.status === "complete" || change.url) wake();
  });
  chrome.tabs.onReplaced.addListener((next, last) => {
    if (target?.id === last) location.reload();
  });
}
filenameSettingsReady.then(() => scan(true));
