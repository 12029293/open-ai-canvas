import { describe, expect, test } from "bun:test";
import {
    batchStackOverhang,
    ensureCanvasFrameStackClearance,
    nodeBatchStackOverhang,
} from "../src/lib/canvas/canvas-batch-stack";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

function makeNode(partial: Partial<CanvasNodeData> & { id: string }): CanvasNodeData {
    return {
        type: CanvasNodeType.Image,
        title: partial.id,
        position: { x: 0, y: 0 },
        width: 360,
        height: 203,
        metadata: {},
        ...partial,
    } as CanvasNodeData;
}

describe("batch stack geometry and frame clearance", () => {
    test("compact fan-out keeps overhang modest for multi-image nodes", () => {
        // 5 张图（含主图）= 4 张背卡，收敛后不应再甩出近百像素
        const overhang = batchStackOverhang(360, 203, 4);
        expect(overhang.right).toBeGreaterThan(20);
        expect(overhang.right).toBeLessThan(75);
        expect(overhang.bottom).toBeGreaterThan(10);
        expect(overhang.bottom).toBeLessThan(45);
        expect(batchStackOverhang(360, 203, 0)).toEqual({ right: 0, bottom: 0 });
    });

    test("pushes lower child clear of upper stack and expands frame, idempotently", () => {
        const frame = makeNode({
            id: "f1",
            type: CanvasNodeType.Frame,
            position: { x: 100, y: 0 },
            width: 408,
            height: 522,
            metadata: { frame: { collapsed: false, expandedWidth: 408, expandedHeight: 522 } },
        });
        const batchChildIds = ["b0", "b1", "b2", "b3"];
        const root = makeNode({
            id: "a1",
            parentId: "f1",
            position: { x: 124, y: 60 },
            metadata: { isBatchRoot: true, batchChildIds },
        });
        const second = makeNode({ id: "a2", parentId: "f1", position: { x: 124, y: 295 } });
        const batchChildren = batchChildIds.map((id) =>
            makeNode({ id, position: { x: 5000, y: 0 }, width: 720, height: 406, metadata: { batchRootId: "a1" } }),
        );
        const nodes = [frame, root, second, ...batchChildren];

        const next = ensureCanvasFrameStackClearance(nodes);
        expect(next).not.toBe(nodes);
        const nextFrame = next.find((n) => n.id === "f1")!;
        const nextRoot = next.find((n) => n.id === "a1")!;
        const nextSecond = next.find((n) => n.id === "a2")!;
        const overhang = nodeBatchStackOverhang(root, new Map(nodes.map((n) => [n.id, n])));

        // 下一行顶部与上一行卡片底部的净距足够容纳叠层 + 外部标题 + 呼吸间距
        const clearBelowStack = nextSecond.position.y - (nextRoot.position.y + nextRoot.height) - overhang.bottom;
        expect(clearBelowStack).toBeGreaterThanOrEqual(28 + 28);
        // 叠层背卡完整落在背板右边框内侧
        expect(nextFrame.position.x + nextFrame.width).toBeGreaterThanOrEqual(
            nextRoot.position.x + nextRoot.width + overhang.right + 24 - 0.001,
        );
        // 背板下沿包住下移后的最后一张子图并保留内边距
        expect(nextFrame.position.y + nextFrame.height).toBeGreaterThanOrEqual(nextSecond.position.y + nextSecond.height + 24);
        expect(nextFrame.metadata?.frame?.expandedWidth).toBe(nextFrame.width);
        expect(nextFrame.metadata?.frame?.expandedHeight).toBe(nextFrame.height);
        // 背板原点不移动，避免整组位置跳动
        expect(nextFrame.position).toEqual(frame.position);

        // 幂等：再次运行返回原引用，不会循环触发保存
        expect(ensureCanvasFrameStackClearance(next)).toBe(next);
    });

    test("converges to identity with fractional canvas coordinates (no Math.ceil drift)", () => {
        const frame = makeNode({
            id: "f-frac",
            type: CanvasNodeType.Frame,
            position: { x: 3263.674521, y: 645.514237 },
            width: 2768,
            height: 908,
            metadata: { frame: { collapsed: false, expandedWidth: 2768, expandedHeight: 908 } },
        });
        const batchChildIds = ["fb0", "fb1", "fb2"];
        const root = makeNode({
            id: "fa1",
            parentId: "f-frac",
            position: { x: 3287.714231, y: 705.51239 },
            metadata: { isBatchRoot: true, batchChildIds },
        });
        const second = makeNode({ id: "fa2", parentId: "f-frac", position: { x: 3287.714231, y: 940.2511 }, height: 203.37 });
        const batchChildren = batchChildIds.map((id) =>
            makeNode({ id, position: { x: 8000, y: 0 }, metadata: { batchRootId: "fa1" } }),
        );
        let nodes: CanvasNodeData[] = [frame, root, second, ...batchChildren];
        nodes = ensureCanvasFrameStackClearance(nodes);
        // 连续跑多轮都必须返回同一引用，不能每轮高度 +1
        for (let i = 0; i < 5; i++) {
            expect(ensureCanvasFrameStackClearance(nodes)).toBe(nodes);
        }
    });

    test("leaves frames without stack overflow untouched and respects collapsed frames", () => {
        const frame = makeNode({
            id: "f1",
            type: CanvasNodeType.Frame,
            position: { x: 0, y: 0 },
            width: 408,
            height: 522,
            metadata: { frame: { collapsed: false, expandedWidth: 408, expandedHeight: 522 } },
        });
        const c1 = makeNode({ id: "c1", parentId: "f1", position: { x: 24, y: 60 } });
        const c2 = makeNode({ id: "c2", parentId: "f1", position: { x: 24, y: 295 } });
        const plain = [frame, c1, c2];
        expect(ensureCanvasFrameStackClearance(plain)).toBe(plain);

        const collapsedFrame = { ...frame, metadata: { ...frame.metadata, frame: { collapsed: true, expandedWidth: 408, expandedHeight: 522 } } };
        const collapsed = [collapsedFrame, c1, c2];
        expect(ensureCanvasFrameStackClearance(collapsed)).toBe(collapsed);
    });
});
