// Shared by the popup, side panel and keyboard commands.
globalThis.VideoLocatorDetection = (() => {
const media = globalThis.VideoLocatorMedia;
function resolveVideoSite(player, byUrl, aliases, hostname) {
  const choices = [];
  for (const variant of player?.variants || []) {
    const url = media.httpUrl(variant.url);
    if (!media.isSiteMediaUrl(url, hostname)) continue;
    const stableKey = media.siteMediaKey(url);
    const direct = byUrl.get(aliases.get(url) || url);
    const received = direct || (stableKey && [...byUrl.values()].find(resource =>
      resource.evidence === "network" && !resource.ambiguousTitle
      && (!resource.workId || resource.workId === player.id) && media.siteMediaKey(resource.url) === stableKey
    ));
    const type = typeof variant.type === "string" ? variant.type : "";
    const declared = media.classify(url, type, true);
    const resource = received && received.kind !== "unknown" ? received : declared;
    if (!resource || resource.kind === "segment") continue;
    const width = Number(variant.width) || 0;
    const height = Number(variant.height) || 0;
    const matchingSize = width && height && width === player.width && height === player.height;
    const fromPlayer = variant.group === "definition";
    const score = (resource.kind === "file" ? 32 : 0) + (fromPlayer ? 16 : 0) + (received ? 8 : 0)
      + (matchingSize ? 4 : 0) + (variant.group === "default" ? 2 : 0);
    choices.push({score, resource: {
      ...resource, url: received?.url || url, evidence: fromPlayer ? "definition" : "douyin",
      bytes: received?.bytes || Number(variant.bytes) || 0,
      width: width || (fromPlayer ? player.width : 0), height: height || (fromPlayer ? player.height : 0),
    }});
  }
  return choices.sort((a, b) => b.score - a.score)[0]?.resource || null;
}


function choose(base, options, preference) {
  if (preference !== "auto") {
    const known = options.filter(item => /^\d+p$/.test(item.label));
    if (preference === "best" && known.length) return known[0];
    if (known.length) return known.find(item => parseInt(item.label, 10) <= Number(preference)) || known.at(-1);
  }
  return options.find(option => option.urls.includes(base?.url)) || options[0];
}


async function fingerprint(resource, id, hostname) {
  const service = media.isDouyin(hostname) ? "douyin" : media.isTikTok(hostname) ? "tiktok" : "";
  const token = service && id && !resource.ambiguousTitle ? service + ":" + id
    : media.siteMediaKey(resource.url) || resource.url;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function capture(target, cache = {}, force = true, decodedAudio = new Set(), resourceOrder = new Map()) {
  const hostname = new URL(target.url).hostname;
  cache.missedSnapshots ??= 0;
  cache.lastInject ??= 0;
  function execute(injection) {
    const inject = allFrames => chrome.scripting.executeScript({
      ...injection, target: {tabId: target.id, allFrames},
    });
    if (!cache.frameMode) return inject(false);
    return inject(true).catch(() => {
      cache.frameMode = false;
      return inject(false);
    });
  }

  if (force || Date.now() - cache.lastInject > 5000) {
    cache.frameMode = true;
    // Already-open Douyin tabs may predate this extension version.
    if (media.isDouyin(hostname)) {
      await chrome.scripting.executeScript({
        target: {tabId: target.id, frameIds: [0]},
        world: "MAIN",
        files: ["media.js", "douyin.js"],
      }).catch(() => {});
    } else if (media.isTikTok(hostname)) {
      await execute({world: "MAIN", files: ["media.js", "bridge.js", "tiktok-data.js", "tiktok-feed.js"]}).catch(() => {});
    }
    const files = ["media.js"];
    if (media.isTikTok(hostname)) files.push("tiktok-data.js", "tiktok.js");
    files.push("scanner.js");
    if (media.isVideoSite(hostname)) files.push("site-preview.js");
    const injected = await execute({files});
    cache.activeDocuments = new Set(injected.map(frame => frame.documentId));
    cache.lastInject = Date.now();
  }

  const key = "video:" + target.id;
  const audioKey = "audio:" + target.id;
  const stored = media.isVideoSite(hostname) ? await chrome.storage.session.get([key, audioKey]).catch(() => ({})) : {};
  const recent = (stored[key] || []).filter(item =>
    cache.activeDocuments.has(item.documentId) && Date.now() - item.updated < 300_000
  );
  const lookupUrls = [...new Set([
    ...recent.map(item => item.url),
    ...recent.flatMap(item => item.aliases),
  ])].slice(0, 72);
  const replies = await execute({
    func: async urls => {
      try {
        return {snapshot: await globalThis.videoLocatorSnapshot?.(urls)};
      } catch (error) {
        console.warn("Video Locator: scan failed", error);
        return {failed: true};
      }
    },
    args: [lookupUrls],
  });
  const main = replies.find(frame => frame.frameId === 0)?.result;
  if (!main?.snapshot) {
    cache.lastInject = 0;
    cache.missedSnapshots++;
    const message = main?.failed
      ? "视频检测遇到错误。可点右上角重新检测。"
      : cache.missedSnapshots === 1 ? "页面正在切换，正在重新检测…" : "暂时无法连接页面。请刷新网页后重新检测。";
    return {player: null, list: [], message};
  }
  cache.missedSnapshots = 0;
  const snapshots = replies.filter(frame => frame.result?.snapshot)
    .map(frame => ({...frame, result: frame.result.snapshot}));
  const ids = new Set(snapshots.map(frame => frame.documentId));
  const network = recent.filter(item => ids.has(item.documentId));
  const aliases = new Map(network.flatMap(item => item.aliases.map(url => [url, item.url])));
  const audioUrls = new Set(decodedAudio);
  for (const item of stored[audioKey] || []) {
    if (!ids.has(item.documentId) || Date.now() - item.updated >= 300_000) continue;
    for (const url of [item.url, ...item.aliases]) audioUrls.add(url);
  }
  for (const {result} of snapshots) {
    for (const url of result.audioUrls || []) audioUrls.add(url);
  }
  for (const [alias, url] of aliases) {
    if (audioUrls.has(alias)) audioUrls.add(url);
  }
  const isVideoUrl = value => {
    const url = media.httpUrl(value);
    return url && !media.audioOnly(url) && !audioUrls.has(url) && !audioUrls.has(aliases.get(url));
  };
  const players = snapshots.flatMap(({frameId, result}) =>
    (result?.players || []).map(player => ({...player, frameId}))
  );
  const chosen = media.selectPlayer(players);
  const pageResources = snapshots.flatMap(item => item.result?.resources || []);
  const byUrl = media.combineResources([...pageResources.map(item =>
    ({...item, url: aliases.get(media.httpUrl(item.url)) || item.url})
  ), ...network].filter(resource => isVideoUrl(resource.url)));
  const named = new Map();
  const works = new Map();
  for (const frame of snapshots) {
    for (const work of frame.result?.works || []) {
      if (!works.has(work.id)) works.set(work.id, {...work, variants: work.variants.filter(item => isVideoUrl(item.url))});
    }
    for (const match of frame.result?.titles || []) {
      const url = aliases.get(match.url) || match.url;
      if (!named.has(url)) named.set(url, new Map());
      named.get(url).set(match.id, match.title);
    }
  }
  for (const [url, titles] of named) {
    const resource = byUrl.get(url);
    if (!resource || resource.ambiguousTitle || titles.size !== 1) continue;
    const [[id, title]] = titles;
    if (!resource.workId || resource.workId === id) {
      resource.workId = id;
      if (title) resource.title = title;
    }
  }
  let player = chosen;
  if (player) {
    player = {...player, variants: player.variants?.filter(item => isVideoUrl(item.url))};
    if (player.resource && !isVideoUrl(player.resource.url)) player.resource = null;
  }
  if (player?.resource) {
    const url = aliases.get(player.resource.url) || player.resource.url;
    player = {...player, resource: byUrl.get(url) || player.resource};
  }
  if (player && !player.protectedMedia
      && (!player.resource || (media.isTikTok(hostname) && player.resource.kind === "unknown"))) {
    const resource = resolveVideoSite(player, byUrl, aliases, hostname);
    if (resource && (!player.resource || resource.kind !== "unknown")) {
      player = {...player, resource};
    }
  }
  const catalog = globalThis.VideoLocatorCatalog.createCatalog(byUrl, works, aliases);
  if (player) {
    player.work = works.get(player.id);
    player.options = player.protectedMedia ? [] : catalog.choices(player.resource, player.id, player);
  }
  const list = catalog.others(player?.id, player?.resource?.url, resourceOrder);
  return {player, list};
}

function delay(view, unchanged, covered) {
  if (covered) return 4000;
  const player = view?.[0];
  if (player?.linkState === "checking" || player?.state === "缓冲中") return 650;
  if (player?.state === "正在播放" || unchanged < 3) return 850;
  return unchanged < 8 ? 1800 : 3500;
}
return {capture, choose, fingerprint, delay};
})();
