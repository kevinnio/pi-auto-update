import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// Detecting a source checkout: pi running from a git clone of its own repository,
// where updates come from git and a rebuild instead of npm's latest release.

export type SourceCheckout = { root: string; hydrate: boolean };

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

async function packageName(dir: string): Promise<string | null> {
	try {
		const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: unknown };

		return typeof pkg.name === "string" ? pkg.name : null;
	} catch {
		return null;
	}
}

// pi's own package directory. PI_PACKAGE_DIR wins; otherwise start from the entry
// script: the CLI's dist/bundle/cli.js lives inside the package, while a host that
// imports pi as a library (Pi Roam's worker) finds it in node_modules on the way up.
export async function piPackageDir(entry: string | undefined = process.argv[1]): Promise<string | null> {
	const envDir = process.env.PI_PACKAGE_DIR;
	if (envDir) return envDir;
	if (!entry) return null;

	let dir = dirname(entry);
	while (true) {
		if ((await packageName(dir)) === PI_PACKAGE) return dir;

		const installed = join(dir, "node_modules", ...PI_PACKAGE.split("/"));
		if ((await packageName(installed)) === PI_PACKAGE) return installed;

		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

async function gitRoot(dir: string): Promise<string | null> {
	let current = dir;
	while (true) {
		if (existsSync(join(current, ".git"))) return current;

		const parent = dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

async function hydrateScript(root: string): Promise<boolean> {
	try {
		const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
			scripts?: Record<string, string>;
		};

		return Boolean(pkg.scripts?.["hydrate:model-data"]);
	} catch {
		return false;
	}
}

export async function sourceCheckoutAt(packageDir: string): Promise<SourceCheckout | null> {
	const root = await gitRoot(packageDir);
	if (!root) return null;

	return { root, hydrate: await hydrateScript(root) };
}

export async function findSourceCheckout(): Promise<SourceCheckout | null> {
	const dir = await piPackageDir();

	return dir ? sourceCheckoutAt(dir) : null;
}
