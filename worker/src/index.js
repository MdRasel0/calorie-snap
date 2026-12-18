// Calorie Snap API — Cloudflare Worker
// - POST /analyze      food photo -> calories/macros via Anthropic API (key stays here)
// - GET  /log          full log { goal, days: { "YYYY-MM-DD": [entry] } }
// - POST /log/entry    { date, entry }      add one meal
// - DELETE /log/entry  { date, id }         remove one meal
// - PUT  /settings     { goal }             daily calorie goal
// Auth: "Authorization: Bearer <APP_TOKEN>" on every request.

const LOG_KEY = "log";
const MAX_IMAGE_B64 = 6_000_000; // ~4.5 MB image

const PROMPT = (note) => `You are a nutrition expert. Look at the attached food photo and identify every distinct food or drink item visible. Recognise South Asian / Bangladeshi dishes accurately when present (e.g. bhat, dal, bhorta, biryani, khichuri, paratha, fish curry). Estimate the portion size in household units and grams, then calories and macros for that portion, including likely cooking oil.
${note ? `Extra details from the user: "${note.slice(0, 300)}"` : ""}
If the image has no food, return an empty items array and explain in "tip".
Reply with JSON only, no prose, no code fences, in this exact shape:
{"items":[{"name":string,"portion":string,"grams":number,"kcal":number,"protein":number,"carbs":number,"fat":number}],"confidence":"low"|"medium"|"high","tip":string}
"tip" is one short sentence about accuracy or a healthier swap.`;

function cors(env, origin) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = allowed.length === 0 || allowed.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin || "*" : allowed[0],
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization,Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

const json = (data, status, headers) =>
  new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const isDate = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
const num = (v) => (Number.isFinite(+v) ? Math.max(0, Math.round(+v * 10) / 10) : 0);

async function readLog(env) {
  return (await env.LOGS.get(LOG_KEY, "json")) || { goal: 2000, days: {} };
}
async function writeLog(env, log) {
  log.updated = new Date().toISOString();
  await env.LOGS.put(LOG_KEY, JSON.stringify(log));
  return log;
}

function parseModelJson(text) {
  const t = text.replace(/```(?:json)?/g, "").trim();
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s < 0 || e < s) throw new Error("No JSON in model reply");
  const r = JSON.parse(t.slice(s, e + 1));
  return {
    items: (Array.isArray(r.items) ? r.items : []).slice(0, 30).map((i) => ({
      name: String(i.name || "Food").slice(0, 80),
      portion: String(i.portion || "").slice(0, 80),
      grams: num(i.grams), kcal: num(i.kcal), protein: num(i.protein), carbs: num(i.carbs), fat: num(i.fat),
    })),
    confidence: ["low", "medium", "high"].includes(r.confidence) ? r.confidence : "medium",
    tip: String(r.tip || "").slice(0, 300),
  };
}

async function analyze(req, env) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.image !== "string") return [{ error: "image (base64) is required" }, 400];
  if (body.image.length > MAX_IMAGE_B64) return [{ error: "Image too large" }, 413];
  const mediaType = ["image/jpeg", "image/png", "image/webp"].includes(body.mediaType) ? body.mediaType : "image/jpeg";

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.MODEL || "claude-sonnet-5-5",
      max_tokens: 1500,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: body.image } },
          { type: "text", text: PROMPT(typeof body.note === "string" ? body.note : "") },
        ],
      }],
    }),
  });
  if (!res.ok) {
    const detail = await res.text();
    console.log("anthropic error", res.status, detail.slice(0, 500));
    return [{ error: res.status === 429 ? "AI is busy, try again in a moment" : "AI request failed" }, 502];
  }
  const out = await res.json();
  const text = (out.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  try {
    return [parseModelJson(text), 200];
  } catch {
    return [{ error: "Could not read AI result, try again" }, 502];
  }
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const h = cors(env, origin);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });

    const url = new URL(req.url);
    if (url.pathname === "/health") return json({ ok: true }, 200, h);

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!env.APP_TOKEN || !safeEqual(token, env.APP_TOKEN)) return json({ error: "Unauthorized" }, 401, h);

    try {
      const route = `${req.method} ${url.pathname}`;

      if (route === "POST /analyze") {
        const [data, status] = await analyze(req, env);
        return json(data, status, h);
      }

      if (route === "GET /log") return json(await readLog(env), 200, h);

      if (route === "POST /log/entry") {
        const { date, entry } = (await req.json().catch(() => ({}))) || {};
        if (!isDate(date) || !entry || typeof entry !== "object") return json({ error: "date and entry required" }, 400, h);
        const log = await readLog(env);
        const list = (log.days[date] ||= []);
        const id = String(entry.id || crypto.randomUUID()).slice(0, 64);
        if (!list.some((e) => e.id === id)) {
          list.push({
            id,
            time: String(entry.time || "").slice(0, 10),
            name: String(entry.name || "Meal").slice(0, 200),
            kcal: num(entry.kcal), protein: num(entry.protein), carbs: num(entry.carbs), fat: num(entry.fat),
            items: Array.isArray(entry.items) ? entry.items.slice(0, 30) : [],
          });
        }
        return json(await writeLog(env, log), 200, h);
      }

      if (route === "DELETE /log/entry") {
        const { date, id } = (await req.json().catch(() => ({}))) || {};
        if (!isDate(date) || !id) return json({ error: "date and id required" }, 400, h);
        const log = await readLog(env);
        if (log.days[date]) {
          log.days[date] = log.days[date].filter((e) => e.id !== id);
          if (!log.days[date].length) delete log.days[date];
        }
        return json(await writeLog(env, log), 200, h);
      }

      if (route === "PUT /settings") {
        const { goal } = (await req.json().catch(() => ({}))) || {};
        const g = Math.round(+goal);
        if (!(g >= 500 && g <= 8000)) return json({ error: "goal must be 500-8000" }, 400, h);
        const log = await readLog(env);
        log.goal = g;
        return json(await writeLog(env, log), 200, h);
      }

      if (route === "PUT /log") {
        // Restore from a backup file: { goal, days }
        const b = await req.json().catch(() => null);
        if (!b || typeof b.days !== "object") return json({ error: "invalid backup" }, 400, h);
        const days = {};
        for (const [d, list] of Object.entries(b.days)) if (isDate(d) && Array.isArray(list)) days[d] = list.slice(0, 100);
        return json(await writeLog(env, { goal: Math.round(+b.goal) || 2000, days }), 200, h);
      }

      return json({ error: "Not found" }, 404, h);
    } catch (e) {
      console.log("error", e && e.stack);
      return json({ error: "Server error" }, 500, h);
    }
  },
};
