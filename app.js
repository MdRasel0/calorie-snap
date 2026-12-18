(() => {
  const $ = (i) => document.getElementById(i);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n = (v) => Math.round(+v || 0);
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, k) => { const d = parse(s); d.setDate(d.getDate() + k); return ymd(d); };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

  // ---------- state ----------
  let cfg = ls.get("cs-cfg", { api: "", token: "" });
  let log = ls.get("cs-log", { goal: 2000, days: {} });
  let pending = ls.get("cs-pending", []); // ops not yet sent to server
  let blob = null, result = null, day = ymd(new Date()), range = 7;

  const saveLocal = () => { ls.set("cs-log", log); ls.set("cs-pending", pending); };
  const setSync = (t, bad) => { $("sync").textContent = t; $("sync").style.fontWeight = bad ? 600 : 400; };

  // ---------- API ----------
  async function api(method, path, body) {
    if (!cfg.api || !cfg.token) throw new Error("Open Settings and add your API URL and token.");
    const r = await fetch(cfg.api.replace(/\/+$/, "") + path, {
      method,
      headers: { Authorization: "Bearer " + cfg.token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || `Request failed (${r.status})`), { status: r.status });
    return data;
  }

  // Apply an op locally (optimistic), queue it, then try to flush.
  function applyOp(op) {
    if (op.t === "add") (log.days[op.date] ||= []).push(op.entry);
    if (op.t === "del") {
      log.days[op.date] = (log.days[op.date] || []).filter((e) => e.id !== op.id);
      if (!log.days[op.date].length) delete log.days[op.date];
    }
    if (op.t === "goal") log.goal = op.goal;
    pending.push(op);
    saveLocal();
    renderLog();
    sync();
  }

  let syncing = false;
  async function sync() {
    if (syncing) return;
    if (!cfg.api || !cfg.token) { setSync("Not connected — open Settings", true); return; }
    syncing = true;
    let ok = false;
    setSync("Syncing…");
    try {
      while (pending.length) {
        const op = pending[0];
        if (op.t === "add") await api("POST", "/log/entry", { date: op.date, entry: op.entry });
        if (op.t === "del") await api("DELETE", "/log/entry", { date: op.date, id: op.id });
        if (op.t === "goal") await api("PUT", "/settings", { goal: op.goal });
        pending.shift();
        saveLocal();
      }
      const server = await api("GET", "/log");
      log = { goal: server.goal || 2000, days: server.days || {} };
      // ops added while the GET was in flight: keep them visible locally
      for (const op of pending) {
        if (op.t === "add" && !(log.days[op.date] || []).some((e) => e.id === op.entry.id)) (log.days[op.date] ||= []).push(op.entry);
        if (op.t === "del") log.days[op.date] = (log.days[op.date] || []).filter((e) => e.id !== op.id);
        if (op.t === "goal") log.goal = op.goal;
      }
      saveLocal();
      renderLog();
      ok = true;
      setSync("Synced " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    } catch (e) {
      setSync((e.status === 401 ? "Wrong token — check Settings" : "Offline — saved on this phone, will sync later") + (pending.length ? ` (${pending.length} pending)` : ""), true);
    } finally {
      syncing = false;
    }
    if (ok && pending.length) setTimeout(sync, 300);
  }
  addEventListener("online", sync);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });

  // ---------- settings ----------
  const dlg = $("set");
  function openSettings() { $("api").value = cfg.api; $("tok").value = cfg.token; dlg.showModal(); }
  $("openSet").addEventListener("click", openSettings);
  dlg.addEventListener("close", () => {
    if (dlg.returnValue !== "save") return;
    cfg = { api: $("api").value.trim(), token: $("tok").value.trim() };
    ls.set("cs-cfg", cfg);
    sync();
  });

  // ---------- photo ----------
  const ready = () => { $("go").disabled = !blob; };
  async function shrink(file) {
    try {
      const img = await createImageBitmap(file);
      const sc = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
    } catch {
      return file; // e.g. HEIC the browser can't decode; send as is
    }
  }
  async function pick(f) {
    if (!f || !f.type.startsWith("image/")) return;
    $("status").textContent = "";
    blob = await shrink(f);
    $("drop").querySelector("img")?.remove();
    const im = new Image(); im.src = URL.createObjectURL(blob); im.alt = "Your meal";
    $("drop").appendChild(im); $("hint").hidden = true;
    ready();
  }
  $("file").addEventListener("change", (e) => pick(e.target.files[0]));
  $("drop").addEventListener("dragover", (e) => e.preventDefault());
  $("drop").addEventListener("drop", (e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); });
  $("clear").addEventListener("click", () => {
    blob = null; result = null; $("file").value = "";
    $("drop").querySelector("img")?.remove(); $("hint").hidden = false;
    $("out").hidden = true; $("empty").hidden = false; $("status").textContent = ""; ready();
  });

  const toB64 = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(b); });

  $("go").addEventListener("click", async () => {
    if (!blob) return;
    $("go").disabled = true;
    $("status").textContent = "Analyzing your meal…";
    try {
      const r = await api("POST", "/analyze", { image: await toB64(blob), mediaType: blob.type || "image/jpeg", note: $("note").value.trim() });
      result = { ...r, items: (r.items || []).map((i) => ({ ...i, q: 1 })) };
      $("status").textContent = result.items.length ? `Confidence: ${result.confidence}` : "";
      renderResult();
    } catch (e) {
      $("status").innerHTML = `<span class="err">${esc(e.message)}</span>`;
      if (!cfg.api || e.status === 401) openSettings();
    }
    ready();
  });

  // ---------- result ----------
  const sums = (items) => items.reduce((a, i) => {
    const q = i.q ?? 1;
    return { k: a.k + i.kcal * q, p: a.p + i.protein * q, c: a.c + i.carbs * q, f: a.f + i.fat * q };
  }, { k: 0, p: 0, c: 0, f: 0 });

  function renderResult() {
    $("empty").hidden = true; $("out").hidden = false;
    const s = sums(result.items);
    $("total").textContent = n(s.k);
    $("mac").innerHTML = [["Protein", s.p], ["Carbs", s.c], ["Fat", s.f]].map(([l, v]) => `<div><b>${n(v)} g</b><span>${l}</span></div>`).join("");
    $("items").innerHTML = result.items.length ? result.items.map((i, x) => `<div class="item"><div><div class="n">${esc(i.name)}</div><div class="d">${esc(i.portion)} · ~${n(i.grams * i.q)} g · P ${n(i.protein * i.q)} C ${n(i.carbs * i.q)} F ${n(i.fat * i.q)}</div></div><div><div class="k">${n(i.kcal * i.q)}</div><div class="qty"><button data-x="${x}" data-d="-0.5" aria-label="Less">−</button><span>${i.q}×</span><button data-x="${x}" data-d="0.5" aria-label="More">+</button></div></div></div>`).join("") : '<p class="empty">No food detected.</p>';
    $("tip").textContent = result.tip || "";
    $("add").hidden = !result.items.length;
    $("add").textContent = day === ymd(new Date()) ? "Add to today's log" : `Add to ${$("dlabel").textContent}`;
  }
  $("items").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const i = result.items[b.dataset.x]; i.q = Math.max(0.5, i.q + +b.dataset.d); renderResult();
  });
  $("add").addEventListener("click", () => {
    const s = sums(result.items);
    applyOp({
      t: "add", date: day,
      entry: {
        id: uid(),
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        name: result.items.map((i) => i.name).join(", "),
        kcal: n(s.k), protein: n(s.p), carbs: n(s.c), fat: n(s.f),
        items: result.items.map(({ name, portion, grams, kcal, protein, carbs, fat, q }) => ({ name, portion, grams: n(grams * q), kcal: n(kcal * q), protein: n(protein * q), carbs: n(carbs * q), fat: n(fat * q) })),
      },
    });
    $("add").textContent = "Added ✓";
  });

  // ---------- day log ----------
  const dayTotal = (d) => sums(log.days[d] || []);
  function label(d) {
    const t = ymd(new Date());
    if (d === t) return "Today";
    if (d === addDays(t, -1)) return "Yesterday";
    return parse(d).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  }
  $("prev").addEventListener("click", () => { day = addDays(day, -1); renderLog(); });
  $("next").addEventListener("click", () => { if (day < ymd(new Date())) { day = addDays(day, 1); renderLog(); } });
  $("entries").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-id]"); if (!b) return;
    applyOp({ t: "del", date: day, id: b.dataset.id });
  });
  let gt;
  $("goal").addEventListener("input", () => {
    clearTimeout(gt);
    gt = setTimeout(() => { const g = Math.round(+$("goal").value); if (g >= 500 && g <= 8000 && g !== log.goal) applyOp({ t: "goal", goal: g }); }, 700);
  });

  function renderLog() {
    const g = log.goal || 2000, s = dayTotal(day), list = log.days[day] || [];
    $("dlabel").textContent = label(day);
    $("next").disabled = day >= ymd(new Date());
    $("dtotal").textContent = n(s.k);
    $("fill").style.width = Math.min(100, (s.k / g) * 100) + "%";
    $("dbar").classList.toggle("over", s.k > g);
    $("dmac").innerHTML = `<span>Protein ${n(s.p)} g</span><span>Carbs ${n(s.c)} g</span><span>Fat ${n(s.f)} g</span>`;
    if (document.activeElement !== $("goal")) $("goal").value = g;
    $("left").textContent = s.k <= g ? `· ${n(g - s.k)} left` : `· ${n(s.k - g)} over`;
    $("entries").innerHTML = list.length
      ? list.map((e) => `<div class="ent"><span>${esc(e.time)} · ${esc(e.name)}<small>P ${n(e.protein)} · C ${n(e.carbs)} · F ${n(e.fat)}</small></span><span style="white-space:nowrap">${n(e.kcal)} kcal<button data-id="${esc(e.id)}" aria-label="Remove">✕</button></span></div>`).join("")
      : '<p style="opacity:.8">No meals logged.</p>';
    if (result) renderResult();
    renderTrends();
  }

  // ---------- trends ----------
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    range = +b.dataset.r;
    document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    renderTrends();
  });
  $("chart").addEventListener("click", (e) => { const c = e.target.closest(".c"); if (c) { day = c.dataset.d; renderLog(); } });

  function renderTrends() {
    const g = log.goal || 2000, today = ymd(new Date());
    const ds = Array.from({ length: range }, (_, i) => addDays(today, i - range + 1));
    const vals = ds.map((d) => dayTotal(d).k);
    const logged = vals.filter((v) => v > 0);
    const avg = logged.length ? logged.reduce((a, b) => a + b, 0) / logged.length : 0;
    const onTarget = logged.filter((v) => v <= g).length;
    let streak = 0;
    for (let d = today; (log.days[d] || []).length; d = addDays(d, -1)) streak++;
    $("stats").innerHTML = [[n(avg), "avg kcal/day"], [`${onTarget}/${logged.length}`, "days within goal"], [streak, "day logging streak"]]
      .map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join("");
    const max = Math.max(g * 1.25, ...vals);
    $("chart").innerHTML = ds.map((d, i) => `<div class="c${vals[i] > g ? " over" : ""}${d === day ? " sel" : ""}" data-d="${d}" title="${esc(label(d))}: ${n(vals[i])} kcal"><i style="height:${(vals[i] / max) * 100}%"></i></div>`).join("")
      + `<div class="gl" style="bottom:${(g / max) * 100}%"><span>Goal ${g}</span></div>`;
    $("clab").innerHTML = `<span>${esc(label(ds[0]))}</span><span>Today</span>`;
  }

  // ---------- backup ----------
  $("export").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }));
    a.download = `calorie-snap-backup-${ymd(new Date())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("import").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const b = JSON.parse(await f.text());
      if (!b || typeof b.days !== "object") throw new Error();
      // merge: keep existing, add missing entries by id
      for (const [d, list] of Object.entries(b.days)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Array.isArray(list)) continue;
        const have = new Set((log.days[d] || []).map((x) => x.id));
        list.filter((x) => x && !have.has(x.id)).forEach((x) => applyOp({ t: "add", date: d, entry: { ...x, id: x.id || uid() } }));
      }
      setSync("Backup imported");
    } catch {
      setSync("That file is not a Calorie Snap backup", true);
    }
    e.target.value = "";
  });

  // ---------- start ----------
  renderLog();
  if (!cfg.api) openSettings(); else sync();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
