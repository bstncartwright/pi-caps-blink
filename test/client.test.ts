import assert from "node:assert/strict";
import test from "node:test";
import { CapsBlinkClient, type LeaseSocket } from "../src/client.ts";

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (err: Error) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (err: Error) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function createMockSocket(): LeaseSocket & {
	closeListeners: Array<() => void>;
	destroyed: boolean;
	emitClose(): void;
} {
	const closeListeners: Array<() => void> = [];
	return {
		closeListeners,
		destroyed: false,
		destroy() {
			this.destroyed = true;
			this.emitClose();
		},
		emitClose() {
			const listeners = [...this.closeListeners];
			this.closeListeners.length = 0;
			for (const listener of listeners) {
				listener();
			}
		},
		on(event: "close" | "error", listener: (() => void) | ((err: Error) => void)) {
			if (event === "close") {
				closeListeners.push(listener as () => void);
			}
		},
		off(event: "close" | "error", listener: (() => void) | ((err: Error) => void)) {
			if (event === "close") {
				const index = closeListeners.indexOf(listener as () => void);
				if (index >= 0) {
					closeListeners.splice(index, 1);
				}
			}
		},
	};
}

type Harness = {
	client: CapsBlinkClient;
	connectCalls: string[];
	spawnCalls: Array<{
		runtimeDir: string;
		scriptPath: string;
		onError?: (err: Error) => void;
	}>;
	warnings: string[];
	pending: Array<Deferred<LeaseSocket>>;
	timers: Map<unknown, { fn: () => void; ms: number }>;
	now: number;
	runNextTimer(): number;
	flushMicrotasks(): Promise<void>;
};

function createHarness(options?: {
	initialRetryMs?: number;
	spawnCooldownMs?: number;
}): Harness {
	const connectCalls: string[] = [];
	const spawnCalls: Array<{
		runtimeDir: string;
		scriptPath: string;
		onError?: (err: Error) => void;
	}> = [];
	const warnings: string[] = [];
	const pending: Array<Deferred<LeaseSocket>> = [];
	const timers = new Map<unknown, { fn: () => void; ms: number }>();
	let timerSeq = 0;
	let now = 1_000;

	const harness: Harness = {
		client: null as unknown as CapsBlinkClient,
		connectCalls,
		spawnCalls,
		warnings,
		pending,
		timers,
		get now() {
			return now;
		},
		set now(value: number) {
			now = value;
		},
		runNextTimer() {
			assert.ok(timers.size > 0, "expected a scheduled timer");
			const [id, entry] = timers.entries().next().value!;
			timers.delete(id);
			now += entry.ms;
			entry.fn();
			return entry.ms;
		},
		async flushMicrotasks() {
			await Promise.resolve();
			await Promise.resolve();
		},
	};

	harness.client = new CapsBlinkClient({
		socketPath: "/tmp/test-pi-caps-blink-v1/s",
		runtimeDir: "/tmp/test-pi-caps-blink-v1",
		scriptPath: "/pkg/daemon/CapsBlinkDaemon.swift",
		connect: (socketPath) => {
			connectCalls.push(socketPath);
			const d = deferred<LeaseSocket>();
			pending.push(d);
			return d.promise;
		},
		spawnDaemon: (args) => {
			spawnCalls.push(args);
		},
		setTimeout: (fn, ms) => {
			const id = ++timerSeq;
			timers.set(id, { fn, ms });
			return id;
		},
		clearTimeout: (id) => {
			timers.delete(id);
		},
		random: () => 0,
		now: () => now,
		warn: (message) => {
			warnings.push(message);
		},
		initialRetryMs: options?.initialRetryMs ?? 50,
		maxRetryMs: 200,
		spawnCooldownMs: options?.spawnCooldownMs ?? 1_500,
	});

	return harness;
}

test("settle while connect pending destroys late socket", async () => {
	const h = createHarness();
	h.client.setDesiredBusy(true);
	assert.equal(h.client.isConnecting(), true);
	assert.equal(h.connectCalls.length, 1);

	const generationAtAcquire = h.client.getGeneration();
	h.client.setDesiredBusy(false);
	assert.equal(h.client.getDesiredBusy(), false);
	assert.ok(h.client.getGeneration() > generationAtAcquire);
	assert.equal(h.client.hasRetryTimer(), false);

	const socket = createMockSocket();
	h.pending[0]!.resolve(socket);
	await h.flushMicrotasks();

	assert.equal(socket.destroyed, true);
	assert.equal(h.client.hasSocket(), false);
	assert.equal(h.client.isConnecting(), false);
	assert.equal(h.timers.size, 0);
});

test("re-acquire while stale connect pending starts and keeps current connection", async () => {
	const h = createHarness();
	h.client.setDesiredBusy(true);
	assert.equal(h.connectCalls.length, 1);
	assert.equal(h.client.isConnecting(), true);

	h.client.setDesiredBusy(false);
	h.client.setDesiredBusy(true);

	// Must not get stuck behind the stale in-flight connect.
	assert.equal(h.connectCalls.length, 2);
	assert.equal(h.client.getDesiredBusy(), true);
	assert.equal(h.client.isConnecting(), true);

	const stale = createMockSocket();
	h.pending[0]!.resolve(stale);
	await h.flushMicrotasks();
	assert.equal(stale.destroyed, true);
	assert.equal(h.client.hasSocket(), false);

	const current = createMockSocket();
	h.pending[1]!.resolve(current);
	await h.flushMicrotasks();
	assert.equal(current.destroyed, false);
	assert.equal(h.client.hasSocket(), true);
	assert.equal(h.client.isConnecting(), false);
	assert.equal(h.client.getDesiredBusy(), true);
});

test("reconnect after lease close while still desired", async () => {
	const h = createHarness({ spawnCooldownMs: 0 });
	h.client.setDesiredBusy(true);

	const first = createMockSocket();
	h.pending[0]!.resolve(first);
	await h.flushMicrotasks();
	assert.equal(h.client.hasSocket(), true);
	assert.equal(h.spawnCalls.length, 0);

	first.emitClose();
	assert.equal(h.client.hasSocket(), false);
	assert.equal(h.spawnCalls.length, 1);
	assert.equal(h.client.hasRetryTimer(), true);

	h.runNextTimer();
	assert.equal(h.connectCalls.length, 2);

	const second = createMockSocket();
	h.pending[1]!.resolve(second);
	await h.flushMicrotasks();
	assert.equal(h.client.hasSocket(), true);
	assert.equal(second.destroyed, false);
});

test("connect failure spawns daemon once per cooldown and retries", async () => {
	const h = createHarness({ spawnCooldownMs: 1_000 });
	h.client.setDesiredBusy(true);

	h.pending[0]!.reject(new Error("ENOENT"));
	await h.flushMicrotasks();
	assert.equal(h.spawnCalls.length, 1);
	// First-use ENOENT is expected for the on-demand daemon and stays quiet.
	assert.equal(h.warnings.length, 0);
	assert.equal(h.client.hasRetryTimer(), true);

	// Immediate failure path would reconnect; cooldown should suppress re-spawn.
	h.runNextTimer();
	assert.equal(h.connectCalls.length, 2);
	h.pending[1]!.reject(new Error("ENOENT"));
	await h.flushMicrotasks();
	assert.equal(h.spawnCalls.length, 1);

	h.now += 1_000;
	h.runNextTimer();
	h.pending[2]!.reject(new Error("ENOENT"));
	await h.flushMicrotasks();
	assert.equal(h.spawnCalls.length, 2);
	assert.equal(h.warnings.length, 1);
});

test("release clears retry timer and does not reconnect", async () => {
	const h = createHarness();
	h.client.setDesiredBusy(true);
	h.pending[0]!.reject(new Error("down"));
	await h.flushMicrotasks();
	assert.equal(h.client.hasRetryTimer(), true);

	h.client.setDesiredBusy(false);
	assert.equal(h.client.hasRetryTimer(), false);
	assert.equal(h.timers.size, 0);
	assert.equal(h.connectCalls.length, 1);
});

test("TS client never unlinks; spawn uses runtime-dir and onError", async () => {
	const h = createHarness({ spawnCooldownMs: 1_000 });
	let spawnError: Error | undefined;

	h.client.setDesiredBusy(true);
	h.pending[0]!.reject(new Error("missing"));
	await h.flushMicrotasks();

	assert.equal(h.spawnCalls.length, 1);
	assert.equal(h.spawnCalls[0]!.runtimeDir, "/tmp/test-pi-caps-blink-v1");
	assert.equal(
		h.spawnCalls[0]!.scriptPath,
		"/pkg/daemon/CapsBlinkDaemon.swift",
	);
	assert.equal(typeof h.spawnCalls[0]!.onError, "function");

	spawnError = new Error("spawn ENOENT");
	h.spawnCalls[0]!.onError!(spawnError);
	assert.ok(h.warnings.some((w) => w.includes("daemon spawn error")));
});
