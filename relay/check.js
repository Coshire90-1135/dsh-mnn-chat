#!/usr/bin/env node
/*
 * OpenAI/Anthropic中转站 · 连接体检：不用打开浏览器，直接查手机上的 MNN Chat API 通不通
 *
 * 用法:
 *   node check.js 192.168.1.23:8080
 *   node check.js 192.168.1.23:8080 YOUR-API-KEY
 *   node check.js https://192.168.1.23:8080 <key> --insecure
 *
 * 会依次检查：能不能连上 -> 端口开不开 -> /models -> 真正发一次对话
 */
"use strict";

const net = require("node:net");
const os = require("node:os");

const args = process.argv.slice(2);
const insecure = args.includes("--insecure");
if (insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const positional = args.filter((a) => !a.startsWith("--"));
const target = positional[0];
const key = positional[1] || "";

if (!target) {
  console.log("用法: node check.js <手机IP[:端口]> [API Key] [--insecure]");
  console.log("例如: node check.js 192.168.1.23:8080 YOUR-API-KEY");
  process.exit(1);
}

function parse(t) {
  let s = t.trim(), scheme = "http";
  const m = s.match(/^(https?):\/\//i);
  if (m) { scheme = m[1].toLowerCase(); s = s.slice(m[0].length); }
  s = s.replace(/\/+$/, "").replace(/\/v1$/i, "");
  let host = s, port = 8080;
  const i = s.lastIndexOf(":");
  if (i > 0 && /^\d+$/.test(s.slice(i + 1))) { host = s.slice(0, i); port = Number(s.slice(i + 1)); }
  return { scheme, host, port };
}

const { scheme, host, port } = parse(target);
const base = scheme + "://" + host + ":" + port;

function tcp(hostname, p, ms) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    const t0 = Date.now();
    let done = false;
    const fin = (state, err) => { if (done) return; done = true; s.destroy(); resolve({ state, err, ms: Date.now() - t0 }); };
    s.setTimeout(ms);
    s.once("connect", () => fin("OPEN"));
    s.once("timeout", () => fin("TIMEOUT"));
    s.once("error", (e) => fin(e.code === "ECONNREFUSED" ? "REFUSED" : "ERR", e.code));
    s.connect(p, hostname);
  });
}

async function req(label, url, opts) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  const t0 = Date.now();
  try {
    const r = await fetch(url, Object.assign({ signal: ac.signal }, opts));
    const text = await r.text();
    const ms = Date.now() - t0;
    console.log("   " + label + " → HTTP " + r.status + "  (" + ms + "ms)");
    console.log("      " + text.slice(0, 260).replace(/\s+/g, " "));
    return { ok: r.ok, status: r.status, text };
  } catch (e) {
    console.log("   " + label + " → 失败: " + e.name + " " + e.message + "  (" + (Date.now() - t0) + "ms)");
    return { ok: false, status: 0, err: e.message };
  } finally { clearTimeout(timer); }
}

(async () => {
  const ips = [];
  const ifs = os.networkInterfaces();
  for (const n of Object.keys(ifs)) for (const i of ifs[n] || []) if (i.family === "IPv4" && !i.internal) ips.push(i.address);

  console.log("\n目标      : " + base);
  console.log("本机 IP   : " + (ips.join(", ") || "无"));
  const sameNet = ips.some((ip) => ip.split(".").slice(0, 3).join(".") === host.split(".").slice(0, 3).join("."));
  console.log("同网段    : " + (sameNet ? "✓" : "✗ 和手机不在同一个 /24，基本连不上"));
  console.log("");

  console.log("[1/3] TCP 连通性");
  const t = await tcp(host, port, 5000);
  if (t.state === "OPEN") {
    console.log("   ✓ 端口 " + port + " 开放  (" + t.ms + "ms)");
  } else if (t.state === "REFUSED") {
    console.log("   ✗ 连接被拒绝 (ECONNREFUSED, " + t.ms + "ms)");
    console.log("     → 手机是通的，但 " + port + " 端口上没有服务在监听。");
    console.log("       最可能的原因：MNN Chat 的「API 服务」没真正启动。");
    console.log("       请在手机上：① 打开 MNN Chat 并加载一个模型；");
    console.log("                    ② 确认 API 服务开关是打开的；");
    console.log("                    ③ 保持在聊天界面别退到后台，屏幕也别熄。");
    console.log("       注意：只在「API服务设置」里填好参数并不等于服务已启动。");
    process.exit(1);
  } else if (t.state === "TIMEOUT") {
    console.log("   ✗ 超时 (" + t.ms + "ms) —— 没有回应");
    console.log("     → 手机不在这台机器能到达的网络上。检查：");
    console.log("       · 手机和电脑是否连的同一个 Wi-Fi（不是手机热点/访客网络）");
    console.log("       · 路由器是否开了「AP 隔离」");
    console.log("       · 手机 IP 是否变了（在 MNN Chat 里点「自动获取」看当前值）");
    process.exit(1);
  } else {
    console.log("   ✗ 错误: " + t.err);
    process.exit(1);
  }

  console.log("\n[2/3] HTTP 接口");
  const h = { Authorization: "Bearer " + (key || "sk-local") };
  const models = await req("GET  /v1/models", base + "/v1/models", { headers: h });
  if (!models.ok && (models.status === 404 || models.status === 405)) {
    console.log("      （该服务没实现 /models，跳过，直接测对话）");
  } else if (models.status === 401 || models.status === 403) {
    console.log("      → 鉴权没过。手机端开了「启用API Key验证」，把界面上那串 Key 作为第二个参数传进来。");
  }

  console.log("\n[3/3] 对话接口（非流式，只生成几个 token）");
  const chat = await req("POST /v1/chat/completions", base + "/v1/chat/completions", {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json" }, h),
    body: JSON.stringify({ model: "local", messages: [{ role: "user", content: "回复：你好" }], max_tokens: 16, stream: false })
  });

  console.log("\n─────────────────────────────────────");
  if (chat.ok) {
    console.log("✓ 全部打通，可以用 serve.js 起网关了：");
    console.log("    node serve.js " + host + ":" + port);
    console.log("  然后浏览器打开 http://127.0.0.1:8787");
  } else {
    console.log("✗ 对话接口没通，再看上面的报错。");
    if (chat.status === 404) console.log("  404 通常是路径不对：Base URL 记得带 /v1。");
  }
  console.log("");
  process.exit(chat.ok ? 0 : 1);
})();
