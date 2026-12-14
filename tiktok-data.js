(() => {
  if (globalThis.VideoLocatorTikTokData) return;
  const {httpUrl, isTikTokMediaUrl, classify} = globalThis.VideoLocatorMedia;

  function postId(value) {
    return typeof value === "string" && /^\d{12,22}$/.test(value) ? value : undefined;
  }

  function label(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 4096) : "";
  }

  function readItem(item) {
    const id = postId(item?.id) || postId(item?.aweme_id);
    const video = item?.video;
    if (!id || !video || typeof video !== "object") return null;
    const formats = new Map();
    function collect(address, group) {
      if (!address) return;
      const urls = typeof address === "string" ? [address] : address.UrlList || address.urlList || address.url_list;
      if (!Array.isArray(urls)) return;
      const width = Number(address.Width || address.width || video.width) || 0;
      const height = Number(address.Height || address.height || video.height) || 0;
      const bytes = Number(address.DataSize || address.dataSize || 0) || 0;
      const format = label(address.Format || address.format || video.format).toLowerCase();
      const type = /^(?:mp4|webm)$/.test(format) ? "video/" + format : "";
      for (const value of urls.slice(0, 4)) {
        const url = httpUrl(value);
        if (!isTikTokMediaUrl(url) || !classify(url, type, true) || formats.has(url)) continue;
        formats.set(url, {url, width, height, bytes, type, group});
      }
    }
    collect(video.playAddr || video.play_addr, "default");
    collect(video.PlayAddrStruct || video.playAddrStruct, "default");
    if (Array.isArray(video.bitrateInfo)) {
      for (const variant of video.bitrateInfo.slice(0, 8)) collect(variant?.PlayAddr, "variant");
    }
    const cover = [video.cover, video.originCover, video.dynamicCover].map(httpUrl).find(Boolean);
    return {id, title: label(item.desc), cover, duration: Number(video.duration) || null, variants: [...formats.values()]};
  }

  globalThis.VideoLocatorTikTokData = {postId, label, readItem};
})();
