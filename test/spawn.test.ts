import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { spawnDaemon } from "../src/spawn.ts";

test("spawnDaemon attaches error listener and forwards to onError", () => {
	const errors: Error[] = [];
	const child = new EventEmitter() as EventEmitter & {
		unref: () => void;
		unrefCalls: number;
	};
	child.unrefCalls = 0;
	child.unref = () => {
		child.unrefCalls += 1;
	};

	const returned = spawnDaemon({
		runtimeDir: "/tmp/test-pi-caps-blink-v1",
		scriptPath: "/pkg/daemon/CapsBlinkDaemon.swift",
		spawnImpl: (() => child) as unknown as typeof import("node:child_process").spawn,
		onError: (err) => {
			errors.push(err);
		},
	});

	assert.equal(returned, child);
	assert.equal(child.unrefCalls, 1);
	assert.equal(child.listenerCount("error"), 1);

	const boom = new Error("spawn xcrun ENOENT");
	child.emit("error", boom);
	assert.deepEqual(errors, [boom]);
});

test("spawnDaemon error without onError does not throw", () => {
	const child = new EventEmitter() as EventEmitter & { unref: () => void };
	child.unref = () => {};

	spawnDaemon({
		runtimeDir: "/tmp/test-pi-caps-blink-v1",
		scriptPath: "/pkg/daemon/CapsBlinkDaemon.swift",
		spawnImpl: (() => child) as unknown as typeof import("node:child_process").spawn,
	});

	assert.doesNotThrow(() => {
		child.emit("error", new Error("spawn failed"));
	});
});
