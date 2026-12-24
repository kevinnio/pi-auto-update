import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { sourceUpdateSteps, updateSteps } from "../src/pi-update.ts";

// verbatim from a real run: pnpm's cached metadata for the package predated the version
// its dependency asked for, so resolution failed although npm had it
const STALE = `Updating pi with pnpm install -g --ignore-scripts --config.minimumReleaseAge=0 @earendil-works/pi-coding-agent@1.4.0...
[ERR_PNPM_NO_MATCHING_VERSION] No matching version found for @aws-sdk/token-providers@3.1155.0 while fetching it from https://registry.npmjs.org/

The latest release of @aws-sdk/token-providers is "3.1152.0".
Run \`pnpm store prune\` and retry \`pi update --self\`.

exit code: 1`;

const OK = "Updating pi with pnpm install -g --ignore-scripts pi@1.4.0...\n\nexit code: 0";

// replay canned outputs in order, recording every command and the directory it ran in
function fake(outputs: string[]) {
	const calls: string[] = [];
	const cwds: (string | undefined)[] = [];
	const run = async (command: string, args: string[], cwd?: string) => {
		calls.push([command, ...args].join(" "));
		cwds.push(cwd);

		return outputs.shift() ?? "";
	};

	return { calls, cwds, run };
}

describe("updateSteps", () => {
	it("retries once after clearing only the stale package's cache", async () => {
		const { calls, run } = fake([STALE, "exit code: 0", OK]);
		const steps = await updateSteps(run);

		assert.deepEqual(calls, [
			"pi update --all",
			"pnpm cache delete @aws-sdk/token-providers",
			"pi update --all",
		]);
		assert.equal(steps.at(-1)?.output, OK);
	});

	it("stops after the retry, so a second failure is reported", async () => {
		const { calls, run } = fake([STALE, "exit code: 0", STALE]);
		const steps = await updateSteps(run);

		assert.equal(calls.length, 3);
		assert.equal(steps.at(-1)?.output, STALE);
	});

	it("does not clean anything when the update worked", async () => {
		const { calls, run } = fake([OK]);
		await updateSteps(run);

		assert.deepEqual(calls, ["pi update --all"]);
	});

	it("does not clean another manager's cache", async () => {
		const npm = "Updating pi with npm install -g pi@1.4.0...\nnpm error notarget No matching version found for pi@1.4.0\n\nexit code: 1";
		const { calls, run } = fake([npm]);
		await updateSteps(run);

		assert.deepEqual(calls, ["pi update --all"]);
	});
});

const ok = (text = "") => `${text}\nexit code: 0`;
const failed = (text = "") => `${text}\nexit code: 1`;

describe("sourceUpdateSteps", () => {
	const checkout = { root: "/repo", hydrate: true };
	const HEAD_A = ok("aaaaaaa");
	const HEAD_B = ok("bbbbbbb");

	it("updates extensions, then stops after the pull when HEAD did not move", async () => {
		const { calls, run } = fake([ok("Updated packages"), HEAD_A, ok("Already up to date."), HEAD_A]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.deepEqual(calls, ["pi update --extensions", "git rev-parse HEAD", "git pull --ff-only", "git rev-parse HEAD"]);
		assert.equal(result.piUpdated, false);
	});

	it("reinstalls, hydrates and builds when the pull moved HEAD", async () => {
		const { calls, cwds, run } = fake([
			ok("Updated packages"),
			HEAD_A,
			ok("Fast-forward"),
			HEAD_B,
			ok(),
			ok(),
			ok(),
		]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.deepEqual(calls, [
			"pi update --extensions",
			"git rev-parse HEAD",
			"git pull --ff-only",
			"git rev-parse HEAD",
			"git diff --quiet aaaaaaa bbbbbbb -- package-lock.json",
			"npm run hydrate:model-data",
			"npm run build",
		]);
		assert.deepEqual(cwds, [undefined, "/repo", "/repo", "/repo", "/repo", "/repo", "/repo"]);
		assert.equal(result.piUpdated, true);
	});

	it("reinstalls dependencies when the lockfile moved", async () => {
		const { calls, run } = fake([
			ok("Updated packages"),
			HEAD_A,
			ok("Fast-forward"),
			HEAD_B,
			failed(),
			ok(),
			ok(),
			ok(),
		]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.deepEqual(calls.slice(4), [
			"git diff --quiet aaaaaaa bbbbbbb -- package-lock.json",
			"npm ci --ignore-scripts",
			"npm run hydrate:model-data",
			"npm run build",
		]);
		assert.equal(result.piUpdated, true);
	});

	it("skips hydration when the checkout has no model-data script", async () => {
		const { calls, run } = fake([ok(), HEAD_A, ok(), HEAD_B, ok(), ok()]);
		const result = await sourceUpdateSteps({ root: "/repo", hydrate: false }, run);

		assert.equal(calls.includes("npm run hydrate:model-data"), false);
		assert.equal(calls.at(-1), "npm run build");
		assert.equal(result.piUpdated, true);
	});

	it("stops before the pull when updating extensions failed", async () => {
		const { calls, run } = fake([failed("npm error code EAI_AGAIN")]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.deepEqual(calls, ["pi update --extensions"]);
		assert.equal(result.piUpdated, false);
	});

	it("stops when the pull fails, without rebuilding", async () => {
		const { calls, run } = fake([ok(), HEAD_A, failed("fatal: Not possible to fast-forward")]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.deepEqual(calls, ["pi update --extensions", "git rev-parse HEAD", "git pull --ff-only"]);
		assert.equal(result.piUpdated, false);
	});

	it("stops when the lockfile diff fails outright", async () => {
		const { calls, run } = fake([ok(), HEAD_A, ok(), HEAD_B, "fatal: bad revision\nexit code: 128"]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.equal(calls.at(-1), "git diff --quiet aaaaaaa bbbbbbb -- package-lock.json");
		assert.equal(result.piUpdated, false);
	});

	it("reports a failed build as not updated", async () => {
		const { calls, run } = fake([ok(), HEAD_A, ok(), HEAD_B, ok(), ok(), failed("error TS2304")]);
		const result = await sourceUpdateSteps(checkout, run);

		assert.equal(calls.at(-1), "npm run build");
		assert.equal(result.piUpdated, false);
	});
});
