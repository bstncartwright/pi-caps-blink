import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Handler = (event: unknown, ctx: ExtensionContext) => void;

/**
 * Mirrors extensions/index.ts desiredBusy rules without touching the platform
 * or daemon path (those are unit-tested elsewhere).
 */
function installBusyWiring(
	pi: Pick<ExtensionAPI, "on">,
	factory: () => { setDesiredBusy(desired: boolean): void; dispose(): void },
): void {
	let client: { setDesiredBusy(desired: boolean): void; dispose(): void } | null =
		null;

	pi.on("session_start", (_event, ctx) => {
		client?.dispose();
		client = factory();
		if (!ctx.isIdle()) {
			client.setDesiredBusy(true);
		}
	});

	pi.on("agent_start", () => {
		client?.setDesiredBusy(true);
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (ctx.isIdle()) {
			client?.setDesiredBusy(false);
		}
	});

	pi.on("session_shutdown", () => {
		client?.setDesiredBusy(false);
		client?.dispose();
		client = null;
	});
}

test("Pi event rules: start/settle/shutdown desiredBusy transitions", () => {
	const calls: boolean[] = [];
	const handlers = new Map<string, Handler>();
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
	};

	installBusyWiring(pi as Pick<ExtensionAPI, "on">, () => ({
		setDesiredBusy(desired: boolean) {
			calls.push(desired);
		},
		dispose() {
			calls.push(false);
		},
	}));

	let idle = true;
	const ctx = { isIdle: () => idle } as ExtensionContext;

	handlers.get("session_start")!({}, ctx);
	assert.deepEqual(calls, []);

	handlers.get("agent_start")!({}, ctx);
	assert.deepEqual(calls, [true]);

	idle = false;
	handlers.get("agent_settled")!({}, ctx);
	assert.deepEqual(calls, [true]);

	idle = true;
	handlers.get("agent_settled")!({}, ctx);
	assert.deepEqual(calls, [true, false]);

	handlers.get("session_shutdown")!({}, ctx);
	assert.deepEqual(calls, [true, false, false, false]);
});

test("session_start acquires when session is already busy", () => {
	const calls: boolean[] = [];
	const handlers = new Map<string, Handler>();
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
	};

	installBusyWiring(pi as Pick<ExtensionAPI, "on">, () => ({
		setDesiredBusy(desired: boolean) {
			calls.push(desired);
		},
		dispose() {},
	}));

	const ctx = { isIdle: () => false } as ExtensionContext;
	handlers.get("session_start")!({}, ctx);
	assert.deepEqual(calls, [true]);
});
