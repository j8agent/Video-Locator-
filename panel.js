const panel = (() => {
  const $ = id => document.getElementById(id);
  const paths = {
    dock: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M15 4v16",
    check: "M4 12l5 5L20 6",
    list: "M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
    settings: "M3 6h6m6 0h6M3 18h2m6 0h10M15 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M11 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    refresh: "M21 4v6h-6M20.5 9a9 9 0 1 0-.5 7",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    download: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
    copy: "M10 14l4-4M12 6l2-2a4.25 4.25 0 0 1 6 6l-3 3a4 4 0 0 1-5 1M12 18l-2 2a4.25 4.25 0 0 1-6-6l3-3a4 4 0 0 1 5-1",
    more: "M5 12h.1M12 12h.1M19 12h.1",
    play: "M7 4l13 8-13 8z",
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name]);
    path.setAttribute("stroke-width", name === "more" ? "3.4" : "1.9");
    svg.append(path);
    return svg;
  }
  for (const element of document.querySelectorAll("[data-icon]")) element.prepend(icon(element.dataset.icon));

  let tasks = [], watched, revision = 0, timer, isSite = false;
  const active = job => ["loading", "reading", "saving"].includes(job.state);
  const error = job => ["failed", "interrupted"].includes(job.state);
  const list = $("task-list");
  function progress(bar, job) {
    const {received = 0, total = 0} = job.progress || {};
    bar.className = "task-progress";
    bar.hidden = !active(job);
    if (total > 0) {
      bar.max = total;
      bar.value = received;
    } else bar.removeAttribute("value");
  }
  function amount(job) {
    const {received = 0, total = 0} = job.progress || {};
    if (job.state !== "reading" || !job.progress) return job.message;
    return (fileSize(received) || "0 B") + (total > 0
      ? " / " + fileSize(total) + " · " + Math.floor(received / total * 100) + "%" : " 已读取");
  }
  function drawTasks() {
    clearTimeout(timer);
    const now = Date.now();
    const recent = tasks.filter(job => now - job.updated < 600_000);
    const busy = recent.filter(active).sort((a,b) => a.started - b.started);
    const done = recent.filter(job => !active(job)).sort((a,b) => b.updated - a.updated);
    const problems = done.filter(error).length;
    const status = $("download-status");
    const latest = done[0];
    const showLatest = latest && now - latest.updated < 6500;
    const badge = $("badge");
    badge.hidden = !busy.length && !problems;
    badge.textContent = problems ? "!" : String(busy.length);
    badge.classList.toggle("failed", !!problems);
    status.hidden = $("results").hidden || (!busy.length && !showLatest);
    if (!status.hidden) {
      const job = busy[0] || latest;
      const label = busy.length > 1 ? busy.length + " 项下载中" : busy.length
        ? "下载中 · " + amount(job) : latest.message;
      const button = $("download-message");
      button.textContent = label + (busy.length && problems ? " · " + problems + " 项失败" : "");
      button.title = "查看下载任务";
      progress($("download-progress"), job);
      $("download-progress").hidden ||= busy.length > 1;
    }
    if (!$("tasks").hidden) {
      $("task-hint").textContent = isSite ? "当前标签页最近 10 分钟的任务。读取完成前请保留原网页。"
        : "普通网页的下载进度请在浏览器下载列表中查看。";
      const existing = new Map(Array.from(list.children, row => [row.dataset.job, row]));
      const rows = [...busy, ...done].map(job => {
        const row = existing.get(job.jobId) || node("article", "task");
        row.dataset.job = job.jobId;
        const oldBar = row.querySelector("progress");
        const heading = row.querySelector(".line") || node("div", "line");
        const name = node("strong", "", job.filename || "网页视频");
        name.title = name.textContent;
        const states = {loading:"准备中", reading:"读取中", saving:"保存中", complete:"已保存", failed:"失败", interrupted:"已中断"};
        heading.replaceChildren(name, node("span", error(job) ? "failed" : "", states[job.state]));
        const bar = oldBar || node("progress");
        bar.setAttribute("aria-label", name.textContent);
        progress(bar, job);
        if (!oldBar) row.append(heading, bar, node("p", "metadata"));
        const note = row.querySelector(".metadata");
        note.hidden = ["complete", "saving"].includes(job.state);
        note.textContent = note.hidden ? "" : amount(job);
        return row;
      });
      if (!rows.length) rows.push(node("p", "empty", "暂无下载任务"));
      const keep = new Set(rows);
      for (const row of Array.from(list.children)) if (!keep.has(row)) row.remove();
      rows.forEach((row, index) => {
        if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
      });
    }
    if (recent.length) {
      const expire = Math.min(...recent.map(job => job.updated + 600_000));
      timer = setTimeout(drawTasks, Math.max(20, Math.min(expire, showLatest ? latest.updated + 6500 : Infinity) - now));
    }
  }
  function watch(tabId) {
    if (watched === tabId) return;
    isSite = true;
    watched = tabId;
    const key = "site-download:" + tabId;
    const check = ++revision;
    chrome.storage.session.get(key).then(saved => {
      if (check !== revision) return;
      tasks = Array.isArray(saved[key]) ? saved[key] : [];
      drawTasks();
    }).catch(() => {});
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes["site-download:" + watched];
    if (area !== "session" || !change) return;
    revision++;
    tasks = Array.isArray(change.newValue) ? change.newValue : [];
    drawTasks();
  });
  function show(view) {
    for (const id of ["results","filename-settings","tasks"]) $(id).hidden = id !== view;
    for (const id of ["filename-settings-toggle","tasks-toggle"]) {
      $(id).setAttribute("aria-expanded", String($(id).getAttribute("aria-controls") === view));
    }
    drawTasks();
    globalThis.VideoLocatorHover.queueVisible($("results"));
  }
  $("tasks-toggle").onclick = () => show($("tasks").hidden ? "tasks" : "results");
  $("download-message").onclick = () => show("tasks");
  $("return-results").onclick = () => show("results");
  const search = $("search"), sort = $("sort"), files = $("files-only");
  const options = () => ({query: search.value.trim().toLowerCase(), sort: sort.value, files: files.checked});
  function restore(layout) {
    if (!layout) return;
    files.checked = !!layout.files;
    sort.value = ["size","duration"].includes(layout.sort) ? layout.sort : "default";
    search.value = typeof layout.query === "string" ? layout.query.slice(0, 120) : "";
    const open = !!(layout.open || search.value || sort.value !== "default");
    $("search-panel").hidden = !open;
    $("search-toggle").setAttribute("aria-expanded", String(open));
  }
  function persist() {
    const layout = {files: files.checked, sort: sort.value, query: search.value.slice(0,120), open: !$("search-panel").hidden};
    if (!chrome.extension?.inIncognitoContext) void chrome.storage.local.set({layout}).catch(() => {});
  }
  function update() {
    persist();
    $("results").scrollTop = 0;
    if (renderedView) render(...renderedView);
  }
  function reset() {
    search.value = "";
    sort.value = "default";
    files.checked = false;
    update();
  }
  function toggleSearch() {
    const open = $("search-panel").hidden;
    $("search-toggle").setAttribute("aria-expanded", String(open));
    $("search-panel").hidden = !open;
    if (open) { search.focus(); persist(); }
    else {
      search.value = "";
      sort.value = "default";
      $("search-toggle").focus();
      update();
    }
  }
  $("search-toggle").onclick = toggleSearch;
  $("clear-filter").onclick = $("reset-filter").onclick = reset;
  search.oninput = sort.onchange = files.onchange = update;

  function closeMenu(except) {
    for (const menu of document.querySelectorAll(".resource-menu[open]")) {
      if (menu !== except) menu.open = false;
    }
  }
  document.addEventListener("click", event => closeMenu(event.target.closest(".resource-menu")), true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || globalThis.VideoLocatorPlayer.isOpen()) return;
    const menu = document.querySelector(".resource-menu[open]");
    if (menu) {
      menu.open = false;
      menu.querySelector("summary").focus();
    } else if (!$("results").hidden && !$("search-panel").hidden) toggleSearch();
    else if ($("results").hidden) show("results");
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {watch, show, options, icon, restore};
})();
