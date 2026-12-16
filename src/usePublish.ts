import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import { useQueryClient } from "@tanstack/vue-query";
import { GitStatusSchema } from "@intentic/sandbox-contract";
import { refreshDocumentPresence } from "./docPresence.js";
import { host } from "./host.js";
import { publishedTail, stagingDir, stagingPath } from "./paths.js";
import { messageOf } from "./runs.js";
import { listStagedTails } from "./stagedTree.js";

// Turns a staged set into one commit the owner asked for; deliberately not automatic. Commits without `all`, staging
// only its own paths, so unrelated edits in a live workspace aren't swept in. Anything already staged before publishing
// still rides along; preflight reports it as `foreign` rather than hiding the gap.

// The daemon's git routes address the workspace root as "root"; every other repo is its root-relative dir.
const gitRepo = (repo: string): string => (repo === `` ? `root` : repo);

// Repositories whose publish is still writing, staging or committing, and why the last one that failed did, by
// repository. Module state, not the view's: a publish outlives the view that confirmed it, so coming back mid-publish
// finds it still running (and Publish refused) rather than an idle button that would write and commit it all again.
export const publishing = sandboxRef<ReadonlySet<string>>(() => new Set());
export const publishFailures = sandboxRef<Readonly<Record<string, string>>>(() => ({}));

export const dismissPublishFailure = (repo: string): void => {
    const { [repo]: _dropped, ...rest } = publishFailures.value;
    publishFailures.value = rest;
};

export interface Preflight {
    readonly tails: readonly string[];
    // Changed paths in this repo that are not part of the document set; what may ride along with the commit.
    readonly foreign: readonly string[];
    readonly branch: string;
}

export function usePublish() {
    const api = host();
    const queryClient = useQueryClient();

    const readStaged = async (repo: string, tail: string): Promise<string | undefined> => await api.workspace.file(stagingPath(repo, tail));

    const preflight = async (repo: string): Promise<Preflight> => {
        const tails = await listStagedTails(api, repo);
        let branch = ``;
        let foreign: readonly string[] = [];
        try {
            const status = GitStatusSchema.parse(await api.sandbox.json(`/git/${encodeURIComponent(gitRepo(repo))}/status`));
            branch = status.branch;
            // Only the path after the porcelain status columns matters. "Foreign" compares against the exact paths this
            // publish writes, not a directory prefix, since a package's README no longer lives under one root.
            const mine = new Set(tails.map((tail) => publishedTail(tail)));
            foreign = status.files.map((line) => line.replace(/^\S+\s+/, ``)).filter((path) => !mine.has(path));
        } catch {
            // Not a git repo, or no HEAD yet; publishing will fail loudly at the commit, nothing to warn about here.
        }
        return { tails, foreign, branch };
    };

    // One step of a publish. Refused once the sandbox has switched under it: the rest would land in the one just opened.
    const send = async (current: () => boolean, path: string, method: string, body: unknown): Promise<void> => {
        if (!current()) {
            throw new Error(`The sandbox changed while publishing; nothing further was written.`);
        }
        await api.sandbox.json(path, { method, headers: { "content-type": `application/json` }, body: JSON.stringify(body) });
    };

    const publishTails = async (repo: string, tails: readonly string[], current: () => boolean): Promise<void> => {
        const route = `/git/${encodeURIComponent(gitRepo(repo))}`;
        const paths: string[] = [];
        for (const tail of tails) {
            const content = await readStaged(repo, tail);
            if (content === undefined) {
                continue;
            }
            const path = publishedTail(tail);
            await send(current, `${route}/file`, `PUT`, { repo: gitRepo(repo), path, content });
            paths.push(path);
        }
        if (paths.length === 0) {
            return;
        }
        await send(current, `${route}/stage`, `POST`, { repo: gitRepo(repo), paths });
        await send(current, `${route}/commit`, `POST`, {
            repo: gitRepo(repo),
            message: `docs: publish architecture documentation\n\n${paths.length} file${paths.length === 1 ? `` : `s`}, package READMEs and the repository map.`,
        });
        await send(current, `/workspace/entry`, `DELETE`, { path: stagingDir(repo) });
        void queryClient.invalidateQueries({ queryKey: api.sandbox.key(`documentation`) });
        // Tree icons are module state on a slow poll, not a query; invalidation can't reach them, so refresh directly.
        refreshDocumentPresence();
    };

    // Write, stage, commit, then drop the draft, deleted last and only once every step before it was answered: each goes
    // through `json`, which throws the daemon's words on a refusal, where `request` hands back a failed Response as if it
    // were done, and the draft was deleted after a commit that never happened. A failed publish leaves the staged set
    // retryable. Never rejects: answers whether it published, the reason it did not kept in publishFailures.
    const publish = async (repo: string, tails: readonly string[]): Promise<boolean> => {
        if (publishing.value.has(repo)) {
            return false;
        }
        const current = sandboxScopeGuard();
        publishing.value = new Set([...publishing.value, repo]);
        dismissPublishFailure(repo);
        try {
            await publishTails(repo, tails, current);
            return true;
        } catch (error) {
            if (current()) {
                publishFailures.value = { ...publishFailures.value, [repo]: messageOf(error, `The documentation could not be published.`) };
            }
            return false;
        } finally {
            if (current()) {
                publishing.value = new Set([...publishing.value].filter((entry) => entry !== repo));
            }
        }
    };

    const discard = async (repo: string): Promise<void> => {
        await api.sandbox.request(`/workspace/entry`, {
            method: `DELETE`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ path: stagingDir(repo) }),
        });
        void queryClient.invalidateQueries({ queryKey: api.sandbox.key(`documentation`) });
        // Tree icons are module state on a slow poll, not a query; invalidation can't reach them, so refresh directly.
        refreshDocumentPresence();
    };

    return { preflight, publish, discard };
}
