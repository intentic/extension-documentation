import type { IntenticApi } from "@intentic/extension-api";
import { type AgentRunPick, AgentRunPickSchema, type AgentSummary, AgentsListSchema, WorkspaceChildrenSchema } from "@intentic/sandbox-contract";
import { RUNS_DIR, runManifestPath, SCAN_RUNS } from "./paths.js";

// A run's record on disk and the daemon calls every part of a run makes, shared by the view's rows (useRuns) and the
// runner that carries a run into its fan-out (advance.ts), so the two read one manifest and one roster the same way.

export const isLive = (agent: AgentSummary): boolean => agent.status === `running` || agent.status === `awaiting`;

export interface RunManifest {
    readonly runId: string;
    readonly createdAt: number;
    readonly repo: string;
    // Packages in scope, or absent for whatever the map finds; a later run can narrow once an index exists.
    readonly packages?: readonly string[];
    /* The model every session in this run opens on, when the reader used the caret beside Generate. */
    readonly pick?: NonNullable<AgentRunPick>;
}

export const parseManifest = (text: string): RunManifest | undefined => {
    try {
        const body = JSON.parse(text) as Record<string, unknown>;
        const runId = body[`runId`];
        const repo = body[`repo`];
        const packages = body[`packages`];
        // Read back through the contract's own schema: both halves of the pair or neither (a model id means
        // nothing without the provider that vends it, so half a pick off disk is worse than none), and every
        // knob it carries comes with it, without this reader having to be told each time one is added.
        const pick = AgentRunPickSchema.safeParse(body[`pick`]);
        if (typeof runId !== `string` || typeof repo !== `string`) {
            return undefined;
        }
        return {
            runId,
            repo,
            createdAt: typeof body[`createdAt`] === `number` ? (body[`createdAt`] as number) : 0,
            packages: Array.isArray(packages) ? packages.filter((dir): dir is string => typeof dir === `string`) : undefined,
            ...(pick.success && pick.data !== undefined ? { pick: pick.data } : {}),
        };
    } catch {
        return undefined;
    }
};

// The newest SCAN_RUNS runs, newest first. `known` holds manifests already read: a manifest is written once, as its
// run starts, and never again, so a caller that lists runs on every wake reads each one only the first time.
export const readManifests = async (api: IntenticApi, known?: Map<string, RunManifest>): Promise<readonly RunManifest[]> => {
    let listing: unknown;
    try {
        listing = await api.sandbox.json(`/workspace/children?path=${encodeURIComponent(RUNS_DIR)}`);
    } catch {
        // No runs directory is the ordinary state of a sandbox nobody has generated documentation in.
        return [];
    }
    const dirs = WorkspaceChildrenSchema.parse(listing)
        .entries.filter((entry) => entry.type === `dir`)
        // Run ids are base-36 timestamps, so the newest sort last, take the tail and reverse.
        .toSorted((left, right) => left.name.localeCompare(right.name))
        .slice(-SCAN_RUNS)
        .toReversed();
    const manifests = await Promise.all(
        dirs.map(async (entry) => {
            const held = known?.get(entry.name);
            if (held !== undefined) {
                return held;
            }
            const text = await api.workspace.file(runManifestPath(entry.name));
            // Half-written or absent is not remembered, so the next read tries it again.
            const manifest = text === undefined ? undefined : parseManifest(text);
            if (manifest !== undefined) {
                known?.set(entry.name, manifest);
            }
            return manifest;
        }),
    );
    return manifests.filter((manifest): manifest is RunManifest => manifest !== undefined);
};

// The whole fleet as it stands now; the join to a run is a prefix filter over these ids, never a stored list.
export const readRoster = async (api: IntenticApi): Promise<readonly AgentSummary[]> => AgentsListSchema.parse(await api.sandbox.json(`/agents`)).agents;

// Opens one of a run's sessions. `unattended` + `runRole`, usually with no model, so the daemon fills one in from that
// role's list; `pick` overrides it, read off the manifest so every session in the fan-out (even ones started later, by
// another window) agrees. Through `json`, which throws the daemon's own words on a refusal, so a session that was never
// opened can never read as started.
export const startAgent = async (api: IntenticApi, conversationId: string, prompt: string, pick?: RunManifest[`pick`]): Promise<void> => {
    await api.sandbox.json(`/agent`, {
        method: `POST`,
        headers: { "content-type": `application/json` },
        body: JSON.stringify({
            prompt,
            conversationId,
            isolated: true,
            permissionMode: `bypassPermissions`,
            unattended: true,
            // Which of the owner's model lists pays for it (Sandbox ▸ Agent ▸ Models).
            runRole: `documentation-run`,
            // Spread verbatim: the pick's fields ARE the turn's (contract AgentRunPickSchema).
            ...pick,
        }),
    });
};

// What a caught failure says, for a line a person reads beside the action that failed.
export const messageOf = (error: unknown, fallback: string): string =>
    error instanceof Error && error.message !== `` ? error.message : typeof error === `string` && error !== `` ? error : fallback;
