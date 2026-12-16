<!-- A repository's interactive page (repo.html), sealed in a frame on the Overview, at the height it says it needs. -->
<script lang="ts">
// The height each page last said it needs, kept across mounts: coming back to the Overview opens the frame at the size
// it had, so the prose below does not jump when the page says it again.
const lastHeights = new Map<string, number>();
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import type { DocIndex, RepoDoc } from "./docModel.js";
import {
    DOCS_SHELL,
    type DocsAsk,
    buildDocsPage,
    dataMessage,
    docsPageData,
    FRAME_MAX_HEIGHT,
    FRAME_MIN_HEIGHT,
    fontsMessage,
    PAGE_BLEED,
    pageMessage,
    readDocsAsk,
    themeMessage,
} from "./docsPage.js";
import { host } from "./host.js";
import { hostFontsCss, usePageTheme } from "./pageTheme.js";

const props = defineProps<{
    // The page as written, from whichever tree the view reads.
    html: string;
    repo: string;
    repoDoc: RepoDoc | undefined;
    index: DocIndex | undefined;
    // What the page last saved with `setState`, read back from the URL.
    state: unknown;
    // Which page this is, for the height it opens at.
    memo: string;
}>();

const emit = defineEmits<{
    openDoc: [dir: string];
    openOverview: [];
    openFile: [path: string];
    // The JSON text to keep in the URL, or undefined to drop it.
    state: [text: string | undefined];
}>();

const api = host();
const theme = usePageTheme(api);
const frame = useTemplateRef<HTMLIFrameElement>(`frame`);

// Before the page has said how tall it is: what it said last time here, else a box the size of a figure.
const PLACEHOLDER = 480;
const clamp = (height: number): number => Math.min(FRAME_MAX_HEIGHT, Math.max(FRAME_MIN_HEIGHT, Math.ceil(height)));
const reported = ref<number>();
const height = computed(() => clamp(reported.value ?? lastHeights.get(props.memo) ?? PLACEHOLDER));
// Drawn once the page has laid itself out (its first height), so a frame mid-write never flashes.
const shown = ref(false);
// A new page text is a new document: the frame is drawn again, from its shell.
const generation = ref(0);
watch(
    () => props.html,
    () => {
        generation.value += 1;
        shown.value = false;
        alive = false;
    },
);

const post = (message: unknown): void => {
    frame.value?.contentWindow?.postMessage(message, `*`);
};

const data = () => docsPageData(props.repo, props.repoDoc, props.index, props.state);

// What the page now loading was built with. Anything that moves between the build and the page's first height went to
// a shell that ignores it, so the first height after each build catches the page up (`settle`).
let built: { readonly theme: unknown; readonly set: readonly unknown[]; readonly fonts: boolean } | undefined;
let alive = false;

// The host's faces, once read: carried in the page's head from then on, and posted to a page already drawn without.
let fonts = ``;
void hostFontsCss(theme.value).then((css) => {
    fonts = css;
    if (alive) {
        settle();
    }
});

const settle = (): void => {
    if (built === undefined) {
        return;
    }
    if (!built.fonts && fonts !== ``) {
        post(fontsMessage(fonts));
    }
    if (built.theme !== theme.value) {
        post(themeMessage(theme.value));
    }
    if (built.set.some((part, at) => part !== [props.repo, props.repoDoc, props.index][at])) {
        post(dataMessage(data()));
    }
    built = { theme: theme.value, set: [props.repo, props.repoDoc, props.index], fonts: built.fonts || fonts !== `` };
};

// The set changed under a page that is open: re-delivered, never by reloading it, so what the reader opened stays open.
// Watched by identity, which the query keeps for anything whose content did not change; the state is the page's own and
// is not news to it.
watch([() => props.repo, () => props.repoDoc, () => props.index], () => post(dataMessage(data())));
// The look changed: posted, so the page restyles in place.
watch(theme, (next) => post(themeMessage(next)));

// The reader is in this frame and has just pressed something: the bar every ask that moves the view has to clear, so a
// page's script on its own, at load or on a timer, can take nobody anywhere.
const pressedHere = (): boolean => document.activeElement === frame.value && navigator.userActivation?.isActive !== false;

const act = (ask: DocsAsk): void => {
    switch (ask.kind) {
        case `ready`:
            // Built for this load: the newest set, the current theme, and the state the URL holds now.
            built = { theme: theme.value, set: [props.repo, props.repoDoc, props.index], fonts: fonts !== `` };
            alive = false;
            post(pageMessage(buildDocsPage(props.html, theme.value, data(), fonts)));
            return;
        case `size`: {
            const next = clamp(ask.height);
            reported.value = next;
            lastHeights.set(props.memo, next);
            shown.value = true;
            if (!alive) {
                alive = true;
                settle();
            }
            return;
        }
        case `openDoc`:
            if (pressedHere()) {
                emit(`openDoc`, ask.dir);
            }
            return;
        case `openOverview`:
            if (pressedHere()) {
                emit(`openOverview`);
            }
            return;
        case `openFile`:
            if (pressedHere()) {
                emit(`openFile`, ask.path);
            }
            return;
        case `openLink`:
            if (pressedHere()) {
                window.open(ask.url, `_blank`, `noopener,noreferrer`);
            }
            return;
        case `setState`:
            emit(`state`, ask.state);
            return;
    }
};

const onMessage = (event: MessageEvent): void => {
    if (frame.value === null || event.source !== frame.value.contentWindow) {
        return;
    }
    const ask = readDocsAsk(event.data);
    if (ask !== undefined) {
        act(ask);
    }
};

// A page's script may not take the keyboard: focus that lands in the frame without the reader's own press goes back
// where it was, so nothing typed for the docked chat is read by a page that grabbed it on load (the chat's frame does
// the same).
let lastFocus: HTMLElement | undefined;
const noteFocus = (event: FocusEvent): void => {
    if (event.target instanceof HTMLElement && event.target !== frame.value) {
        lastFocus = event.target;
    }
};
const onWindowBlur = (): void => {
    queueMicrotask(() => {
        if (frame.value === null || document.activeElement !== frame.value || navigator.userActivation === undefined) {
            return;
        }
        if (!navigator.userActivation.isActive) {
            frame.value.blur();
            lastFocus?.focus({ preventScroll: true });
        }
    });
};

onMounted(() => {
    window.addEventListener(`message`, onMessage);
    window.addEventListener(`blur`, onWindowBlur);
    document.addEventListener(`focusin`, noteFocus, true);
});
onBeforeUnmount(() => {
    window.removeEventListener(`message`, onMessage);
    window.removeEventListener(`blur`, onWindowBlur);
    document.removeEventListener(`focusin`, noteFocus, true);
});
</script>

<template>
    <!-- The box holds the page's height from the first frame, so the prose below does not move when it arrives. Styles
         inline rather than as utilities: the host's stylesheet carries only the utilities its own build saw. -->
    <div :style="{ position: `relative`, width: `100%`, height: `${height}px` }">
        <!-- Scripts only: an opaque origin, no same-origin reach, no top navigation, no popups, no forms. -->
        <iframe
            :key="generation"
            ref="frame"
            :srcdoc="DOCS_SHELL"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            :title="`${repo === `` ? `The workspace root` : repo}, interactive overview`"
            :style="{
                position: `absolute`,
                top: `0`,
                left: `-${PAGE_BLEED}px`,
                width: `calc(100% + ${2 * PAGE_BLEED}px)`,
                height: `100%`,
                border: `0`,
                display: `block`,
                maxWidth: `none`,
                opacity: shown ? 1 : 0,
                transition: `opacity 150ms`,
                // Matching the page's own scheme keeps the frame transparent: a mismatch paints it an opaque canvas.
                colorScheme: theme.appearance,
            }"
        />
    </div>
</template>
