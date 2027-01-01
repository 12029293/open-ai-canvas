import { Zip, ZipDeflate } from "fflate";

import { canDownloadCanvasNodeMedia, canvasMediaFileExtension, isCanvasMediaCompositePending } from "@/lib/canvas/canvas-media-download";
import { getResourceBlob } from "@/services/api/resources";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const NAME_PART_LIMIT = 80;

export type CanvasBatchDownloadItem = {
    /** 稳定标识（资源键优先），用于重试与去重。 */
    key: string;
    node: CanvasNodeData;
    fileName: string;
    relativePath: string;
    storageKey?: string;
    url?: string;
};

export type CanvasBatchDownloadCollectResult = {
    items: CanvasBatchDownloadItem[];
    /** 跳过数量：无媒体内容的占位节点、仍在合成的图层或加载失败风险未计入项。 */
    skippedCount: number;
};

export type CanvasBatchDownloadFailure = {
    name: string;
    reason: string;
    item: CanvasBatchDownloadItem;
};

export type CanvasBatchDownloadState = {
    running: boolean;
    total: number;
    completed: number;
    failed: CanvasBatchDownloadFailure[];
    skipped: number;
    currentName: string;
    zipFileName: string;
    zipBytes: number;
    cancelled?: boolean;
    saved?: boolean;
};

export function safeDownloadNamePart(value: string, fallback: string, maxLength = NAME_PART_LIMIT) {
    const normalized = value
        .trim()
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
        .replace(/\s+/g, " ")
        .replace(/_+/g, "_")
        .replace(/^[_. ]+|[_. ]+$/g, "")
        .slice(0, maxLength)
        .replace(/[. ]+$/g, "");
    if (!normalized) return fallback;
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(normalized) ? `_${normalized}` : normalized;
}

function nodeResourceKey(node: CanvasNodeData) {
    return node.metadata?.storageKey?.trim() || node.metadata?.content?.trim() || "";
}

function isHiddenBatchChild(node: CanvasNodeData, byId: Map<string, CanvasNodeData>) {
    const rootId = node.metadata?.batchRootId;
    if (!rootId) return false;
    const root = byId.get(rootId);
    return Boolean(root && !root.metadata?.imageBatchExpanded);
}

/**
 * 收集批量打包下载条目：
 * - 目标包含背板（frame）时，展开其全部可见子节点；包含多图根节点时，展开它的批次子图；
 * - 按 storageKey/content 去重（主图与批次子图指向同一资源时只下一份）；
 * - 只保留已有图片/视频/音频成品（content 或 storageKey），跳过生成中/空占位/未合成完成的节点。
 */
export function collectCanvasBatchDownloadItems(source: Iterable<CanvasNodeData>, targetIds?: Iterable<string>): CanvasBatchDownloadCollectResult {
    const allNodes = Array.from(source);
    const byId = new Map(allNodes.map((node) => [node.id, node]));
    const batchChildrenByRoot = new Map<string, CanvasNodeData[]>();
    for (const node of allNodes) {
        const rootId = node.metadata?.batchRootId;
        if (!rootId) continue;
        const root = byId.get(rootId);
        if (!root) continue;
        const order = new Map((root.metadata?.batchChildIds || []).map((id, index) => [id, index]));
        const list = batchChildrenByRoot.get(rootId) || [];
        list.push(node);
        batchChildrenByRoot.set(rootId, list);
        list.sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
    }

    let targetNodeIds: string[] = [];
    if (targetIds !== undefined) {
        targetNodeIds = Array.from(new Set(targetIds));
    } else {
        // 未指定目标（全画布）时：背板子项由背板展开、批次子图由根节点展开，避免重复遍历。
        targetNodeIds = allNodes
            .filter((node) => {
                if (node.parentId && isFrameNodeId(node.parentId, byId)) return false;
                if (node.metadata?.batchRootId) return false;
                return true;
            })
            .map((node) => node.id);
    }

    const orderedNodes: { node: CanvasNodeData; folder?: string }[] = [];
    const expandedRoots = new Set<string>();
    const expandNode = (node: CanvasNodeData, folder?: string) => {
        if (expandedRoots.has(node.id)) return;
        expandedRoots.add(node.id);
        orderedNodes.push({ node, folder });
        const children = batchChildrenByRoot.get(node.id);
        if (children?.length) {
            for (const child of children) expandNode(child, folder);
        }
    };

    for (const id of targetNodeIds) {
        const node = byId.get(id);
        if (!node) continue;
        if (node.type === CanvasNodeType.Frame) {
            const folder = safeDownloadNamePart(node.title, "背板", 48);
            const frameChildren = allNodes.filter((child) => child.parentId === node.id && !isHiddenBatchChild(child, byId));
            // 背板内按从上到下、从左到右排序，打包后文件顺序与画布视觉一致。
            frameChildren.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
            for (const child of frameChildren) expandNode(child, folder);
            continue;
        }
        const parent = node.parentId ? byId.get(node.parentId) : undefined;
        const folder = parent && parent.type === CanvasNodeType.Frame ? safeDownloadNamePart(parent.title, "背板", 48) : undefined;
        expandNode(node, folder);
    }

    const items: CanvasBatchDownloadItem[] = [];
    const seenResources = new Set<string>();
    const usedPaths = new Set<string>();
    let skippedCount = 0;

    for (const { node, folder } of orderedNodes) {
        if (!canDownloadCanvasNodeMedia(node) || isCanvasMediaCompositePending(node)) {
            skippedCount += 1;
            continue;
        }
        const resourceKey = nodeResourceKey(node);
        if (resourceKey && seenResources.has(resourceKey)) continue;
        if (resourceKey) seenResources.add(resourceKey);

        const ext = canvasMediaFileExtension(node);
        const base = safeDownloadNamePart(node.title, node.type === CanvasNodeType.Video ? "视频" : node.type === CanvasNodeType.Audio ? "音频" : "图片");
        const folderPrefix = folder ? `${folder}/` : "";
        let relativePath = `${folderPrefix}${base}.${ext}`;
        let counter = 2;
        while (usedPaths.has(relativePath)) {
            relativePath = `${folderPrefix}${base}-${counter}.${ext}`;
            counter += 1;
        }
        usedPaths.add(relativePath);
        items.push({
            key: `${resourceKey || node.id}:${node.id}:${items.length}`,
            node,
            fileName: relativePath.slice(folderPrefix.length),
            relativePath,
            storageKey: node.metadata?.storageKey?.trim() || undefined,
            url: node.metadata?.content?.trim() || undefined,
        });
    }

    return { items, skippedCount };
}

function isFrameNodeId(id: string, byId: Map<string, CanvasNodeData>) {
    return byId.get(id)?.type === CanvasNodeType.Frame;
}

export function buildCanvasBatchZipFileName(canvasTitle: string, now = new Date()) {
    const name = safeDownloadNamePart(canvasTitle, "画布", 60);
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
    return `${name}_打包下载_${stamp}.zip`;
}

/** 读取单个媒体文件字节：优先走带登录态与平台代理的资源 Blob 接口，避免跨域/CDN 拦截。 */
export async function fetchCanvasBatchDownloadBytes(item: CanvasBatchDownloadItem, signal?: AbortSignal): Promise<Uint8Array> {
    if (item.storageKey) {
        try {
            const blob = await getResourceBlob(item.storageKey, "browser-process");
            if (blob && blob.size > 0) return new Uint8Array(await blob.arrayBuffer());
        } catch (error) {
            if (signal?.aborted) throw error;
            // storageKey 读取失败时，若另有可直连地址则尝试回退
            if (!item.url || !(item.url.startsWith("data:") || item.url.startsWith("blob:"))) throw error;
        }
    }
    if (!item.url) throw new Error("媒体资源地址为空");
    const response = await fetch(item.url, { mode: "cors", signal });
    if (!response.ok) throw new Error(`资源读取失败（${response.status}）`);
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw new Error("资源内容为空");
    return new Uint8Array(buffer);
}

/**
 * 增量 ZIP 打包器（level 0 存储模式，PNG/JPG/MP4 已压缩格式无需二次压缩，CPU 开销极低）。
 * 内部使用 fflate 流式 Zip，所有块收集完成后一次性生成 Blob。
 */
export function createBatchZipWriter() {
    const chunks: Uint8Array[] = [];
    const zip = new Zip((err, data) => {
        if (err) throw err;
        if (data?.byteLength) chunks.push(data);
    });
    let finished = false;
    let aborted = false;
    return {
        addFile(relativePath: string, data: Uint8Array) {
            if (finished || aborted) return;
            const entry = new ZipDeflate(relativePath, { level: 0 });
            zip.add(entry);
            entry.push(data, true);
        },
        finish(): Blob {
            if (finished) throw new Error("ZIP 已完成");
            if (aborted) throw new Error("ZIP 已取消");
            finished = true;
            zip.end();
            return new Blob(chunks as BlobPart[], { type: "application/zip" });
        },
        abort() {
            aborted = true;
            chunks.length = 0;
            zip.terminate();
        },
    };
}
