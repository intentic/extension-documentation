// Pins that the work a documentation view starts (a run's fan-out, Generate, Publish) neither depends on that view
// being on screen nor happens twice when it is triggered twice: by a second wake, a second press, or a second window.
import type { IntenticApi } from "@intentic/extension-api";
import { type AgentSummary, AgentsListSchema } from "@intentic/sandbox-contract";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, effectScope, ref } from "vue";
import { conversationIdOf, mapConversationId, REPO_DOC_TAIL, runIdAt, runManifestPath, slugOf, stagingDir, stagingPath } from "./paths.js";
import type { RunManifest } from "./runs.js";

const quiet = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const summary = (id: string, status: string) => ({ id, status, provider: `claude`, harness: `native`, updatedAt: 1, attention: quiet });

// A daemon with a workspace, a roster and the routes this extension calls. A POST registers its conversation as running,
// as the real one does before it answers; `hold` keeps every POST waiting until released, to open a race on purpose.
const daemon = () => {
    const files = new Map<string, string>();
    const roster = new Map<string, string>();
    const calls: string[] = [];
    const state = {
        files,
        roster,
        calls,
        hold: undefined as Promise<void> | undefined,
        refuse: new Set<string>(),
        api: undefined as unknown as IntenticApi,
        // Every conversation a POST /agent named, in order, duplicates included.
        posted: (): readonly string[] => calls.filter((call) => call.startsWith(`POST /agent `)).map((call) => call.slice(`POST /agent `.length)),
    };
    const children = (path: string): unknown => {
        const query = new URLSearchParams(path.slice(path.indexOf(`?`) + 1));
        const prefix = `${query.get(`path`) ?? ``}/`;
        const under = [...files.keys()].filter((file) => file.startsWith(prefix));
        if (under.length === 0) {
            throw new Error(`404 ${path}`);
        }
        if (query.has(`depth`)) {
            return { entries: under.map((file) => ({ name: file.split(`/`).at(-1), path: file, type: `file` })), hidden: 0 };
        }
        const names = [...new Set(under.map((file) => file.slice(prefix.length).split(`/`)[0] ?? ``))];
        return { entries: names.map((name) => ({ name, path: `${prefix}${name}`, type: files.has(`${prefix}${name}`) ? `file` : `dir` })), hidden: 0 };
    };
    const json = async (path: string, init?: RequestInit): Promise<unknown> => {
        const method = init?.method ?? `GET`;
        if (path === `/agents`) {
            return { agents: [...roster].map(([id, status]) => summary(id, status)), rev: 1 };
        }
        if (path.startsWith(`/workspace/children?`)) {
            return children(path);
        }
        const body = JSON.parse(String(init?.body ?? `{}`)) as { conversationId?: string; path?: string };
        calls.push(`${method} ${path}${body.conversationId === undefined ? `` : ` ${body.conversationId}`}`);
        await state.hold;
        if (state.refuse.has(path) || state.refuse.has(body.conversationId ?? ``)) {
            throw new Error(`refused ${body.conversationId ?? path}`);
        }
        if (path === `/agent`) {
            roster.set(body.conversationId ?? ``, `running`);
            return { run: `started` };
        }
        if (path === `/workspace/entry` && method === `DELETE`) {
            for (const file of [...files.keys()].filter((entry) => entry.startsWith(`${body.path}/`))) {
                files.delete(file);
            }
        }
        return path.endsWith(`/commit`) ? { committed: true } : { ok: true };
    };
    state.api = {
        sandbox: {
            key: (...parts: readonly string[]) => [`sandbox`, ...parts],
            reachable: () => true,
            json,
            request: async (path: string, init?: RequestInit) => new Response(JSON.stringify(await json(path, init))),
            origin: () => undefined,
        },
        workspace: {
            repos: () => [],
            onDidChangeFiles: () => ({ dispose: () => {} }),
            file: async (path: string) => files.get(path),
            write: async (path: string, content: string) => {
                calls.push(`WRITE ${path}`);
                await state.hold;
                files.set(path, content);
            },
        },
    } as unknown as IntenticApi;
    return state;
};

type Daemon = ReturnType<typeof daemon>;

// The roster as GET /agents answers it now, through the contract's own schema.
const rosterOf = (test: Daemon): readonly AgentSummary[] =>
    AgentsListSchema.parse({ agents: [...test.roster].map(([id, status]) => summary(id, status)), rev: 1 }).agents;

const map = (packages: readonly string[]): string =>
    JSON.stringify({
        repo: `api`,
        components: [{ id: `core`, name: `Core`, oneLiner: `The core.`, packages }],
        glossary: [],
        provenance: { sourceRev: `abc123`, generatedAt: 1 },
    });

// A run on `api` whose map is written and whose map agent has stopped, the moment its fan-out is owed.
const mapped = (test: Daemon, packages: readonly string[], ageMs = 10 * 60_000): RunManifest => {
    const createdAt = Date.now() - ageMs;
    const manifest: RunManifest = { runId: runIdAt(createdAt), createdAt, repo: `api`, packages };
    test.files.set(runManifestPath(manifest.runId), JSON.stringify(manifest));
    test.files.set(stagingPath(`api`, REPO_DOC_TAIL), map(packages));
    test.roster.set(mapConversationId(manifest.runId), `idle`);
    return manifest;
};

const sessionsOf = (manifest: RunManifest, packages: readonly string[]): readonly string[] =>
    packages.map((dir) => conversationIdOf(manifest.runId, slugOf(dir)));

// A fresh copy of the extension's modules, as a second window would hold: its own module state, the same daemon.
const freshWindow = async () => {
    vi.resetModules();
    const advance = await import(`./advance.js`);
    const { bindHost } = await import(`./host.js`);
    return { ...advance, bindHost };
};

const released = (): { readonly hold: Promise<void>; readonly release: () => void } => {
    let release = (): void => {};
    const hold = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { hold, release };
};

const scopes: { stop: () => void }[] = [];
afterEach(() => {
    while (scopes.length > 0) {
        scopes.pop()?.stop();
    }
});

// Runs a composable the way a mounted view would, with a real QueryClient, and hands back what it returned.
const mounted = <T>(api: IntenticApi, bindHost: (api: IntenticApi) => void, composable: () => T): T => {
    bindHost(api);
    const app = createApp({});
    app.use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) });
    const scope = effectScope();
    scopes.push(scope);
    const result = scope.run(() => app.runWithContext(composable));
    if (result === undefined) {
        throw new Error(`the composable returned nothing`);
    }
    return result;
};

describe(`the fan-out runner`, () => {
    it(`opens a run's packages from activation alone, with no view of any repository open`, async () => {
        const test = daemon();
        const manifest = mapped(test, [`pkg/a`, `pkg/b`]);
        const { bindHost, startRunAdvancer } = await freshWindow();
        bindHost(test.api);

        const running = startRunAdvancer();
        try {
            await vi.waitFor(() => expect(test.posted()).toHaveLength(2));
        } finally {
            running.dispose();
        }
        expect(test.posted()).toEqual(sessionsOf(manifest, [`pkg/a`, `pkg/b`]));
    });

    it(`opens nothing twice when a second trigger lands while the first is still opening sessions`, async () => {
        const test = daemon();
        const manifest = mapped(test, [`pkg/a`, `pkg/b`]);
        const { advanceRun } = await freshWindow();
        const gate = released();
        test.hold = gate.hold;

        // Both read the roster before either opened anything, as a staged page landing mid-loop used to.
        const first = advanceRun(test.api, manifest, []);
        const second = advanceRun(test.api, manifest, []);
        gate.release();
        await Promise.all([first, second]);
        // And once more on the roster read before any of it, which the sessions just opened are not in yet.
        await advanceRun(test.api, manifest, []);

        expect(test.posted()).toEqual(sessionsOf(manifest, [`pkg/a`, `pkg/b`]));
    });

    it(`opens each package once when two windows advance the same run at the same moment`, async () => {
        const test = daemon();
        const manifest = mapped(test, [`pkg/a`, `pkg/b`]);
        const one = await freshWindow();
        const other = await freshWindow();
        const gate = released();
        test.hold = gate.hold;

        const both = Promise.all([one.advanceRun(test.api, manifest, []), other.advanceRun(test.api, manifest, [])]);
        await vi.waitFor(() => expect(test.posted().length).toBeGreaterThan(0));
        gate.release();
        await both;

        expect(test.posted()).toEqual(sessionsOf(manifest, [`pkg/a`, `pkg/b`]));
    });

    it(`waits for a just-started run's own map rather than fanning out against an older draft's`, async () => {
        const test = daemon();
        const manifest = mapped(test, [`pkg/a`], 1000);
        // Generate wrote the manifest (which wakes every window) before its map's POST answered.
        test.roster.delete(mapConversationId(manifest.runId));
        const { advanceRun } = await freshWindow();

        await advanceRun(test.api, manifest, rosterOf(test));
        // And once it is open, until it stops.
        test.roster.set(mapConversationId(manifest.runId), `running`);
        await advanceRun(test.api, manifest, rosterOf(test));

        expect(test.posted()).toEqual([]);
    });

    it(`advances only the newest run of each repository`, async () => {
        const { newestPerRepo } = await freshWindow();
        const run = (repo: string, at: number): RunManifest => ({ runId: runIdAt(at), createdAt: at, repo });
        const older = run(`api`, 1_800_000_000_000);
        const newer = run(`api`, 1_800_000_100_000);
        const web = run(`web`, 1_800_000_050_000);

        expect(newestPerRepo([older, web, newer])).toEqual([newer, web]);
    });

    it(`leaves a run older than a day where it stopped, so an archived package is not reopened on every wake`, async () => {
        const { runsToAdvance } = await freshWindow();
        const now = 1_800_000_000_000;
        const run = (repo: string, at: number): RunManifest => ({ runId: runIdAt(at), createdAt: at, repo });
        const today = run(`api`, now - 60 * 60_000);
        const lastWeek = run(`web`, now - 7 * 24 * 60 * 60_000);
        const unknownAge = run(`docs`, 0);

        expect(runsToAdvance([today, lastWeek, unknownAge], now)).toEqual([today]);
    });

    it(`reports a refused session and opens it on a later wake, clearing the report`, async () => {
        const test = daemon();
        const manifest = mapped(test, [`pkg/a`, `pkg/b`]);
        const [, refused] = sessionsOf(manifest, [`pkg/a`, `pkg/b`]);
        test.refuse.add(refused ?? ``);
        const { advanceRun, fanOutFailures } = await freshWindow();

        await advanceRun(test.api, manifest, rosterOf(test));
        expect(fanOutFailures.value[manifest.runId]).toContain(`pkg/b`);

        test.refuse.clear();
        await advanceRun(test.api, manifest, rosterOf(test));
        expect(test.posted().filter((id) => id === refused)).toHaveLength(2);
        expect(fanOutFailures.value[manifest.runId]).toBeUndefined();
    });
});

describe(`Generate`, () => {
    it(`starts one run however many times it is pressed while the first is still opening its map`, async () => {
        const test = daemon();
        const { bindHost } = await freshWindow();
        const { useRuns, generating } = await import(`./useRuns.js`);
        const gate = released();
        test.hold = gate.hold;

        const runs = mounted(test.api, bindHost, () => useRuns(ref(`api`)));
        const first = runs.start({ repo: `api`, label: `api`, packages: [`pkg/a`] });
        expect(generating.value.has(`api`)).toBe(true);
        // A second press, as the same view remounted (or opened again) would make.
        const second = mounted(test.api, bindHost, () => useRuns(ref(`api`))).start({ repo: `api`, label: `api`, packages: [`pkg/a`] });
        gate.release();

        expect(await second).toBeUndefined();
        expect(await first).toBeDefined();
        expect(test.calls.filter((call) => call.startsWith(`WRITE `))).toHaveLength(1);
        expect(test.posted()).toHaveLength(1);
        expect(generating.value.has(`api`)).toBe(false);
    });

    it(`keeps a refused start's reason in module state, for whichever view opens next`, async () => {
        const test = daemon();
        test.refuse.add(`/agent`);
        const { bindHost } = await freshWindow();
        const { useRuns, generateFailures, generating } = await import(`./useRuns.js`);
        const runs = mounted(test.api, bindHost, () => useRuns(ref(`api`)));

        expect(await runs.start({ repo: `api`, label: `api` })).toBeUndefined();
        expect(generateFailures.value[`api`]).toContain(`refused`);
        expect(generating.value.has(`api`)).toBe(false);
    });
});

describe(`Publish`, () => {
    it(`keeps the draft when the commit is refused, and says why`, async () => {
        const test = daemon();
        test.files.set(stagingPath(`api`, `pkg/a/README.md`), `# a`);
        test.refuse.add(`/git/api/commit`);
        const { bindHost } = await freshWindow();
        const { usePublish, publishFailures, publishing } = await import(`./usePublish.js`);
        const { publish } = mounted(test.api, bindHost, usePublish);

        expect(await publish(`api`, [`pkg/a/README.md`])).toBe(false);
        expect(test.calls.some((call) => call.startsWith(`DELETE /workspace/entry`))).toBe(false);
        expect(test.files.has(stagingPath(`api`, `pkg/a/README.md`))).toBe(true);
        expect(publishFailures.value[`api`]).toContain(`/git/api/commit`);
        expect(publishing.value.has(`api`)).toBe(false);
    });

    it(`publishes once however many times it is confirmed while the first is still going`, async () => {
        const test = daemon();
        test.files.set(stagingPath(`api`, `pkg/a/README.md`), `# a`);
        const { bindHost } = await freshWindow();
        const { usePublish, publishing } = await import(`./usePublish.js`);
        const gate = released();
        test.hold = gate.hold;

        const first = mounted(test.api, bindHost, usePublish).publish(`api`, [`pkg/a/README.md`]);
        await vi.waitFor(() => expect(test.calls).toHaveLength(1));
        expect(publishing.value.has(`api`)).toBe(true);
        const second = mounted(test.api, bindHost, usePublish).publish(`api`, [`pkg/a/README.md`]);
        gate.release();

        expect(await second).toBe(false);
        expect(await first).toBe(true);
        expect(test.calls.filter((call) => call.startsWith(`POST /git/api/commit`))).toHaveLength(1);
        expect(test.files.has(stagingPath(`api`, `pkg/a/README.md`))).toBe(false);
        expect([...test.files.keys()].some((file) => file.startsWith(`${stagingDir(`api`)}/`))).toBe(false);
    });
});
