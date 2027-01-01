import { FRAME_PADDING, isFrameNode } from "@/lib/canvas/canvas-frame";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/** BatchFrame 最多绘制 5 张背卡。 */
export const BATCH_STACK_MAX_BACK_CARDS = 5;
/** 节点外部标题（h-6 = 24px）加少量上边距。 */
export const BATCH_STACK_HEADER_CLEARANCE = 28;
/** 叠层下沿到下一行外部标题之间的净呼吸间距。 */
export const BATCH_STACK_BREATHING_GAP = 28;
/** 叠层背卡最外沿到背板边框的内边距。 */
export const BATCH_STACK_FRAME_PADDING = 24;

export type BatchStackOverhang = { right: number; bottom: number };

/** 单张背卡的位移与旋转参数，渲染与布局共用同一份几何。 */
export function batchStackCardPose(index: number, opening: boolean) {
    return opening
        ? { x: 24 + index * 12, y: 10 + index * 7, rotate: 3.5 + index * 2, scale: 0.97 }
        : { x: 16 + index * 9, y: 7 + index * 5, rotate: 2 + index * 1.5, scale: 1 };
}

export function batchStackCardTransform(index: number, opening: boolean) {
    const pose = batchStackCardPose(index, opening);
    return `translate(${pose.x}px, ${pose.y}px) rotate(${pose.rotate}deg)${opening ? ` scale(${pose.scale})` : ""}`;
}

/** 计算 w×h 卡片绕中心旋转并平移后，相对原卡片右缘/下缘的外溢像素（向下、向右为正）。 */
export function batchStackOverhang(width: number, height: number, backCardCount: number, opening = false): BatchStackOverhang {
    const count = Math.min(Math.max(Math.floor(backCardCount), 0), BATCH_STACK_MAX_BACK_CARDS);
    if (count <= 0 || width <= 0 || height <= 0) return { right: 0, bottom: 0 };
    let right = 0;
    let bottom = 0;
    for (let index = 0; index < count; index++) {
        const pose = batchStackCardPose(index, opening);
        const rad = (pose.rotate * Math.PI) / 180;
        const halfW = (width * pose.scale) / 2;
        const halfH = (height * pose.scale) / 2;
        const rightEdge = pose.x + halfW * Math.cos(rad) + halfH * Math.sin(rad) - width / 2;
        const bottomEdge = pose.y + halfH * Math.cos(rad) + halfW * Math.sin(rad) - height / 2;
        right = Math.max(right, rightEdge);
        bottom = Math.max(bottom, bottomEdge);
    }
    return { right: Math.max(0, right), bottom: Math.max(0, bottom) };
}

/** 与 use-canvas-render-model 中 batchChildCountById 的口径保持一致：统计画布上真实存在且在 batchChildIds 中的子图数。 */
export function countNodeBatchChildren(node: CanvasNodeData, byId: Map<string, CanvasNodeData>): number {
    const childIds = node.metadata?.batchChildIds || [];
    let count = 0;
    for (const id of childIds) if (byId.has(id)) count += 1;
    return count;
}

export function nodeBatchStackOverhang(node: CanvasNodeData, byId: Map<string, CanvasNodeData>): BatchStackOverhang {
    if (node.type !== CanvasNodeType.Image || node.metadata?.imageBatchExpanded) return { right: 0, bottom: 0 };
    const backCards = Math.min(Math.max(countNodeBatchChildren(node, byId) - 1, 0), BATCH_STACK_MAX_BACK_CARDS);
    return batchStackOverhang(node.width, node.height, backCards, false);
}

function isHiddenCollapsedBatchChild(node: CanvasNodeData, byId: Map<string, CanvasNodeData>): boolean {
    const rootId = node.metadata?.batchRootId;
    if (!rootId) return false;
    const root = byId.get(rootId);
    return Boolean(root && !root.metadata?.imageBatchExpanded);
}

/**
 * 背板内多图叠层留白整理（幂等，只增不减、只推不缩）：
 * 1. 上方节点的叠层下沿若侵入下方节点的外部标题区域（纵向有重叠列、横向投影相交），把下方节点及连带后续行向下推开；
 * 2. 撑大背板右缘与下缘（并同步 expandedWidth/expandedHeight），让扇形背卡完整落在背板边框内并保留内边距。
 * 未发生变化时返回原数组引用，供幂等 effect 直接比较。
 */
export function ensureCanvasFrameStackClearance(nodes: CanvasNodeData[]): CanvasNodeData[] {
    if (!nodes.some((node) => isFrameNode(node) && !node.metadata?.frame?.collapsed)) return nodes;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const replacements = new Map<string, CanvasNodeData>();

    const current = (node: CanvasNodeData) => replacements.get(node.id) || node;

    for (const frame of nodes) {
        if (!isFrameNode(frame) || frame.metadata?.frame?.collapsed) continue;
        const children = nodes.filter((node) => node.parentId === frame.id && !isHiddenCollapsedBatchChild(node, byId));
        if (!children.length) continue;

        const sorted = [...children].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);

        for (let i = 0; i < sorted.length; i++) {
            const upper = current(sorted[i]);
            const upperOverhang = nodeBatchStackOverhang(upper, byId).bottom;
            if (upperOverhang <= 0) continue;
            const neededGap = upperOverhang + BATCH_STACK_HEADER_CLEARANCE + BATCH_STACK_BREATHING_GAP;
            for (let j = i + 1; j < sorted.length; j++) {
                const lower = current(sorted[j]);
                const overlapsX = upper.position.x < lower.position.x + lower.width && lower.position.x < upper.position.x + upper.width;
                if (!overlapsX) continue;
                if (lower.position.y < upper.position.y) continue;
                const requiredTop = upper.position.y + upper.height + neededGap;
                if (lower.position.y < requiredTop) {
                    replacements.set(lower.id, { ...lower, position: { x: lower.position.x, y: requiredTop } });
                }
            }
        }

        const updatedChildren = children.map(current);
        let requiredRight = frame.position.x + frame.width;
        let requiredBottom = frame.position.y + frame.height;
        for (const child of updatedChildren) {
            const overhang = nodeBatchStackOverhang(child, byId);
            const rightPad = overhang.right > 0 ? BATCH_STACK_FRAME_PADDING : FRAME_PADDING;
            requiredRight = Math.max(requiredRight, child.position.x + child.width + overhang.right + rightPad);
            requiredBottom = Math.max(requiredBottom, child.position.y + child.height + overhang.bottom + FRAME_PADDING);
        }
        // 坐标常为带小数的绝对值，直接 ceil(差值) 会因 1e-12 浮点尾差每轮 +1px 不收敛；留 0.01px 容差保证幂等。
        const neededWidth = requiredRight - frame.position.x;
        const neededHeight = requiredBottom - frame.position.y;
        const nextWidth = neededWidth > frame.width + 0.01 ? Math.ceil(neededWidth) : frame.width;
        const nextHeight = neededHeight > frame.height + 0.01 ? Math.ceil(neededHeight) : frame.height;
        if (nextWidth !== frame.width || nextHeight !== frame.height) {
            replacements.set(frame.id, {
                ...frame,
                width: nextWidth,
                height: nextHeight,
                metadata: {
                    ...frame.metadata,
                    frame: { ...frame.metadata?.frame, collapsed: false, expandedWidth: nextWidth, expandedHeight: nextHeight },
                },
            });
        }
    }

    if (!replacements.size) return nodes;
    return nodes.map((node) => replacements.get(node.id) || node);
}
