<!-- Documentation serves workspace-wide and per-repo views. -->
<script setup lang="ts">
import {
    type AgentRunChoice,
    appLink,
    Button,
    ui,
    Icon,
    Modal,
    Notice,
    type NoticeModel,
    PageAction,
    type PickerOption,
    RepoPicker,
    SegmentedControl,
    SkeletonRows,
    SkeletonSnapshot,
    SplitView,
    useLoadingReveal,
    vSkeletonSource,
} from "@intentic/extension-ui";
import { computed, ref, watch } from "vue";
import { dismissFanOutFailure, fanOutFailures } from "./advance.js";
import { acknowledgeStaged } from "./attention.js";
import { documentAt, refreshDocumentPresence } from "./docPresence.js";
import DocFrame from "./DocFrame.vue";
import { readViewState } from "./docsPage.js";
import DocsNav from "./DocsNav.vue";
import DocPage from "./DocPage.vue";
import DocSkeleton from "./DocSkeleton.vue";
import { packageFigures } from "./figures.js";
import GenerateDialog from "./GenerateDialog.vue";
import { host } from "./host.js";
import { underRepo } from "./paths.js";
import { openingRepo, rememberRepo, rememberedRepo } from "./repoChoice.js";
import { useDocs, type DocSource } from "./useDocs.js";
import { dismissPublishFailure, publishFailures, publishing, usePublish, type Preflight } from "./usePublish.js";
import { dismissGenerateFailure, generateFailures, generating, useRuns } from "./useRuns.js";

// Bound by the host for a `directory` activation; absent for the rail's singleton, which picks its own.
const { repo: pinned } = defineProps<{ repo?: string }>();

const api = host();

const repos = computed(() => api.workspace.repos().map((facts) => facts.repo));
// Repo names are paths; shown `mono` so they read as machine names, not prose.
const repoOptions = computed<PickerOption[]>(() => repos.value.map((name) => ({ value: name, label: name, mono: true })));

// Which document is open lives in the query, never mirrored into a ref, so back/forward stay correct.
const query = computed(() => api.route.query());
// Last-opened repo, honored while the workspace still has it; a ref so re-emptying the URL updates it too.
const remembered = ref(rememberedRepo());
const repo = computed(() => pinned ?? query.value[`repo`] ?? openingRepo(repos.value, remembered.value, (name) => documentAt(name) !== undefined));
const label = computed(() => (repo.value === `` ? `the workspace root` : repo.value));
// undefined ⇒ the repository's own overview page.
const page = computed(() => query.value[`doc`]);
// The Overview's interactive page's own view state (`setState`), kept as JSON under one key so a focused map is a link
// and a reload or Back lands on it again.
const VIEW_KEY = `view`;
const viewState = computed(() => readViewState(query.value[VIEW_KEY]));

// Remembers only an explicit repo choice from the URL, never a fallback, which would freeze the first guess.
watch(
    () => query.value[`repo`],
    (chosen) => {
        if (pinned === undefined && chosen !== undefined) {
            remembered.value = chosen;
            rememberRepo(chosen);
        }
    },
    { immediate: true },
);

// Forces a fresh presence read when nothing else decides the opening repo, avoiding a shift once it lands.
if (pinned === undefined && remembered.value === undefined) {
    refreshDocumentPresence();
}

// Pushed, not replaced, so Back undoes moving to another document; selecting the overview drops the key rather than
// writing an empty one. The interactive page's state goes too: it is the Overview's, and Back brings it back with the
// entry that held it.
const openPage = (dir: string | undefined): void => api.route.setQuery({ doc: dir, [VIEW_KEY]: undefined }, { push: true });
// Replaced (not pushed), and clears the page: a document path only makes sense within its own repo.
const chooseRepo = (next: string): void => api.route.setQuery({ repo: next, doc: undefined, [VIEW_KEY]: undefined });
// Replaced, never pushed: the page's every click is not a step Back should walk through.
const keepViewState = (text: string | undefined): void => {
    if (text !== query.value[VIEW_KEY]) {
        api.route.setQuery({ [VIEW_KEY]: text });
    }
};
// A file the page names, opened in the Workspace: the Documentation view shows no topic pages, and the page's anchors
// are files.
const openRepoFile = (path: string): void => api.navigate(`/workspace/${underRepo(repo.value, path)}`);

const source = ref<DocSource>(`published`);
const SOURCES = [
    { label: `Published`, value: `published` as DocSource, title: `Committed in the repository` },
    { label: `Draft`, value: `staged` as DocSource, title: `Generated, not yet published` },
];

const { set, isLoading, hasStaged, usePackage, refresh } = useDocs(repo, source);
const packageQuery = usePackage(page);
// A package page is read on open, after the set: until it lands the page would claim it has no prose, so its read is
// part of the wait too.
const loading = computed(() => isLoading.value || packageQuery.isLoading.value);
// The open document, workspace-root-relative: what its remembered outline is kept under, so each page waits in its own
// shape rather than the last one read.
const docPath = computed(() => (page.value === undefined ? repo.value : underRepo(repo.value, page.value)));
// Drawn only once the wait has earned it, keyed on the document being read.
const outline = useLoadingReveal(loading, docPath);
// The rows drawn here, Generate and Stop. Carrying a run from its map into the fan-out is not this view's: advance.ts
// does it for every repository from activation, so it goes on when the picker moves to another repository or the view
// closes.
const { rows, start, stop } = useRuns(repo);
const { preflight, publish, discard } = usePublish();

// Switches to staged once per repo per new draft, not per `hasStaged` change, so publish can't pull it back.
const offered = ref<string | undefined>(undefined);
watch(
    [hasStaged, repo],
    ([staged, at]) => {
        if (staged && offered.value !== at) {
            offered.value = at;
            source.value = `staged`;
        }
    },
    { immediate: true },
);

// Viewing the draft is the acknowledgement; the badge clears only when actually looked at, not merely opened.
watch([source, repo, hasStaged], ([which, at, staged]) => {
    if (which === `staged` && staged) {
        void acknowledgeStaged(at);
    }
});

const index = computed(() => set.value?.index);
const entries = computed(() => index.value?.entries ?? []);
const activeRun = computed(() => rows.value.find((row) => row.running));

const generateOpen = ref(false);
const publishState = ref<Preflight | undefined>(undefined);
// Both read from module state (useRuns, usePublish), so a view opened mid-start or mid-publish sees it still going.
const generatingHere = computed(() => generating.value.has(repo.value));
const publishingHere = computed(() => publishing.value.has(repo.value));

// What went wrong with this repository's last Generate, publish or fan-out, kept in module state, so it is shown
// whenever this view is, not only if it happened to be open when it happened.
interface Failure {
    readonly key: string;
    readonly notice: NoticeModel;
    readonly dismiss: () => void;
}
const failures = computed<readonly Failure[]>(() => {
    const at = repo.value;
    const newest = rows.value[0]?.manifest.runId;
    const generated = generateFailures.value[at];
    const published = publishFailures.value[at];
    const fannedOut = newest === undefined ? undefined : fanOutFailures.value[newest];
    const found: Failure[] = [];
    if (generated !== undefined) {
        found.push({ key: `generate`, notice: { tone: `danger`, title: `Generating did not start.`, detail: generated }, dismiss: () => dismissGenerateFailure(at) });
    }
    if (published !== undefined) {
        const title = `Publishing did not finish. The draft is kept, so you can publish it again.`;
        found.push({ key: `publish`, notice: { tone: `danger`, title, detail: published }, dismiss: () => dismissPublishFailure(at) });
    }
    if (newest !== undefined && fannedOut !== undefined) {
        const title = `Not every package's agent could start. The missing ones are tried again by themselves.`;
        found.push({ key: `fan-out`, notice: { tone: `warning`, title, detail: fannedOut }, dismiss: () => dismissFanOutFailure(newest) });
    }
    return found;
});

const openPublish = async (): Promise<void> => {
    publishState.value = await preflight(repo.value);
};
// The dialog is this view's own question, closed whichever way the publish went; a failure is shown in the strips, from
// module state, rather than inside a dialog that would not be there after leaving and coming back.
const confirmPublish = async (): Promise<void> => {
    const state = publishState.value;
    const at = repo.value;
    if (state === undefined || publishingHere.value) {
        return;
    }
    const published = await publish(at, state.tails);
    publishState.value = undefined;
    // The draft toggle belongs to the repository on screen; one switched to mid-publish keeps its own.
    if (published && repo.value === at) {
        source.value = `published`;
        offered.value = undefined;
        refresh();
    }
};

// start() never rejects and refuses a second press for the same repository while the first is still opening its map;
// a failure lands in `failures` above.
const onStart = (dirs: readonly string[], pick: AgentRunChoice | undefined): void => {
    void start({
        repo: repo.value,
        label: label.value,
        // An explicit subset only when the user narrowed it; otherwise the map discovers the scope.
        ...(dirs.length === 0 ? {} : { packages: dirs }),
        // The caret's choice, if used, recorded on the run so every later agent opens on the same model and tier.
        ...(pick === undefined
            ? {}
            : { pick: { agent: pick.provider, model: pick.model, ...(pick.effort === undefined ? {} : { effort: pick.effort }) } }),
    });
};

// Each running writer is an ordinary agent: its chip opens the conversation in the docked chat.
const agentLink = (id: string) => appLink(api.href(`/agents/${id}`), () => api.chat.openAgent(id));
</script>

<template>
    <SplitView title="Documentation" scroll="page" :scroll-key="`${repo}/${page ?? ``}`" mobile="swap" :detail-open="page !== undefined">
        <template #actions>
            <!-- No "All repositories": a document is always one repository's. Remembering is repoChoice's, not the picker's. -->
            <RepoPicker v-if="pinned === undefined" :model-value="repo" :repos="repoOptions" @update:model-value="(next) => next !== undefined && chooseRepo(next)" />
            <SegmentedControl v-if="hasStaged" v-model="source" :options="SOURCES" />
            <PageAction icon="sparkles" label="Generate" primary :disabled="generatingHere" @click="generateOpen = true" />
        </template>

        <template #strips>
            <Notice v-for="failure in failures" :key="failure.key" :of="failure.notice" size="sm" dismiss-label="Dismiss" @dismiss="failure.dismiss" />

            <!-- The run strip's progress is read off documents on disk, not a counter. -->
            <div v-if="activeRun !== undefined" class="flex items-center gap-3 rounded-lg bg-content/4 px-3 py-2 text-xs">
                <Icon name="spinner" spin class="shrink-0 text-link" />
                <span class="text-content">
                    {{ activeRun.mapDone ? `Documenting packages` : `Reading the repository and drawing its map` }}
                    : {{ activeRun.done }}<template v-if="activeRun.total !== undefined"> of {{ activeRun.total }}</template> written
                </span>
                <div class="ml-auto flex items-center gap-1">
                    <Button
                        v-for="agent in activeRun.agents.slice(0, 6)"
                        :key="agent.id"
                        size="small"
                        severity="secondary"
                        text
                        :label="agent.id.split(`-`).slice(2).join(`-`) || `map`"
                        as="a"
                        v-bind="agentLink(agent.id)"
                    />
                    <Button size="small" severity="secondary" label="Stop" @click="stop(activeRun.manifest.runId)" />
                </div>
            </div>

            <!-- Publishing is deliberate: the button names the action, and unrelated changes are counted at confirmation. -->
            <div v-if="source === `staged` && hasStaged" class="flex flex-wrap items-center gap-3 rounded-lg bg-primary-600/10 px-3 py-2 text-xs">
                <Icon name="file-edit" class="shrink-0 text-link" />
                <span class="text-content">This is a draft. Nothing is in the repository until you publish it.</span>
                <div class="ml-auto flex items-center gap-2">
                    <Button
                        size="small"
                        severity="secondary"
                        text
                        label="Discard"
                        :disabled="publishingHere"
                        @click="discard(repo).then(() => (source = `published`))"
                    />
                    <Button size="small" :label="publishingHere ? `Publishing…` : `Publish to ${label}`" :disabled="publishingHere" @click="openPublish" />
                </div>
            </div>
        </template>

        <!-- Coverage, filtering and grouping live in `<DocsNav>`; this view just tracks which page is open. -->
        <template #rail>
            <!-- The contents arrive with the set, so they wait with it: an empty index would read "No package pages here
                 yet". This repository's contents as they last looked, the pinned Overview row and a section before that. -->
            <template v-if="isLoading">
                <SkeletonSnapshot v-if="outline" :of="`documentation.nav:${repo}`" label="Reading the contents…">
                    <div class="flex min-h-0 flex-1 flex-col" role="status" aria-busy="true">
                        <span class="sr-only">Reading the contents…</span>
                        <div class="pb-2"><SkeletonRows :rows="1" density="dense" /></div>
                        <span class="skeleton mb-1 ml-2 block h-2.5 w-20" aria-hidden="true" />
                        <div class="flex flex-col gap-0.5"><SkeletonRows :rows="5" density="dense" :lead="false" /></div>
                    </div>
                </SkeletonSnapshot>
            </template>
            <!-- A box of its own, so the imprint is the whole column; flex-1 keeps the rail's height chain for its scroller. -->
            <div v-else v-skeleton-source="`documentation.nav:${repo}`" class="flex min-h-0 flex-1 flex-col">
                <DocsNav :components="set?.repoDoc?.components ?? []" :index="index" :page="page" @open="openPage" />
            </div>
        </template>

        <!-- Shown only in the compact `swap` layout, where opening a page replaces the contents list and this is the only way back. -->
        <template #detail="{ compact }">
            <button v-if="compact && page !== undefined" type="button" :class="ui.textAction(`mb-2 shrink-0`)" @click="openPage(undefined)">
                <Icon name="arrow-left" class="text-2xs" />
                Contents
            </button>

            <!-- This document as it last looked here (a page varies too much for one outline to fit them all), and the
                 shared prose outline until it has been seen once. -->
            <SkeletonSnapshot v-if="loading && outline" :of="`documentation.page:${docPath}`" label="Reading the documentation…">
                <DocSkeleton />
            </SkeletonSnapshot>
            <!-- `min-h-figure`, not `flex-1`: there is no clamped parent to share, so `flex-1` would resolve to zero. -->
            <div v-else-if="loading" class="min-h-figure" />

            <!-- An invitation, not an error: no documents yet is the ordinary starting point, generated from here. -->
            <div
                v-else-if="set?.repoDoc === undefined && set?.prose === undefined && set?.html === undefined"
                v-skeleton-source="`documentation.page:${docPath}`"
                :class="ui.emptyState()"
            >
                <p class="text-sm">{{ label }} has no documentation yet.</p>
                <p class="mt-1 text-xs text-muted">
                    One agent will map the repository: its components, its vocabulary, what to read first, and then a further agent documents each
                    package. You review the result before anything is committed.
                </p>
                <Button size="small" label="Generate documentation" class="mt-3" :disabled="generatingHere" @click="generateOpen = true" />
            </div>

            <!-- The box around it stays put across pages, so the imprint has an element of its own, not a component's root. -->
            <div v-else v-skeleton-source="`documentation.page:${docPath}`">
                <DocPage
                    v-if="page === undefined"
                    key="overview"
                    :prose="set?.prose"
                    :anchors="[]"
                    :provenance="set?.repoDoc?.provenance"
                    :repo="repo"
                    :staleness="undefined"
                >
                    <template v-if="set?.html !== undefined" #lead>
                        <DocFrame
                            :html="set.html"
                            :repo="repo"
                            :repo-doc="set.repoDoc"
                            :index="set.index"
                            :state="viewState"
                            :memo="`${source}:${repo}`"
                            @open-doc="openPage"
                            @open-overview="openPage(undefined)"
                            @open-file="openRepoFile"
                            @state="keepViewState"
                        />
                    </template>
                </DocPage>
                <DocPage
                    v-else
                    :key="page"
                    :prose="packageQuery.data.value"
                    :figures="packageFigures(page, index, set?.repoDoc)"
                    :anchors="entries.find((entry) => entry.dir === page)?.anchors ?? []"
                    :repo="repo"
                    :staleness="entries.find((entry) => entry.dir === page)"
                />
            </div>
        </template>

        <GenerateDialog
            v-model="generateOpen"
            :label="label"
            :packages="[...entries.map((entry) => entry.dir), ...(index?.undocumented ?? [])].sort()"
            :index="index"
            @start="onStart"
        />

        <!-- Confirmation names the file count and flags that anything already staged here rides along with the commit. -->
        <Modal :open="publishState !== undefined" size="sm" :header="`Publish to ${label}`" @update:open="!publishingHere && (publishState = undefined)">
            <!-- Guarded: the box keeps drawing through its closing fade, after the preflight it describes is gone. -->
            <div v-if="publishState !== undefined" class="flex flex-col gap-4">
                <!-- `text-sm` spelled out: a host before the dialog redesign gives the body no reading size of its own. -->
                <p class="text-sm text-muted">
                    <!-- A package page is written as its own README; only the map lands under `docs/architecture/`. -->
                    {{ publishState.tails.length }} file{{ publishState.tails.length === 1 ? `` : `s` }} will be written, each package's
                    <span class="font-mono">README.md</span> and the map under <span class="font-mono">docs/architecture/</span>, and committed<template
                        v-if="publishState.branch !== ``"
                    >
                        on {{ publishState.branch }}</template
                    >.
                </p>
                <Notice v-if="publishState.foreign.length > 0" tone="warning">
                    This repository has {{ publishState.foreign.length }} other changed file{{ publishState.foreign.length === 1 ? `` : `s` }}.
                    Any of them you have already staged will be included in this commit.
                </Notice>
            </div>
            <template #footer>
                <Button severity="secondary" text label="Cancel" :disabled="publishingHere" @click="publishState = undefined" />
                <Button :label="publishingHere ? `Publishing…` : `Publish`" :disabled="publishingHere" @click="confirmPublish" />
            </template>
        </Modal>
    </SplitView>
</template>
