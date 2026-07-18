import assert from "node:assert/strict";
import test from "node:test";
import {
	MAX_SOCKET_PATH_BYTES,
	RUNTIME_DIR_NAME,
	SOCKET_NAME,
} from "../src/constants.ts";
import { checkPlatformSupport } from "../src/platform.ts";
import {
	resolveRuntimePaths,
	RuntimePathError,
} from "../src/runtime-paths.ts";

test("resolveRuntimePaths joins fixed names and validates UTF-8 length", () => {
	const paths = resolveRuntimePaths({
		tempRoot: "/var/folders/ab/xyz/T",
		realpath: (input) => input,
	});
	assert.equal(paths.runtimeDir, `/var/folders/ab/xyz/T/${RUNTIME_DIR_NAME}`);
	assert.equal(paths.socketPath, `/var/folders/ab/xyz/T/${RUNTIME_DIR_NAME}/${SOCKET_NAME}`);
	assert.ok(Buffer.byteLength(paths.socketPath, "utf8") < MAX_SOCKET_PATH_BYTES);
});

test("resolveRuntimePaths rejects overlong socket paths", () => {
	const longRoot = `/${"a".repeat(120)}`;
	assert.throws(
		() =>
			resolveRuntimePaths({
				tempRoot: longRoot,
				realpath: (input) => input,
			}),
		(err: unknown) =>
			err instanceof RuntimePathError &&
			err.message.includes(`must be < ${MAX_SOCKET_PATH_BYTES}`),
	);
});

test("checkPlatformSupport allows Darwin 25+ only", () => {
	assert.equal(checkPlatformSupport({ platform: "darwin", release: "25.5.0" }).ok, true);
	assert.equal(checkPlatformSupport({ platform: "darwin", release: "24.6.0" }).ok, false);
	assert.equal(checkPlatformSupport({ platform: "linux", release: "25.5.0" }).ok, false);
});
