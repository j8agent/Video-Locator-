(() => {
  const media = globalThis.VideoLocatorMedia;

  function quality(resource) {
    if (resource.width > 0 && resource.height > 0) return Math.min(resource.width, resource.height) + "p";
    return "原始资源";
  }

  function sortChoices(a, b) {
    return (Math.min(b.resource.width || 0, b.resource.height || 0)
      - Math.min(a.resource.width || 0, a.resource.height || 0))
      || a.resource.url.localeCompare(b.resource.url);
  }

  function createCatalog(resources, works, aliases) {
    const byObject = new Map();
    const byWork = new Map();
    for (const resource of resources.values()) {
      const key = media.siteMediaKey(resource.url);
      if (key && !resource.ambiguousTitle) {
        if (!byObject.has(key)) byObject.set(key, []);
        byObject.get(key).push(resource);
      }
      if (resource.workId && !resource.ambiguousTitle) {
        if (!byWork.has(resource.workId)) byWork.set(resource.workId, []);
        byWork.get(resource.workId).push(resource);
      }
    }

    // A signed URL may change while the underlying video object remains identical.
    // Only infer a work from a mirror when its identity is unambiguous.
    function identity(resource) {
      if (resource.ambiguousTitle) return "url:" + resource.url;
      if (resource.workId) return "work:" + resource.workId;
      const object = media.siteMediaKey(resource.url);
      if (!object) return "url:" + resource.url;
      const ids = new Set((byObject.get(object) || []).map(item => item.workId).filter(Boolean));
      if (ids.size === 1) return "work:" + [...ids][0];
      return ids.size ? "url:" + resource.url : "object:" + object;
    }

    function choices(base, workId, active) {
      const candidates = new Map();
      function add(resource, rank) {
        if (resource?.kind !== "file") return;
        const previous = candidates.get(resource.url);
        if (!previous) candidates.set(resource.url, {resource, rank});
        else {
          const better = rank > previous.rank ? resource : previous.resource;
          candidates.set(resource.url, {
            resource: {...better, width: better.width || resource.width || previous.resource.width,
              height: better.height || resource.height || previous.resource.height,
              bytes: better.bytes || resource.bytes || previous.resource.bytes},
            rank: Math.max(previous.rank, rank),
          });
        }
      }
      if (base) add({...base, width: base.width || active?.width, height: base.height || active?.height}, 60);
      for (const item of byWork.get(workId) || []) add(item, 40);
      for (const variant of works.get(workId)?.variants || []) {
        const url = media.httpUrl(variant.url);
        if (!media.isDouyinMediaUrl(url) && !media.isTikTokMediaUrl(url)) continue;
        const key = media.siteMediaKey(url);
        const actual = resources.get(aliases.get(url) || url);
        const received = [actual, ...(byObject.get(key) || [])].find(item =>
          item?.kind === "file" && !item.ambiguousTitle && (!item.workId || item.workId === workId)
        );
        const mime = typeof variant.type === "string" ? variant.type : "";
        const declared = media.classify(url, mime);
        const type = received || declared;
        if (type?.kind !== "file") continue;
        const size = {width: Number(variant.width) || 0, height: Number(variant.height) || 0};
        if (received) add({...received, ...size, bytes: received.bytes || Number(variant.bytes) || 0}, received.evidence === "network" ? 55 : 45);
        add({...type, ...size, url, bytes: actual?.bytes || Number(variant.bytes) || 0,
          evidence: actual?.evidence || "douyin"}, actual?.evidence === "network" ? 55 : 30);
      }
      if (base) {
        const key = media.siteMediaKey(base.url);
        for (const mirror of byObject.get(key) || []) {
          if (mirror.workId && workId && mirror.workId !== workId) continue;
          add({...mirror, width: base.width || active?.width, height: base.height || active?.height}, 36);
        }
      }
      if (candidates.size === 0) return [];
      const groups = new Map();
      for (const item of candidates.values()) {
        const {resource} = item;
        const dimensions = resource.width > 0 && resource.height > 0
          ? resource.width + "x" + resource.height
          : media.siteMediaKey(resource.url) || resource.url;
        const key = resource.ext + ":" + dimensions;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
      const options = Array.from(groups, ([key, group]) => {
        const ordered = group.sort((a, b) => b.rank - a.rank || (b.resource.updated || 0) - (a.resource.updated || 0));
        const resource = ordered[0].resource;
        const previewUrls = [...ordered].sort((a, b) => {
          const aTime = a.resource.evidence === "network" ? a.resource.updated || 0 : 0;
          const bTime = b.resource.evidence === "network" ? b.resource.updated || 0 : 0;
          return bTime - aTime;
        }).slice(0, 4).map(item => item.resource.url);
        return {
          key, resource, label: quality(resource), urls: ordered.slice(0, 4).map(item => item.resource.url), previewUrls,
        };
      }).sort(sortChoices);
      const original = options.find(option => option.label === "原始资源" && option.urls.includes(base?.url));
      const known = options.filter(option => option.label !== "原始资源");
      if (original) return [...known, original];
      return known.length ? known : options.slice(0, 1);
    }

    function others(currentWork, currentUrl, resourceOrder = new Map()) {
      function position(resource) {
        const workRank = resource.ambiguousTitle ? undefined : resourceOrder.get("work:" + resource.workId);
        return Math.min(workRank ?? Infinity, resourceOrder.get("url:" + resource.url) ?? Infinity);
      }
      function displayOrder(a, b) {
        return position(a) - position(b) || (b.updated || 0) - (a.updated || 0);
      }
      const groups = new Map();
      const currentKey = currentUrl && identity(resources.get(currentUrl) || {url: currentUrl});
      for (const resource of resources.values()) {
        if (resource.kind === "segment" || resource.url === currentUrl) continue;
        const key = identity(resource);
        if ((currentWork && key === "work:" + currentWork) ||
            (key === currentKey && (!currentWork || !key.startsWith("work:") || key === "work:" + currentWork))) continue;
        const firstSeen = resource.firstSeen || resource.updated || 0;
        const existing = groups.get(key);
        if (existing) {
          existing.firstSeen = Math.min(existing.firstSeen, firstSeen);
          const score = item => (item.workId ? 4 : 0) + (item.title ? 2 : 0) + (item.kind === "file" ? 1 : 0);
          const diff = score(resource) - score(existing.resource);
          if (diff > 0 || (!diff && displayOrder(resource, existing.resource) < 0)) existing.resource = resource;
        } else {
          groups.set(key, {firstSeen, resource});
        }
      }
      return [...groups.values()].sort((a, b) => b.firstSeen - a.firstSeen)
        .slice(0, media.resourceLimit).map(item => item.resource)
        .sort(displayOrder)
        .map(resource => ({
          ...resource, work: works.get(resource.workId), options: choices(resource, resource.workId),
        }));
    }

    return {choices, others};
  }

  globalThis.VideoLocatorCatalog = {createCatalog};
})();
