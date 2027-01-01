import { translate } from "@/i18n";
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { App } from "antd";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { FOLDER_COLLAPSED_HEIGHT, FOLDER_COLLAPSED_WIDTH, FRAME_COLLAPSED_HEIGHT, FRAME_COLLAPSED_WIDTH, getFrameChildIds, isCanvasFolderNode, isFrameNode } from "@/lib/canvas/canvas-frame";
import { buildCanvasMediaDownloadFileName, canvasMediaFileExtension, downloadImageConvertedToFormat, preferredImageDownloadFormat, withFileExtension } from "@/lib/canvas/canvas-media-download";
import { buildCanvasBatchZipFileName, collectCanvasBatchDownloadItems, createBatchZipWriter, fetchCanvasBatchDownloadBytes, type CanvasBatchDownloadFailure, type CanvasBatchDownloadItem, type CanvasBatchDownloadState } from "@/lib/canvas/canvas-batch-download";
import { resourceIdFromStorageKey, resourceFileUrl } from "@/services/api/resources";
import { writeCanvasNodePrompt } from "@/lib/canvas/canvas-node-prompt";
import { applyBatchPrimaryImage, applyNodeConfigPatch } from "@/lib/canvas/canvas-project-domain";
import { resetGenerationTaskMetadata } from "@/lib/canvas/canvas-project-generation";
import { CONTENT_MODERATION_ERROR_CODE, isContentModerationError } from "@/lib/generation-error";
import { downloadBrowserMedia, startBrowserDownload } from "@/services/browser-download";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { canvasEditLeases } from "@/services/canvas-edit-leases";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasFolderStyle, type CanvasFolderTheme, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "@/types/canvas";

// 批量打包下载并发拉取数：避免同时打满连接，也避免触发浏览器「下载多个文件」权限拦截。
const BATCH_DOWNLOAD_CONCURRENCY = 4;

type UseCanvasNodeEditorOptions = {
    config: AiConfig;
    canvasId: string;
    canvasTitle: string;
    domainProjectId?: string;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setToolbarNodeId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
};

export function useCanvasNodeEditor({ config, canvasId, canvasTitle, domainProjectId, nodesRef, setNodes, setSelectedNodeIds, setSelectedConnectionId, setDialogNodeId, setToolbarNodeId, setHoveredNodeId }: UseCanvasNodeEditorOptions) {
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const [collapsingBatchIds, setCollapsingBatchIds] = useState<Set<string>>(new Set());
    const [openingBatchIds, setOpeningBatchIds] = useState<Set<string>>(new Set());
    const batchMotionTimers = useRef(new Map<string, number>());
    useEffect(
        () => () => {
            batchMotionTimers.current.forEach((timer) => window.clearTimeout(timer));
        },
        [],
    );

    const handleNodeResize = useCallback(
        (nodeId: string, width: number, height: number, position?: Position) => {
            setNodes((current) => {
                let changed = false;
                const next = current.map((node) => {
                    if (node.id !== nodeId || node.metadata?.locked) return node;
                    const nextPosition = position || node.position;
                    if (node.width === width && node.height === height && node.position.x === nextPosition.x && node.position.y === nextPosition.y) return node;
                    changed = true;
                    // 打上「用户手动定过尺寸」标记：图片按真实比例自动适配时要避让它，
                    // 否则每次图片重新加载都会把用户拉过的尺寸改回去。
                    const resized = { ...node, width, height, position: nextPosition, metadata: { ...node.metadata, manualSize: true } };
                    if (!isFrameNode(node) || node.metadata?.frame?.collapsed) return resized;
                    return { ...resized, metadata: { ...resized.metadata, frame: { collapsed: false, expandedWidth: width, expandedHeight: height } } };
                });
                return changed ? next : current;
            });
        },
        [setNodes],
    );

    const toggleFrameCollapsed = useCallback(
        (nodeId: string) => {
            const frame = nodesRef.current.find((node) => node.id === nodeId && isFrameNode(node));
            if (!frame) return;
            const collapsed = Boolean(frame.metadata?.frame?.collapsed);
            const childIds = getFrameChildIds(nodeId, nodesRef.current);
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId) return node;
                    const frameState = node.metadata?.frame;
                    const folder = isCanvasFolderNode(node);
                    return collapsed
                        ? {
                              ...node,
                              width: frameState?.expandedWidth || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].width,
                              height: frameState?.expandedHeight || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].height,
                              metadata: {
                                  ...node.metadata,
                                  frame: { collapsed: false, expandedWidth: frameState?.expandedWidth || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].width, expandedHeight: frameState?.expandedHeight || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].height },
                              },
                          }
                        : {
                              ...node,
                              width: folder ? FOLDER_COLLAPSED_WIDTH : FRAME_COLLAPSED_WIDTH,
                              height: folder ? FOLDER_COLLAPSED_HEIGHT : FRAME_COLLAPSED_HEIGHT,
                              metadata: { ...node.metadata, frame: { collapsed: true, expandedWidth: node.width, expandedHeight: node.height } },
                          };
                }),
            );
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            setDialogNodeId((current) => (current && childIds.has(current) ? null : current));
            setToolbarNodeId(null);
            setHoveredNodeId(null);
        },
        [nodesRef, setDialogNodeId, setHoveredNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId],
    );

    const handleNodeTitleChange = useCallback(
        (nodeId: string, title: string) => {
            const node = nodesRef.current.find((node) => node.id === nodeId);
            if (!node || node.metadata?.locked || node.title === title || !canvasEditLeases.input(canvasId, nodeId)) return;
            // 标记为用户命名：之后原位重新生成沿用这个名称，不再用提示词开头覆盖。标题逐字输入时 metadata 只换一次引用。
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, title, metadata: node.metadata?.manualTitle ? node.metadata : { ...node.metadata, manualTitle: true } } : node)));
        },
        [canvasId, nodesRef, setNodes],
    );

    const handleFolderStyleChange = useCallback(
        (nodeId: string, style: CanvasFolderStyle) => {
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId || !isCanvasFolderNode(node)) return node;
                    const folder = node.metadata!.folder!;
                    return { ...node, metadata: { ...node.metadata, folder: { ...folder, style, createdAt: folder.createdAt || new Date().toISOString() } } };
                }),
            );
        },
        [setNodes],
    );

    const handleFolderThemeChange = useCallback(
        (nodeId: string, theme: CanvasFolderTheme) => {
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId || !isCanvasFolderNode(node)) return node;
                    const folder = node.metadata!.folder!;
                    return { ...node, metadata: { ...node.metadata, folder: { ...folder, theme, themeCover: undefined, createdAt: folder.createdAt || new Date().toISOString() } } };
                }),
            );
        },
        [setNodes],
    );

    const toggleNodeFreeResize = useCallback(
        (nodeId: string) => {
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId) return node;
                    const freeResize = !node.metadata?.freeResize;
                    if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                    const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                    const height = node.width / ratio;
                    return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
                }),
            );
        },
        [setNodes],
    );

    const handleNodeContentChange = useCallback(
        (nodeId: string, content: string) => {
            const node = nodesRef.current.find((node) => node.id === nodeId);
            if (!node || node.metadata?.locked || node.metadata?.content === content || !canvasEditLeases.input(canvasId, nodeId)) return;
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content, richText: undefined } } : node)));
        },
        [canvasId, nodesRef, setNodes],
    );

    const toggleBatchExpanded = useCallback(
        (nodeId: string) => {
            const root = nodesRef.current.find((node) => node.id === nodeId);
            if (!root?.metadata?.isBatchRoot) return;
            const isExpanded = Boolean(root.metadata.imageBatchExpanded);
            window.clearTimeout(batchMotionTimers.current.get(nodeId));
            const updateMotionState = isExpanded ? setCollapsingBatchIds : setOpeningBatchIds;
            const clearMotionState = isExpanded ? setOpeningBatchIds : setCollapsingBatchIds;
            clearMotionState((current) => {
                const next = new Set(current);
                next.delete(nodeId);
                return next;
            });
            updateMotionState((current) => new Set(current).add(nodeId));
            batchMotionTimers.current.set(
                nodeId,
                window.setTimeout(
                    () => {
                        batchMotionTimers.current.delete(nodeId);
                        updateMotionState((current) => {
                            const next = new Set(current);
                            next.delete(nodeId);
                            return next;
                        });
                    },
                    isExpanded ? 320 : 445 + (root.metadata.batchChildIds?.length || 1) * 24,
                ),
            );
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, imageBatchExpanded: !node.metadata?.imageBatchExpanded } } : node)));
        },
        [nodesRef, setNodes],
    );

    const setBatchPrimary = useCallback(
        (child: CanvasNodeData) => {
            const rootId = child.metadata?.batchRootId;
            if (!rootId || !child.metadata?.content) return;
            setNodes((current) => current.map((node) => (node.id === rootId ? applyBatchPrimaryImage(node, child) : node)));
        },
        [setNodes],
    );

    const handleNodePromptChange = useCallback(
        (nodeId: string, prompt: string): boolean => {
            const node = nodesRef.current.find((node) => node.id === nodeId);
            if (!node || node.metadata?.locked) return false;
            if (prompt === (node.metadata?.composerContent ?? node.metadata?.prompt ?? "")) return true;
            if (!canvasEditLeases.input(canvasId, nodeId)) return false;
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId) return node;
                    const previousPrompt = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
                    const promptChanged = prompt !== previousPrompt;
                    const moderationFailure = node.metadata?.generationErrorCode === CONTENT_MODERATION_ERROR_CODE || isContentModerationError(node.metadata?.errorDetails);
                    const metadata = moderationFailure && promptChanged ? resetGenerationTaskMetadata(node.metadata, node.metadata?.content ? "success" : "idle") : node.metadata;
                    return writeCanvasNodePrompt(node, prompt, {
                        metadata,
                        clearPromptTemplate: promptChanged && Boolean(metadata?.promptTemplateOperation),
                    });
                }),
            );
            return true;
        },
        [canvasId, nodesRef, setNodes],
    );

    const handleConfigNodeChange = useCallback(
        (nodeId: string, patch: Partial<CanvasNodeMetadata>): boolean => {
            const target = nodesRef.current.find((node) => node.id === nodeId);
            if (!target) return false;
            const changesPrompt = (["prompt", "composerContent"] as const).some((key) => Object.hasOwn(patch, key) && patch[key] !== target.metadata?.[key]);
            if (changesPrompt && (target.metadata?.locked || !canvasEditLeases.input(canvasId, nodeId))) return false;
            setNodes((current) => {
                const next = current.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch, config) : node));
                // 生成入口读取 nodesRef；同步写入，避免刚修改工作流比例就立即生成时仍提交旧值。
                nodesRef.current = next;
                return next;
            });
            if (!patch.assetCategory) return true;
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node?.metadata?.content?.trim()) return true;
            const updatedNode = applyNodeConfigPatch(node, patch, config);
            void ensureCanvasNodeAsset({ canvasId, domainProjectId, node: updatedNode, source: "canvas-manual", category: patch.assetCategory })
                .then(async (result) => {
                    setNodes((current) => current.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, assetId: result.assetId } } : item)));
                    if (domainProjectId) await queryClient.invalidateQueries({ queryKey: ["project", domainProjectId] });
                    message.success(translate("canvasPage.nodeEditor.assetCategoryUpdated"));
                })
                .catch((error) => message.error(error instanceof Error ? error.message : translate("canvasPage.nodeEditor.assetCategoryFailed")));
            return true;
        },
        [canvasId, config, domainProjectId, message, nodesRef, queryClient, setNodes],
    );

    const downloadNodeImage = useCallback(
        async (node: CanvasNodeData) => {
            if (node.metadata?.imageLayerGroup?.compositeStatus && node.metadata.imageLayerGroup.compositeStatus !== "ready") {
                message.warning(translate("canvasPage.nodeEditor.waitCompositeDownload"));
                return;
            }
            const supported = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio;
            const content = node.metadata?.content?.trim();
            const storageKey = node.metadata?.storageKey?.trim();
            if (!supported || (!content && !storageKey)) return;
            try {
                const downloadName = buildCanvasMediaDownloadFileName(canvasTitle, node);
                // 兑现图像设置里的输出格式：模型/渠道可能忽略 output_format 仍返回 PNG。
                const targetFormat = preferredImageDownloadFormat(node);
                const currentExtension = canvasMediaFileExtension(node);
                const needsConversion = Boolean(targetFormat && currentExtension !== targetFormat && currentExtension !== (targetFormat === "jpeg" ? "jpg" : targetFormat));
                if (targetFormat && needsConversion) {
                    // jpeg：平台端转码（/file?format=jpeg 同源输出，<a download> 可命名，无跨域限制）。
                    if (targetFormat === "jpeg" && storageKey) {
                        const resourceId = resourceIdFromStorageKey(storageKey);
                        if (resourceId) {
                            startBrowserDownload(`${resourceFileUrl(resourceId)}?format=jpeg`, withFileExtension(downloadName, "jpg"));
                            return;
                        }
                    }
                    // webp：客户端转码，能读到字节时生效；失败回退原图直下。
                    try {
                        await downloadImageConvertedToFormat({ storageKey, url: content, fileName: downloadName, format: targetFormat });
                        return;
                    } catch {
                        // 落到原图下载，保证下载永远可用。
                    }
                }
                await downloadBrowserMedia({ storageKey, url: content, fileName: downloadName });
            } catch (error) {
                message.error(error instanceof Error ? error.message : translate("canvasPage.nodeEditor.downloadFailed"));
            }
        },
        [canvasTitle, message],
    );

    const [batchDownloadState, setBatchDownloadState] = useState<CanvasBatchDownloadState | null>(null);
    const [batchDownloadModalOpen, setBatchDownloadModalOpen] = useState(false);
    const batchDownloadAbortRef = useRef<AbortController | null>(null);
    const batchFailedItemsRef = useRef<CanvasBatchDownloadItem[]>([]);
    useEffect(() => () => batchDownloadAbortRef.current?.abort(), []);

    const runBatchDownloadItems = useCallback(
        async (items: CanvasBatchDownloadItem[], skippedCount: number) => {
            batchDownloadAbortRef.current?.abort();
            const controller = new AbortController();
            batchDownloadAbortRef.current = controller;
            const signal = controller.signal;
            const zipFileName = buildCanvasBatchZipFileName(canvasTitle);
            const zipWriter = createBatchZipWriter();

            setBatchDownloadState({
                running: true,
                total: items.length,
                completed: 0,
                failed: [],
                skipped: skippedCount,
                currentName: "",
                zipFileName,
                zipBytes: 0,
            });
            setBatchDownloadModalOpen(true);

            const results: (Uint8Array | undefined)[] = new Array(items.length);
            const failures: CanvasBatchDownloadFailure[] = [];
            let flushIndex = 0;
            let nextIndex = 0;
            let completedCount = 0;

            const flushReady = () => {
                while (flushIndex < items.length) {
                    const data = results[flushIndex];
                    if (!data) break;
                    zipWriter.addFile(items[flushIndex].relativePath, data);
                    results[flushIndex] = undefined;
                    flushIndex += 1;
                }
            };

            const worker = async () => {
                while (nextIndex < items.length && !signal.aborted) {
                    const index = nextIndex++;
                    const item = items[index];
                    setBatchDownloadState((prev) => (prev && prev.running ? { ...prev, currentName: item.relativePath } : prev));
                    try {
                        const bytes = await fetchCanvasBatchDownloadBytes(item, signal);
                        if (signal.aborted) return;
                        results[index] = bytes;
                        completedCount += 1;
                    } catch (error) {
                        if (signal.aborted) return;
                        const reason = error instanceof Error ? error.message : "读取失败";
                        failures.push({ name: item.relativePath, reason, item });
                    }
                    flushReady();
                    const snapshotFailures = [...failures];
                    setBatchDownloadState((prev) => (prev && prev.running ? { ...prev, completed: completedCount, failed: snapshotFailures } : prev));
                }
            };

            await Promise.all(Array.from({ length: Math.min(BATCH_DOWNLOAD_CONCURRENCY, items.length) }, () => worker()));

            batchFailedItemsRef.current = failures.map((failure) => failure.item);
            if (signal.aborted) {
                zipWriter.abort();
                setBatchDownloadState({ running: false, total: items.length, completed: completedCount, failed: failures, skipped: skippedCount, currentName: "", zipFileName, zipBytes: 0, cancelled: true });
                return;
            }

            if (completedCount === 0) {
                zipWriter.abort();
                setBatchDownloadState({ running: false, total: items.length, completed: 0, failed: failures, skipped: skippedCount, currentName: "", zipFileName, zipBytes: 0 });
                message.error("打包下载失败：所有文件均读取失败");
                return;
            }

            const blob = zipWriter.finish();
            const objectUrl = URL.createObjectURL(blob);
            startBrowserDownload(objectUrl, zipFileName);
            window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);

            setBatchDownloadState({
                running: false,
                total: items.length,
                completed: completedCount,
                failed: failures,
                skipped: skippedCount,
                currentName: "",
                zipFileName,
                zipBytes: blob.size,
                saved: true,
            });
            if (failures.length) message.warning(`已打包下载 ${completedCount} 个文件，${failures.length} 个失败可在弹窗重试`);
            else message.success(`已打包下载 ${completedCount} 个文件为 ZIP`);
        },
        [canvasTitle, message],
    );

    // 批量打包下载：自动展开背板子项与多图叠层子图，打包为单个 ZIP 一次性交给浏览器下载。
    const downloadNodesMediaByIds = useCallback(
        async (ids: Iterable<string>) => {
            const { items, skippedCount } = collectCanvasBatchDownloadItems(nodesRef.current, Array.from(new Set(ids)));
            if (!items.length) {
                message.warning(skippedCount ? "选区内没有已生成完成的媒体可下载（生成中或空占位节点已跳过）" : "选区内没有可下载的图片、视频或音频");
                return;
            }
            await runBatchDownloadItems(items, skippedCount);
        },
        [message, nodesRef, runBatchDownloadItems],
    );

    const downloadNodesMedia = useCallback(
        async (nodes: CanvasNodeData[]) => {
            await downloadNodesMediaByIds(nodes.map((node) => node.id));
        },
        [downloadNodesMediaByIds],
    );

    const downloadCanvasBatchItems = useCallback(
        async (items: CanvasBatchDownloadItem[]) => {
            if (!items.length) {
                message.warning("请先勾选要下载的图片或视频");
                return;
            }
            await runBatchDownloadItems(items, 0);
        },
        [message, runBatchDownloadItems],
    );

    const cancelBatchDownload = useCallback(() => {
        batchDownloadAbortRef.current?.abort();
    }, []);

    const closeBatchDownloadModal = useCallback(() => {
        setBatchDownloadModalOpen(false);
    }, []);

    const retryFailedBatchDownload = useCallback(() => {
        const failedItems = batchFailedItemsRef.current;
        if (!failedItems.length) return;
        // 重新走一次收集器，过滤掉已经被删除或失去资源的节点并重新去重分配路径。
        const { items } = collectCanvasBatchDownloadItems(failedItems.map((item) => item.node));
        void runBatchDownloadItems(items.length ? items : failedItems, 0);
    }, [runBatchDownloadItems]);

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.metadata?.imageLayerGroup?.compositeStatus && node.metadata.imageLayerGroup.compositeStatus !== "ready") {
                message.warning(translate("canvasPage.nodeEditor.waitCompositeSave"));
                return;
            }
            if (node.type !== CanvasNodeType.Text && node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) return message.error(translate("canvasPage.nodeEditor.typeNotSavable"));
            if (!node.metadata?.content?.trim()) return message.error(translate("canvasPage.nodeEditor.nothingToSave"));
            try {
                const result = await ensureCanvasNodeAsset({ canvasId, domainProjectId, node, source: "canvas-manual" });
                setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, assetId: result.assetId } } : item)));
                if (domainProjectId) await queryClient.invalidateQueries({ queryKey: ["project", domainProjectId] });
                if (result.syncPending) message.info(domainProjectId ? translate("canvasPage.nodeEditor.savedLocalProjectSync") : translate("canvasPage.nodeEditor.savedLocalAssetSync"));
                else message.success(result.linkedToProject ? translate("canvasPage.nodeEditor.addedToProject") : translate("canvasPage.nodeEditor.addedToMyAssets"));
            } catch (error) {
                message.error(error instanceof Error ? error.message : translate("canvasPage.nodeEditor.saveAssetFailed"));
            }
        },
        [canvasId, domainProjectId, message, queryClient, setNodes],
    );

    const handleFontSizeChange = useCallback(
        (nodeId: string, fontSize: number) => {
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
        },
        [setNodes],
    );

    return {
        batchDownloadModalOpen,
        batchDownloadState,
        cancelBatchDownload,
        closeBatchDownloadModal,
        retryFailedBatchDownload,
        collapsingBatchIds,
        downloadNodeImage,
        downloadNodesMedia,
        downloadNodesMediaByIds,
        downloadCanvasBatchItems,
        handleConfigNodeChange,
        handleFolderStyleChange,
        handleFolderThemeChange,
        handleFontSizeChange,
        handleNodeContentChange,
        handleNodePromptChange,
        handleNodeResize,
        handleNodeTitleChange,
        openingBatchIds,
        saveNodeAsset,
        setBatchPrimary,
        toggleBatchExpanded,
        toggleFrameCollapsed,
        toggleNodeFreeResize,
    };
}
