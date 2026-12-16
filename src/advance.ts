import type { Disposable, IntenticApi } from "@intentic/extension-api";
import { sandboxPoll, sandboxRef, sandboxScopeGuard, sandboxValue } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract";
import { packageBrief } from "./brief.js";
import { componentOfPackage, parseRepoDoc, type RepoDoc } from "./docModel.js";
import { host } from "./host.js";
import { conversationIdOf, mapConversationId, REPO_DOC_TAIL, slugOf, stagingPath } from "./paths.js";
import { isLive, messageOf, readManifests, readRoster, type RunManifest, startAgent } from "./runs.js";
import { documentedDirs, listStagedTails } from "./stagedTree.js";

// Carries every run from its map into its fan-out, for every repository at once, whatever is on screen. Started once by
// activate(), not by the view: a watch in the view only ever saw the repository the picker showed, so a run started on
// one repository stalled after its map the moment the picker moved, or the view closed, until someone came back to it.
// Nothing here is bookkept: what a run still owes is derived from its manifest, the fleet roster and the staged pages,
// so any window, or a reload, picks a run up exactly where another left it.

// How often the roster is read while a map is being written. Its end is what releases the fan-out, and that end shows
// nowhere but the roster: the map's last file lands while its agent is still live.
const MAP_POLL_MS = 4000;
// The backstop otherwise; the file binding (contributes.files) wakes a read on every staged page and every new manifest.
const IDLE_MS = 60_000;
// How long a run's map may be missing from the roster because it has not been opened yet, rather than because it ended
// and was archived: Generate writes the manifest, which wakes every window, before the map's POST has returned, and a
// draft map left by an earlier run would otherwise be taken for this run's own.
const MAP_OPENING_MS = 2 * 60_000;
// How long after it began a run is still carried forward without anyone asking. A package agent that ends without a
// staged page and is then archived leaves its package owed again (the roster no longer carries it, and reading the
// archive, five thousand cards, on every wake would cost the daemon more than it saves); left unbounded, every window
// would open that package once more after each archive, for as long as the draft stands. A day covers a run left
// overnight with every window closed; past it, a run stays where it stopped until a new one is generated.
const ADVANCE_WITHIN_MS = 24 * 60 * 60_000;

// Manifests already read, by run id (runs.ts readManifests).
const known = sandboxValue(() => new Map<string, RunManifest>());
// Package sessions this window opened that the roster has not shown yet, counted as present meanwhile, so a read in that
// gap cannot open one a second time. Each leaves once the roster carries it, which is then the stronger fact.
const posted = sandboxValue(() => new Set<string>());
// Runs being advanced in this window right now. A second trigger for one (a staged page landing mid-loop, the timer)
// leaves it to the advance already running, which is what used to open the same sessions twice.
const advancing = new Set<string>();

// Why the newest attempt at a run's fan-out could not open every package's session, by run id; cleared by an attempt
// that could. Module state, so the view shows it whenever it opens, not only if it happened to be open.
export const fanOutFailures = sandboxRef<Readonly<Record<string, string>>>(() => ({}));

const recordFailure = (runId: string, failure: string | undefined): void => {
    if (failure === undefined && fanOutFailures.value[runId] === undefined) {
        return;
    }
    const { [runId]: _dropped, ...rest } = fanOutFailures.value;
    fanOutFailures.value = failure === undefined ? rest : { ...rest, [runId]: failure };
};

// Hides one until the next attempt at that run fails again.
export const dismissFanOutFailure = (runId: string): void => {
    recordFailure(runId, undefined);
};

// One window at a time per run, across every window of this browser: each window runs this advancer, and every one of
// them wakes on the same file change. Without the Web Locks API a window runs it alone, as every window used to.
const exclusively = async (name: string, body: () => Promise<void>): Promise<void> => {
    const locks: LockManager | undefined = typeof navigator === `undefined` ? undefined : navigator.locks;
    if (locks === undefined) {
        await body();
        return;
    }
    await locks.request(name, body);
};

// Only the newest run of a repository advances. Its map is the staged one (every run's map overwrites the last), and an
// older run fanned out against a newer map would open the same packages again under its own ids.
export const newestPerRepo = (manifests: readonly RunManifest[]): readonly RunManifest[] => {
    const newest = new Map<string, RunManifest>();
    for (const manifest of manifests) {
        const held = newest.get(manifest.repo);
        if (held === undefined || manifest.runId > held.runId) {
            newest.set(manifest.repo, manifest);
        }
    }
    return [...newest.values()];
};

// The runs a wake carries forward: the newest of each repository, while it is young enough to be carried at all.
export const runsToAdvance = (manifests: readonly RunManifest[], now: number): readonly RunManifest[] =>
    newestPerRepo(manifests).filter((manifest) => now - manifest.createdAt < ADVANCE_WITHIN_MS);

// Absent from the roster means it finished and was archived, which is done, not pending, once the run is old enough
// for its map to have been opened at all.
const mapFinished = (roster: readonly AgentSummary[], manifest: RunManifest): boolean => {
    const map = roster.find((agent) => agent.id === mapConversationId(manifest.runId));
    return map === undefined ? Date.now() - manifest.createdAt > MAP_OPENING_MS : !isLive(map);
};

// The packages a run still owes: in its scope (what it was told, or for a first run every package the map assigned to a
// component), with neither a staged page nor a session of their own, on the roster or just opened here.
const owed = (manifest: RunManifest, repoDoc: RepoDoc, staged: readonly string[], roster: readonly AgentSummary[]): readonly string[] => {
    const present = new Set([...roster.map((agent) => agent.id), ...posted.value]);
    const scope = manifest.packages ?? [...new Set(repoDoc.components.flatMap((component) => component.packages))];
    return scope.filter((dir) => !staged.includes(dir) && !present.has(conversationIdOf(manifest.runId, slugOf(dir))));
};

const forget = (roster: readonly AgentSummary[]): void => {
    for (const agent of roster) {
        posted.value.delete(agent.id);
    }
};

// Opens each owed package's session in turn; the first refusal is what the run reports, the rest still go ahead.
const openSessions = async (
    api: IntenticApi,
    manifest: RunManifest,
    repoDoc: RepoDoc,
    dirs: readonly string[],
    current: () => boolean,
): Promise<string | undefined> => {
    const label = manifest.repo === `` ? `the workspace root` : manifest.repo;
    let failure: string | undefined;
    for (const dir of dirs) {
        // A sandbox switch mid-loop would aim the rest at the sandbox the owner just moved to.
        if (!current()) {
            return undefined;
        }
        const conversationId = conversationIdOf(manifest.runId, slugOf(dir));
        try {
            await startAgent(
                api,
                conversationId,
                packageBrief({
                    repo: manifest.repo,
                    label,
                    dir,
                    component: componentOfPackage(repoDoc, dir),
                    glossary: repoDoc.glossary,
                    components: repoDoc.components,
                }),
                manifest.pick,
            );
            posted.value.add(conversationId);
        } catch (error) {
            failure ??= `${dir}: ${messageOf(error, `the session could not be opened`)}`;
        }
    }
    return failure;
};

// Starts the package sessions one run still owes, once its map is written and its map agent has stopped. `roster` is
// what the caller already read; it decides only whether there is anything to do, and is read again under the lock
// before a single session opens. Safe to call on any trigger, from any window, any number of times.
export const advanceRun = async (api: IntenticApi, manifest: RunManifest, roster: readonly AgentSummary[]): Promise<void> => {
    const { runId, repo } = manifest;
    if (advancing.has(runId) || !mapFinished(roster, manifest)) {
        return;
    }
    advancing.add(runId);
    const current = sandboxScopeGuard();
    try {
        const text = await api.workspace.file(stagingPath(repo, REPO_DOC_TAIL));
        // No map means the map agent finished without one; package agents with no shared vocabulary are worse.
        const repoDoc = text === undefined ? undefined : parseRepoDoc(text);
        if (repoDoc === undefined) {
            return;
        }
        const staged = documentedDirs(await listStagedTails(api, repo));
        if (owed(manifest, repoDoc, staged, roster).length === 0) {
            recordFailure(runId, undefined);
            return;
        }
        await exclusively(`intentic.documentation.advance.${runId}`, async () => {
            // Read again under the lock: another window may have opened these while this one waited for it.
            const fresh = await readRoster(api);
            forget(fresh);
            const dirs = owed(manifest, repoDoc, staged, fresh);
            const failure = dirs.length === 0 ? undefined : await openSessions(api, manifest, repoDoc, dirs, current);
            if (current()) {
                recordFailure(runId, failure);
            }
        });
    } catch {
        // A read that failed this time is tried again on the next wake; nothing was opened on its account.
    } finally {
        advancing.delete(runId);
    }
};

// One read of the runs and the roster per wake, shared by every run. The advances themselves are not awaited: they wait
// on a lock and on the daemon one session at a time, and sandboxPoll's read lane is shared by every extension's badge.
// Answers whether some run's map is still being opened or written, the one phase that needs the quick timer.
const readAndAdvance = async (api: IntenticApi): Promise<boolean> => {
    const [manifests, roster] = await Promise.all([readManifests(api, known.value), readRoster(api)]);
    forget(roster);
    for (const manifest of runsToAdvance(manifests, Date.now())) {
        void advanceRun(api, manifest, roster);
    }
    return manifests.some((manifest) => !mapFinished(roster, manifest));
};

const { state: mapping, start: startReading, refresh: advanceRunsNow } = sandboxPoll<boolean>({
    host,
    everyMs: IDLE_MS,
    initial: () => false,
    read: readAndAdvance,
});

// For a moment that should not wait for the next wake: a run whose map has just been opened.
export { advanceRunsNow };

// Push onto context.subscriptions in activate(); one per window, for the extension's lifetime.
export const startRunAdvancer = (): Disposable => {
    const reading = startReading();
    // Quick only while a map is being written; idle, the file binding and the backstop above are what wake it.
    const quick = setInterval(() => {
        if (mapping.value) {
            advanceRunsNow();
        }
    }, MAP_POLL_MS);
    return {
        dispose: (): void => {
            clearInterval(quick);
            reading.dispose();
        },
    };
};
