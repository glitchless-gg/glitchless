// Glitchless for Clay Engine. Copy this module into your game and call init once.
// Clay calls update in every reachable module. Never call it from the game's update.
import { process, renderer, storage } from "clay";
import { MathUtils } from "three";

export type Options = {
    service: string;
    intake: string;
    clientToken: string;
    version: string;
    env: string;
    sessionType?: string;
    privacy?: string;
    targetFps?: number;
    enabled?: boolean;
    optIn?: boolean;
};

const PID = "glitchless.player_id";
const ENABLED = "glitchless.enabled";
let config: Options | null = null;
let session = "";
let active = false;
let url = "";
let envelope = "";
let started = 0;
let full = false;
let budget = 1000 / 60;
let level: string | null = null;
let attempt = false;
let levelAt = 0;

function id(prefix: string, size: number): string {
    return prefix + MathUtils.generateUUID().replaceAll("-", "").toLowerCase().slice(0, size);
}

// In Clay, slicing through a surrogate pair throws. Limit input at code point boundaries.
function cut(text: string, limit: number): string {
    if (text.length <= limit) return text;
    let out = "";
    for (const ch of text) {
        if (out.length + ch.length > limit) break;
        out += ch;
    }
    return out;
}

// The current session keeps its ID. The next launch will make a fresh one.
export function resetInstallId(): void {
    try {
        storage.remove(PID);
    } catch (err) {
        console.warn("Glitchless could not remove the saved player ID.");
    }
}

function installId(privacy: string): string | null {
    if (privacy === "anonymous") {
        resetInstallId();
        return null;
    }
    try {
        const old = storage.get<string>(PID, "");
        if (old.length === 14 && old.match(/^p_[a-z0-9]+$/)) return old;
        const fresh = id("p_", 12);
        storage.set<string>(PID, fresh);
        return fresh;
    } catch (err) {
        // A read-only or corrupt save must never stop the game.
        return null;
    }
}

// Clay can stringify fixed records, but not heterogeneous event arrays or
// dictionaries. Only join serialized records. All user strings go through JSON.
function fields(record: string): string {
    return record.slice(1, -1);
}

export function init(options: Options): void {
    if (config || options.enabled === false || process.argv.slice(2).includes("--glitchless-off")) return;
    const intake = options.intake;
    if (!intake || !options.service || options.service.length > 128) return;
    const token = options.clientToken;
    if (token.startsWith("gl_sk_") || token.startsWith("gl_ws_") || !token.match(/^[a-zA-Z0-9_.~-]+$/)) {
        console.warn("Glitchless needs a public client token.");
        return;
    }
    url = (intake.endsWith("/") ? intake.slice(0, -1) : intake) + "/v1/intake?token=" + token;
    config = options;
    try {
        if (!storage.get<boolean>(ENABLED, options.optIn !== true)) return;
    } catch (err) {
        // If we can't tell whether the player opted out, don't collect.
        return;
    }
    begin(options);
}

export function isEnabled(): boolean {
    return active;
}

export function setEnabled(on: boolean): void {
    if (!config) return;
    try {
        storage.set<boolean>(ENABLED, on);
    } catch (err) {
        console.warn("Glitchless could not save the player's choice for next time.");
    }
    if (on) {
        if (!active && !session) begin(config);
        return;
    }
    active = false;
    closeWindow();
    events.length = 0;
    batches.length = 0;
    sending = false;
    nextTry = failures = 0;
    session = envelope = "";
    level = null;
    attempt = false;
    previous = 0;
    resetInstallId();
}

function begin(options: Options): void {
    const privacy = options.privacy === "install" || options.privacy === "full" ? options.privacy : "anonymous";
    full = privacy === "full";
    const hz = options.targetFps ?? 60;
    if (hz >= 1 && hz <= 1000) budget = 1000 / hz;
    // Page tests replay the same UUID sequence on every launch. Wall time
    // separates runs without changing the game simulation or the saved player ID.
    session = id("s_", 16) + "_" + Date.now();
    envelope = fields(JSON.stringify({
        service: options.service, env: cut(options.env, 128), version: cut(options.version, 128),
        sdk: "glitchless-clay/0.1.1", session_id: session, player_id: installId(privacy),
    }));
    started = performance.now();
    startup = true;
    active = true;
    emit("session_start", JSON.stringify({
        privacy, session_type: cut(options.sessionType || (import.meta.env.DEV ? "tester" : "user"), 32),
        device: { browser: "Clay" }, engine: { name: "clay" },
    }));
    sendBatch();
}

// A single in-flight request, bounded in-memory backlog and immutable retries.
// Clay resumes fetch callbacks before update on a later frame, even after endSession.
const events: string[] = [];
const batches: string[] = [];
let sending = false;
let failures = 0;
let nextTry = 0;
let lastSend = 0;

function emit(type: string, data: string, ts: number = Date.now()): void {
    if (!active || events.length >= 64) return;
    const header = fields(JSON.stringify({ type, ts, level }));
    events.push("{" + header + (data === "{}" ? "" : "," + fields(data)) + "}");
    if (events.length >= 64) sendBatch();
}

function sendBatch(): void {
    if (events.length === 0 || batches.length >= 8) return;
    const batch = fields(JSON.stringify({ batch_id: id("b_", 16) + "_" + session }));
    batches.push("{" + envelope + "," + batch + ',"events":[' + events.join(",") + "]}");
    events.length = 0;
    lastSend = performance.now();
    pump();
}

function pump(): void {
    if (sending || batches.length === 0 || performance.now() < nextTry) return;
    sending = true;
    post();
}

async function post(): Promise<void> {
    const owner = session;
    let retry = true;
    let delay = 0;
    try {
        const response = await fetch(url, {
            method: "POST", headers: { "Content-Type": "text/plain" }, redirect: "error", body: batches[0],
        });
        retry = response.status === 408 || response.status === 429 || response.status >= 500;
        const seconds = Number(response.headers.get("Retry-After"));
        if (Number.isFinite(seconds) && seconds > 0) delay = seconds * 1000;
    } catch (err) {
        // Offline or denied by clay.json. Never log a URL containing the token.
    }
    // Clay can't cancel an already sent request. Ignore its reply after opt-out.
    if (owner !== session) return;
    if (retry && failures < 4) {
        nextTry = performance.now() + Math.max(delay, 1000 * Math.pow(2, failures));
        failures++;
    } else {
        batches.shift();
        failures = 0;
        nextTry = 0;
    }
    sending = false;
}

export function pending(): boolean {
    return events.length > 0 || batches.length > 0;
}

export function flush(): void {
    closeWindow();
    sendBatch();
}

export function endSession(): void {
    if (!active) return;
    if (attempt) finish("level_abandon", JSON.stringify({ reason: "quit" }));
    closeWindow();
    emit("session_end", JSON.stringify({ duration_s: (performance.now() - started) / 1000, reason: "quit" }));
    active = false;
    sendBatch();
}

export function levelStart(name: string): void {
    if (!active) return;
    if (attempt) levelAbandon();
    closeWindow();
    level = cut(name, 128);
    levelAt = performance.now();
    attempt = true;
    emit("level_start", "{}");
}

export function clearLevel(): void {
    closeWindow();
    level = null;
    attempt = false;
}

function finish(type: string, data: string): void {
    if (!active || !attempt) return;
    attempt = false;
    const duration = fields(JSON.stringify({ duration_s: (performance.now() - levelAt) / 1000 }));
    emit(type, "{" + duration + (data === "{}" ? "" : "," + fields(data)) + "}");
}

export function levelComplete(score?: number): void {
    finish("level_complete", score === undefined || !Number.isFinite(score) ? "{}" : JSON.stringify({ score }));
}

export function levelFail(cause: string): void {
    if (cause === "abandon") levelAbandon();
    else finish("level_fail", JSON.stringify({ cause: cut(cause, 128) }));
}

export function levelAbandon(): void {
    finish("level_abandon", "{}");
}

export function death(x: number, y: number, z: number, cause: string): void {
    if (!active) return;
    cause = cut(cause, 128);
    emit("death", full && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
        ? JSON.stringify({ x, y, z, cause }) : JSON.stringify({ cause }));
}

export function track(name: string, value?: number): void {
    if (!active || !name) return;
    name = cut(name, 128);
    emit("custom", value === undefined || !Number.isFinite(value)
        ? JSON.stringify({ name }) : JSON.stringify({ name, attrs: { value } }));
}

export function captureError(message: string, stack: string = ""): void {
    if (!active) return;
    message = cut(message, 1000);
    stack = cut(stack, 4000);
    let hash = 0x811c9dc5;
    const key = "manual|" + cut(message, 200) + "|";
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    const fingerprint = (hash >>> 0).toString(16).padStart(8, "0");
    emit("error", JSON.stringify({ kind: "manual", message, stack, fingerprint }));
    sendBatch();
}

// Same logarithmic buckets and ranks as packages/sdk/src/sketch.js.
const gamma = 1.02 / 0.98;
const lnGamma = Math.log(gamma);
const bins = new Map<number, number>();
let frames = 0;
let zeros = 0;
let total = 0;
let minimum = 0;
let maximum = 0;
let slow = 0;
let jank = 0;
let hitches = 0;
let calls = 0;
let peakCalls = 0;
let triangles = 0;
let render = 0;
let windowAt = 0;
let previous = 0;
let startup = true;
let paused = false;

function quantile(keys: number[], q: number): number {
    const rank = q * (frames - 1);
    let count = zeros;
    if (count > rank) return 0;
    for (const key of keys) {
        count += bins.get(key) ?? 0;
        if (count > rank) return Math.min(maximum, Math.max(minimum, 2 * Math.pow(gamma, key) / (gamma + 1)));
    }
    return maximum;
}

function closeWindow(): void {
    if (!frames) return;
    const keys = [...bins.keys()].sort((a, b) => a - b);
    const counts: string[] = [];
    for (const key of keys) counts.push('"' + key + '":' + (bins.get(key) ?? 0));
    const sketch = fields(JSON.stringify({ a: 0.02, n: frames, z: zeros, s: total, mn: minimum, mx: maximum }));
    const data = fields(JSON.stringify({
        frames, duration_s: total / 1000, fps: 1000 * frames / total, budget_ms: budget,
        ft_p50: quantile(keys, 0.5), ft_p95: quantile(keys, 0.95), ft_p99: quantile(keys, 0.99),
        ft_max: maximum, slow, jank, hitches, draw_calls: Math.round(calls / frames),
        draw_calls_max: peakCalls, triangles: Math.round(triangles / frames), render_ms: render / frames,
    }));
    emit("frame_window", "{" + data + ',"ft":{' + sketch + ',"b":{' + counts.join(",") + "}}}", windowAt);
    bins.clear();
    frames = zeros = total = maximum = slow = jank = hitches = 0;
    calls = peakCalls = triangles = render = 0;
}

export function pauseTiming(on: boolean = true): void {
    closeWindow();
    paused = on;
    previous = 0;
}

function sample(ms: number): void {
    const stats = renderer.info.render;
    if (!frames) {
        windowAt = Date.now() - Math.round(ms);
        minimum = ms;
    }
    frames++;
    total += ms;
    minimum = Math.min(minimum, ms);
    maximum = Math.max(maximum, ms);
    if (ms < 0.001) zeros++;
    else {
        const key = Math.ceil(Math.log(ms) / lnGamma);
        bins.set(key, (bins.get(key) ?? 0) + 1);
    }
    calls += stats.calls;
    peakCalls = Math.max(peakCalls, stats.calls);
    triangles += stats.triangles;
    render += stats.cpuTime;
    if (ms > 1.5 * budget) slow++;
    if (ms > 33.3) jank++;
    if (ms > 50) {
        hitches++;
        if (hitches <= 5) emit("hitch", JSON.stringify({
            duration_ms: ms, draw_calls: stats.calls, triangles: stats.triangles, render_ms: stats.cpuTime,
        }));
    }
    if (total >= 5000) closeWindow();
}

export function update(): void {
    if (!session) return;
    const now = performance.now();
    // Skip first-frame shader startup. dt follows the game's clock and --fixed-fps.
    if (active && !paused) {
        if (startup) startup = false;
        else {
            const ms = now - previous;
            if (previous > 0 && ms > 0 && ms < 5000) sample(ms);
            previous = now;
        }
    }
    if (!active || now - lastSend >= 15000) sendBatch();
    pump();
}
