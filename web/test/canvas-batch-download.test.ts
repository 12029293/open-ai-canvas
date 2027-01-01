import { describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";

import { buildCanvasBatchZipFileName, collectCanvasBatchDownloadItems, createBatchZipWriter } from "../src/lib/canvas/canvas-batch-download";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

function makeNode(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return {
        type: CanvasNodeType.Image,
        title: partial.id,
        position: { x: 0, y: 0 },
        width: 400,
        height: 225,
        metadata: {},
        ...partial,
    } as CanvasNodeData;
}

describe("canvas batch download", () => {
    test("expands frame children and batch stacks, dedupes identical resources and skips unfinished nodes", () => {
        const frame = makeNode({
            id: "f1",
            type: CanvasNodeType.Frame,
            title: '资产 · 人物:主角/组',
            position: { x: 0, y: 0 },
            width: 500,
            height: 900,
        });
        // 主图 content 与批次 child0 相同，应只下载一次
        const root = makeNode({
            id: "r1",
            title: "角色四视图 · 精灵女神",
            parentId: "f1",
            position: { x: 24, y: 60 },
            metadata: { content: "res://img-main", storageKey: "resource:img-main", mimeType: "image/png", isBatchRoot: true, batchChildIds: ["c0", "c1"] },
        });
        const c0 = makeNode({ id: "c0", title: "批次0", metadata: { content: "res://img-main", storageKey: "resource:img-main", mimeType: "image/png", batchRootId: "r1" } });
        const c1 = makeNode({ id: "c1", title: "批次1", metadata: { content: "https://cdn.example.com/other.webp?token=abc", mimeType: "image/webp", batchRootId: "r1" } });
        const video = makeNode({
            id: "v1",
            type: CanvasNodeType.Video,
            title: "S01 · 视频",
            parentId: "f1",
            position: { x: 24, y: 400 },
            metadata: { content: "res://video-1", storageKey: "resource:video-1", mimeType: "video/mp4" },
        });
        const emptyLoading = makeNode({ id: "v2", title: "S02 · 视频", parentId: "f1", position: { x: 24, y: 700 }, metadata: { status: "loading", prompt: "时长 5 秒" } });
        const outside = makeNode({ id: "out", title: "外部图", position: { x: 9999, y: 0 }, metadata: { content: "res://outside", storageKey: "resource:outside" } });

        const all = [frame, root, c0, c1, video, emptyLoading, outside];
        // 只选背板（不带子节点 id）
        const result = collectCanvasBatchDownloadItems(all, ["f1"]);
        // root 与 c0 去重为 1 张，加 c1、video = 3 个文件；emptyLoading 计入跳过
        expect(result.items.map((i) => i.relativePath)).toEqual([
            "资产 · 人物_主角_组/角色四视图 · 精灵女神.png",
            "资产 · 人物_主角_组/批次1.webp",
            "资产 · 人物_主角_组/S01 · 视频.mp4",
        ]);
        expect(result.skippedCount).toBe(1);

        // 多选里同时包含背板和子图/批次子图，不应重复
        const multi = collectCanvasBatchDownloadItems(all, ["f1", "c1", "r1"]);
        expect(multi.items).toHaveLength(3);

        // 单独右键批次根节点（不选背板）也带全部叠层
        const singleRoot = collectCanvasBatchDownloadItems(all, ["r1"]);
        expect(singleRoot.items).toHaveLength(2);
        expect(singleRoot.items[1].fileName).toBe("批次1.webp");
    });

    test("disambiguates duplicate titles inside the same folder and names zip cleanly", () => {
        const a = makeNode({ id: "a", title: "关键帧", metadata: { content: "res://a", mimeType: "image/png" } });
        const b = makeNode({ id: "b", title: "关键帧", metadata: { content: "res://b", mimeType: "image/png" } });
        const r = collectCanvasBatchDownloadItems([a, b]);
        expect(r.items.map((i) => i.relativePath)).toEqual(["关键帧.png", "关键帧-2.png"]);

        const zipName = buildCanvasBatchZipFileName("自由画布 5:测试", new Date(2027, 0, 1, 22, 13));
        expect(zipName).toBe("自由画布 5_测试_打包下载_20270101_22-13.zip");
    });

    test("streaming zip writer produces a valid archive with Chinese names and folders", async () => {
        const writer = createBatchZipWriter();
        const contentA = new TextEncoder().encode("image-bytes-精灵女神");
        const contentB = new TextEncoder().encode("video-bytes-S01");
        writer.addFile("资产 · 人物/角色.png", contentA);
        writer.addFile("视频.mp4", contentB);
        const blob = writer.finish();
        expect(blob.size).toBeGreaterThan(100);

        const buffer = new Uint8Array(await blob.arrayBuffer());
        const unzipped = unzipSync(buffer);
        expect(Object.keys(unzipped).sort()).toEqual(["视频.mp4", "资产 · 人物/角色.png"].sort());
        expect(new TextDecoder().decode(unzipped["资产 · 人物/角色.png"])).toBe("image-bytes-精灵女神");
        expect(new TextDecoder().decode(unzipped["视频.mp4"])).toBe("video-bytes-S01");
    });
});
