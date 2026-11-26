// كود نيمز أونلاين (٣ مراحل) — سيرفر بدون أي مكتبات خارجية (Node.js 18+)
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const BOARDS = require("./boards.js"); // اللوحات الثلاث (نفس الـ PDF)

const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, "index.html");
const ROLES = ["bs", "bo", "rs", "ro"]; // b/r = الفريق، s = مقدم، o = لاعب
const CLUE_NUMS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "∞"];
const GAME_TTL = 6 * 60 * 60 * 1000; // تنحذف الجلسة بعد ٦ ساعات بدون نشاط

const games = new Map(); // code -> game

// ---------- منطق اللعبة ----------
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const other = (t) => (t === "b" ? "r" : "b");
const leftOf = (g, t) => g.keys.filter((k, i) => k === t && !g.rev[i]).length;

function loadStage(stage) {
  const b = BOARDS[stage];
  return { stage, words: [...b.words], keys: [...b.keys], rev: Array(25).fill(false), turn: b.start, phase: "clue", clue: null, left: 0, winner: null, log: [] };
}
function newMatch() {
  return { ...loadStage(0), wins: { b: 0, r: 0 }, history: [] };
}

function newCode() {
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let c;
  do c = Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join("");
  while (games.has(c));
  return c;
}

function roleOf(g, pid) {
  return ROLES.find((r) => g.seats[r] && g.seats[r].pid === pid) || null;
}

// اللي يوصل لكل جوال: المقدم يشوف كل الألوان، اللاعب يشوف الألوان المكشوفة بس
function viewFor(g, pid) {
  const role = roleOf(g, pid);
  const spy = role && role[1] === "s";
  const over = g.phase === "over";
  return {
    code: g.code,
    words: g.words,
    rev: g.rev,
    keys: g.keys.map((k, i) => (spy || over || g.rev[i] ? k : null)),
    turn: g.turn,
    phase: g.phase,
    clue: g.clue,
    left: g.left,
    winner: g.winner,
    log: g.log,
    stage: g.stage,
    stages: BOARDS.length,
    wins: g.wins,
    history: g.history,
    score: { b: leftOf(g, "b"), r: leftOf(g, "r") },
    seats: Object.fromEntries(ROLES.map((r) => [r, g.seats[r] ? { name: g.seats[r].name } : null])),
    me: role,
  };
}

function broadcast(g) {
  g.touched = Date.now();
  for (const c of g.clients) send(c.res, viewFor(g, c.pid));
}
function send(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function act(g, pid, body) {
  const role = roleOf(g, pid);
  const name = String(body.name || "").trim().slice(0, 16) || "لاعب";
  switch (body.type) {
    case "join": {
      if (!ROLES.includes(body.seat)) return "مقعد غير صحيح";
      const s = g.seats[body.seat];
      if (s && s.pid !== pid) return "المقعد محجوز لـ " + s.name;
      if (role) g.seats[role] = null;
      if (role !== body.seat) g.seats[body.seat] = { pid, name };
      return null;
    }
    case "rename":
      if (role) g.seats[role].name = name;
      return null;
    case "clue": {
      if (role !== g.turn + "s" || g.phase !== "clue") return "مو دورك";
      const w = String(body.w || "").trim().slice(0, 30);
      const n = String(body.n);
      if (!w) return "اكتب التلميح";
      if (!CLUE_NUMS.includes(n)) return "رقم غير صحيح";
      if (g.words.some((x, i) => !g.rev[i] && x === w)) return "ما يصير التلميح نفس كلمة على اللوحة";
      g.clue = { w, n, t: g.turn };
      g.phase = "guess";
      g.left = n === "∞" || n === "0" ? 99 : +n + 1;
      g.log = [...g.log, { t: g.turn, w, n }].slice(-40);
      return null;
    }
    case "reveal": {
      const i = body.i;
      if (role !== g.turn + "o" || g.phase !== "guess") return "مو دورك";
      if (!Number.isInteger(i) || i < 0 || i > 24 || g.rev[i]) return "بطاقة غير صحيحة";
      g.rev[i] = true;
      const k = g.keys[i], t = g.turn;
      if (k === "x") win(g, other(t));
      else if (leftOf(g, "b") === 0) win(g, "b");
      else if (leftOf(g, "r") === 0) win(g, "r");
      else if (k === t && --g.left > 0) { /* يكمل التخمين */ }
      else endTurn(g);
      return null;
    }
    case "end":
      if (role !== g.turn + "o" || g.phase !== "guess") return "مو دورك";
      endTurn(g);
      return null;
    case "next":
      if (g.phase !== "over" || g.stage >= BOARDS.length - 1) return "المرحلة ما خلصت";
      Object.assign(g, loadStage(g.stage + 1));
      return null;
    case "new":
      Object.assign(g, newMatch());
      return null;
    default:
      return "طلب غير معروف";
  }
}
function win(g, t) {
  g.phase = "over";
  g.winner = t;
  g.wins[t]++;
  g.history[g.stage] = t;
}
function endTurn(g) {
  g.turn = other(g.turn);
  g.phase = "clue";
  g.left = 0;
  g.clue = null;
}

// ---------- HTTP ----------
function json(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((ok, fail) => {
    let b = "";
    req.on("data", (d) => { b += d; if (b.length > 10000) { fail(new Error("too big")); req.destroy(); } });
    req.on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { fail(e); } });
  });
}
const validPid = (p) => typeof p === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(p);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;

  try {
    // إنشاء جلسة
    if (req.method === "POST" && p === "/api/games") {
      if (games.size > 5000) return json(res, 503, { error: "السيرفر مليان، جرّب بعدين" });
      const code = newCode();
      games.set(code, { code, ...newMatch(), seats: { bs: null, bo: null, rs: null, ro: null }, clients: new Set(), touched: Date.now() });
      return json(res, 200, { code });
    }

    const m = p.match(/^\/api\/games\/([A-Z0-9]{4})\/(events|action)$/);
    if (m) {
      const g = games.get(m[1]);
      if (!g) return json(res, 404, { error: "ما لقيت جلسة بهالكود" });

      // بث مباشر للحالة (Server-Sent Events)
      if (m[2] === "events" && req.method === "GET") {
        const pid = url.searchParams.get("pid");
        if (!validPid(pid)) return json(res, 400, { error: "pid" });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        res.write("retry: 2000\n\n");
        const client = { res, pid };
        g.clients.add(client);
        send(res, viewFor(g, pid));
        req.on("close", () => g.clients.delete(client));
        return;
      }

      if (m[2] === "action" && req.method === "POST") {
        const body = await readBody(req);
        if (!validPid(body.pid)) return json(res, 400, { error: "pid" });
        const err = act(g, body.pid, body);
        if (err) return json(res, 409, { error: err });
        broadcast(g);
        return json(res, 200, { ok: true });
      }
    }

    if (p === "/healthz") return json(res, 200, { ok: true, games: games.size });

    // الصفحة (أي مسار يرجع index.html)
    if (req.method === "GET") {
      return fs.readFile(INDEX, (e, data) => {
        if (e) { res.writeHead(500); return res.end("index.html missing"); }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(data);
      });
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    json(res, 400, { error: "طلب غير صحيح" });
  }
});

// نبضة كل ٢٠ ثانية عشان الاتصال ما ينقطع، وتنظيف الجلسات القديمة
setInterval(() => {
  const now = Date.now();
  for (const [code, g] of games) {
    for (const c of g.clients) c.res.write(": ping\n\n");
    if (now - g.touched > GAME_TTL && g.clients.size === 0) games.delete(code);
  }
}, 20000);

server.listen(PORT, () => console.log(`كود نيمز شغال على البورت ${PORT}`));
