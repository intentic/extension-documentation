import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import type { AgentRunPick, AgentSummary } from "@intentic/sandbox-contract";
import { computed, type ComputedRef, type Ref } from "vue";
import { advanceRunsNow } from "./advance.js";
import { mapBrief } from "./brief.js";
import { host } from "./host.js";
import { ANY_RUN_PREFIX, mapConversationId, runIdAt, runManifestPath, runPrefix } from "./paths.js";
import { isLive, messageOf, readManifests, readRoster, type RunManifest, startAgent } from "./runs.js";
import { documentedDirs, listStagedTails } from "./stagedTree.js";

// Each package gets an isolated fleet agent; the map runs first, since component grouping and vocabulary are
// cross-package judgements no single agent can make. This composable is the view's half: the rows it draws, Generate
// and Stop. Carrying a run from its map into the fan-out is advance.ts's, started at activation, so it happens whether
// or not this view, or this repository in it, is on screen.

const POLL_MS = 4000;

// Repositories whose Generate is still writing its manifest and opening its map, and why the last one that failed did,
// by repository. Module state, not the view's: leaving mid-start neither loses the failure nor re-arms the button, and a
// second press (this view again, or the same view remounted) finds the first still going.
export const generating = sandboxRef<ReadonlySet<string>>(() => new Set());
export const generateFailures = sandboxRef<Readonly<Record<string, string>>>(() => ({}));

export const dismissGenerateFailure = (repo: string): void => {
    const { [repo]: _dropped, ...rest } = generateFailures.value;
    generateFailures.value = rest;
};

export interface RunRow {
    readonly manifest: RunManifest;
    readonly agents: readonly AgentSummary[];
    readonly mapDone: boolean;
    readonly running: boolean;
    // Packages whose document is already staged, the run's real progress, read off disk rather than counted.
    readonly done: number;
    // How many packages this run owes, or undefined while the map has yet to discover them.
    readonly total: number | undefined;
}

export interface StartRunInput {
    readonly repo: string;
    readonly label: string;
    // Absent ⇒ document every package the map finds.
    readonly packages?: readonly string[] | undefined;
    // The caret's choice, when the reader made one. Recorded on the manifest so the whole fan-out inherits it.
    readonly pick?: NonNullable<AgentRunPick> | undefined;
}

export function useRuns(repo: Ref<string>) {
    const api = host();
    const queryClient = useQueryClient();
    const runsKey = computed(() => api.sandbox.key(`documentation-runs`, `manifests`));
    const agentsKey = computed(() => api.sandbox.key(`documentation-runs`, `agents`));

    const runsQuery = useQuery({
        queryKey: runsKey,
        enabled: computed(() => api.sandbox.reachable()),
        queryFn: async (): Promise<readonly RunManifest[]> => await readManifests(api),
    });

    const agentsQuery = useQuery({
        queryKey: agentsKey,
        enabled: computed(() => api.sandbox.reachable()),
        // Derives liveness from this query's own data, not a computed defined later: vue-query resolves
        // `refetchInterval` synchronously while building the observer, before such a const would exist.
        refetchInterval: (query) => {
            const agents = query.state.data ?? [];
            return agents.some((agent) => agent.id.startsWith(ANY_RUN_PREFIX) && isLive(agent)) ? POLL_MS : false;
        },
        queryFn: async (): Promise<readonly AgentSummary[]> => {
            try {
                return await readRoster(api);
            } catch {
                return [];
            }
        },
    });

    // Staged documents for the repo on screen, the run rows' progress. Keyed on the `documentation` prefix
    // contributes.files invalidates, so a write updates this without a poll.
    const stagedQuery = useQuery({
        queryKey: computed(() => api.sandbox.key(`documentation`, `staged-tails`, repo.value)),
        enabled: computed(() => api.sandbox.reachable()),
        queryFn: async () => documentedDirs(await listStagedTails(api, repo.value)),
    });

    // Annotated so the type doesn't walk back through three queries and degrade every `row` to `any`.
    const rows: ComputedRef<readonly RunRow[]> = computed(() => {
        const agents = agentsQuery.data.value ?? [];
        const staged = stagedQuery.data.value ?? [];
        return (runsQuery.data.value ?? [])
            .filter((manifest) => manifest.repo === repo.value)
            .map((manifest) => {
                const mapId = mapConversationId(manifest.runId);
                const mine = agents.filter((agent) => agent.id.startsWith(runPrefix(manifest.runId)));
                const mapAgent = agents.find((agent) => agent.id === mapId);
                const scope = manifest.packages;
                return {
                    manifest,
                    agents: mine,
                    // Absent from the roster means it finished and was archived, which is done, not pending.
                    mapDone: mapAgent === undefined || !isLive(mapAgent),
                    running: mine.some(isLive),
                    done: scope === undefined ? staged.length : scope.filter((dir) => staged.includes(dir)).length,
                    total: scope?.length,
                };
            });
    });

    // Never rejects: a refusal lands in generateFailures, where the view (this one or the next to open) shows it. A press
    // while the same repository's start is still going does nothing, which is what a second window or a remount would
    // otherwise turn into a second run with a second map.
    const start = async (input: StartRunInput): Promise<string | undefined> => {
        if (generating.value.has(input.repo)) {
            return undefined;
        }
        const current = sandboxScopeGuard();
        generating.value = new Set([...generating.value, input.repo]);
        dismissGenerateFailure(input.repo);
        try {
            const runId = runIdAt(Date.now());
            const manifest: RunManifest = {
                runId,
                createdAt: Date.now(),
                repo: input.repo,
                ...(input.packages === undefined ? {} : { packages: [...input.packages] }),
                ...(input.pick === undefined ? {} : { pick: input.pick }),
            };
            // Written before the first turn starts, so a run that dies mid-launch is still visible and advanceable.
            await api.workspace.write(runManifestPath(runId), `${JSON.stringify(manifest, undefined, 2)}\n`);
            void queryClient.invalidateQueries({ queryKey: api.sandbox.key(`documentation-runs`) });
            if (!current()) {
                return undefined;
            }
            await startAgent(api, mapConversationId(runId), mapBrief({ repo: input.repo, label: input.label }), input.pick);
            void queryClient.invalidateQueries({ queryKey: api.sandbox.key(`documentation-runs`) });
            // The map is live now: the advancer reads the roster quickly until it ends, then opens the packages.
            advanceRunsNow();
            return runId;
        } catch (error) {
            if (current()) {
                generateFailures.value = { ...generateFailures.value, [input.repo]: messageOf(error, `The documentation run could not be started.`) };
            }
            return undefined;
        } finally {
            if (current()) {
                generating.value = new Set([...generating.value].filter((entry) => entry !== input.repo));
            }
        }
    };

    const stop = async (runId: string): Promise<void> => {
        const row = rows.value.find((entry) => entry.manifest.runId === runId);
        await Promise.all(
            (row?.agents ?? []).filter(isLive).map((agent) =>
                api.sandbox.request(`/agent/stop`, {
                    method: `POST`,
                    headers: { "content-type": `application/json` },
                    body: JSON.stringify({ conversationId: agent.id }),
                }),
            ),
        );
        void queryClient.invalidateQueries({ queryKey: agentsKey.value });
    };

    return { rows, isLoading: runsQuery.isLoading, start, stop };
}
