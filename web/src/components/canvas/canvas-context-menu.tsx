import { AnimatePresence } from "motion/react";
import { createPortal } from "react-dom";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
    ArrowLeft,
    AtSign,
    Check,
    ChevronRight,
    CircleCheckBig,
    Clapperboard,
    Clipboard,
    CloudUpload,
    Copy,
    Download,
    Film,
    FolderOpen,
    FolderPlus,
    History,
    Image as ImageIcon,
    Layers3,
    LayoutTemplate,
    Link2,
    ListChecks,
    Maximize2,
    PanelTop,
    Pencil,
    Plus,
    Redo2,
    Tags,
    Trash2,
    Undo2,
    Upload,
    UserRound,
} from "lucide-react";

import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { ASSET_ASSIGNABLE_CATEGORY_OPTIONS } from "@/lib/asset-category";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { SpotlightSurface } from "@/components/ui/aceternity/spotlight-surface";
import { canvasThemes } from "@/lib/canvas-theme";
import { canvasNodeAssetCategory } from "@/lib/canvas/canvas-node-asset";
import type { CanvasBatchDownloadItem } from "@/lib/canvas/canvas-batch-download";
import { isCanvasFolderNode } from "@/lib/canvas/canvas-frame";
import { currentMediaVersion, hasMediaVersionHistory, listMediaVersions } from "@/lib/canvas/canvas-media-versions";
import { formatRelativeTime } from "@/lib/relative-time";
import { resolveAddNodeMenuCommands, type AddNodeMenuContext } from "@/lib/canvas/tool-registry";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import { CanvasNodeType, type CanvasFrameColor, type CanvasNodeData, type CanvasNodeTypeId, type CanvasWorkspaceMode, type ContextMenuState, type Position } from "@/types/canvas";
import "./canvas-context-menu.css";

type CanvasAssetCategory = NonNullable<NonNullable<CanvasNodeData["metadata"]>["assetCategory"]>;

const assetCategoryOptions: Array<{ value: CanvasAssetCategory; label: string }> = ASSET_ASSIGNABLE_CATEGORY_OPTIONS;

type CanvasNodeContextMenuProps = {
    menu: ContextMenuState;
    node?: CanvasNodeData | null;
    workspaceMode?: CanvasWorkspaceMode;
    isProjectLinked?: boolean;
    canUndo: boolean;
    canRedo: boolean;
    canPaste: boolean;
    selectedCount?: number;
    onClose: () => void;
    onAddNode: (type: CanvasNodeTypeId) => void;
    onAddFolder: () => void;
    onChooseStyle: () => void;
    onOpenPrevis: (position: Position) => void;
    onUpload: () => void;
    onOpenAssets: () => void;
    onOpenProjectCharacters: () => void;
    onOpenPoseLibrary?: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onPaste: () => void;
    onCopyNode: () => void;
    onCreateGenerationCopy: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onSaveAsset: () => void;
    onViewMedia: () => void;
    onOpenVersions?: () => void;
    onEditText: () => void;
    onOpenDrawing: () => void;
    onGenerateImage: () => void;
    onCopyContent: () => void;
    onCopyMediaUrl: () => void;
    onUploadToArkPrivateAsset: () => void;
    onSetAssetCategory: (category: CanvasAssetCategory) => void;
    onToggleFrame: () => void;
    onSetFrameColor: (color?: CanvasFrameColor) => void;
    onSpreadSelection?: () => void;
    onCopySelection?: () => void;
    onDeleteSelection?: () => void;
    onSendToAgent?: () => void;
    /** 右键目标范围内已展开背板与多图叠层、可直接打包下载的媒体文件。 */
    downloadItems?: CanvasBatchDownloadItem[];
    onDownloadItems?: (items: CanvasBatchDownloadItem[]) => void;
    /** 关联短剧的精修画布：把图片或视频采用到短剧。 */
    onAdoptToDrama?: () => void;
    /** 分镜脚本节点：交给短剧自动制作。 */
    onCreateDramaFromStoryboard?: () => void;
};

export function CanvasNodeContextMenu({
    menu,
    node,
    workspaceMode = "professional",
    isProjectLinked = false,
    canUndo,
    canRedo,
    canPaste,
    selectedCount = 0,
    onClose,
    onAddNode,
    onAddFolder,
    onChooseStyle,
    onOpenPrevis,
    onUpload,
    onOpenAssets,
    onOpenProjectCharacters,
    onOpenPoseLibrary,
    onUndo,
    onRedo,
    onPaste,
    onCopyNode,
    onCreateGenerationCopy,
    onDuplicate,
    onDelete,
    onSaveAsset,
    onViewMedia,
    onOpenVersions,
    onEditText,
    onOpenDrawing,
    onGenerateImage,
    onCopyContent,
    onCopyMediaUrl,
    onUploadToArkPrivateAsset,
    onSetAssetCategory,
    onToggleFrame,
    onSetFrameColor,
    onSpreadSelection,
    onCopySelection,
    onDeleteSelection,
    onSendToAgent,
    downloadItems = [],
    onDownloadItems,
    onAdoptToDrama,
    onCreateDramaFromStoryboard,
}: CanvasNodeContextMenuProps) {
    const theme = canvasThemes[useActiveTheme()];
    const [addOpen, setAddOpen] = useState(false);
    const [categoryOpen, setCategoryOpen] = useState(false);
    const [frameColorOpen, setFrameColorOpen] = useState(false);
    const [downloadPickerOpen, setDownloadPickerOpen] = useState(false);
    const [selectedDownloadKeys, setSelectedDownloadKeys] = useState<Set<string>>(() => new Set());

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".ant-popover")) return;
            onClose();
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (downloadPickerOpen) setDownloadPickerOpen(false);
            else if (categoryOpen || frameColorOpen) {
                setCategoryOpen(false);
                setFrameColorOpen(false);
            } else onClose();
        };
        window.addEventListener("pointerdown", close);
        window.addEventListener("keydown", closeOnEscape);
        return () => {
            window.removeEventListener("pointerdown", close);
            window.removeEventListener("keydown", closeOnEscape);
        };
    }, [categoryOpen, downloadPickerOpen, frameColorOpen, onClose]);

    useEffect(() => {
        setAddOpen(menu.type === "canvas" && Boolean(menu.createOpen));
        setCategoryOpen(false);
        setFrameColorOpen(false);
        setDownloadPickerOpen(false);
    }, [menu]);

    const runAction = (action: () => void) => {
        action();
        onClose();
    };
    const nodeContent = typeof node?.metadata?.content === "string" ? node.metadata.content : "";
    const isImage = node?.type === CanvasNodeType.Image;
    const isText = node?.type === CanvasNodeType.Text;
    const isCharacterReference = Boolean(isText && node?.metadata?.workflowKind === "character" && node.metadata.characterAssetId);
    const isDrawing = node?.type === CanvasNodeType.Drawing;
    const isVideo = node?.type === CanvasNodeType.Video;
    const isMedia = isImage || isVideo;
    const isAudio = node?.type === CanvasNodeType.Audio;
    const isFrame = node?.type === CanvasNodeType.Frame;
    const isFolder = isCanvasFolderNode(node);
    const hasNodeContent = isText ? Boolean(nodeContent.trim()) : Boolean(nodeContent);
    const canSaveAsset = Boolean(node && !isCharacterReference && (isText ? hasNodeContent : hasNodeContent && (isImage || isVideo || isAudio)));
    const canOpenPreview = Boolean(isMedia && hasNodeContent);
    const canGenerateFromText = Boolean(isText && !isCharacterReference && hasNodeContent);
    const canCopyMediaUrl = Boolean(isMedia && hasNodeContent);
    const assetCategory = node ? canvasNodeAssetCategory(node) : "other";
    const hasMultiSelection = selectedCount >= 2;
    const versionCount = listMediaVersions(node).length;
    const versionCurrent = currentMediaVersion(node);
    const canOpenVersions = Boolean(onOpenVersions && hasMediaVersionHistory(node));
    const versionDetail = canOpenVersions ? (versionCurrent ? `当前 V${versionCurrent.number} · ${formatRelativeTime(versionCurrent.createdAt)}` : "当前内容未在历史中，可切回旧版本") : "重新生成或替换后保留旧版本";
    const versionMenuButton = onOpenVersions ? (
        <MenuButton icon={<History />} label="版本历史" badge={versionCount > 1 ? String(versionCount) : undefined} detail={versionDetail} disabled={!canOpenVersions} onClick={() => runAction(onOpenVersions)} />
    ) : null;
    const position = getContextMenuPosition(menu);
    const openDownloadPicker = () => {
        setSelectedDownloadKeys(new Set(downloadItems.map((item) => item.key)));
        setDownloadPickerOpen(true);
    };
    const downloadMenuButtons = (
        <>
            <MenuButton
                icon={<Download />}
                label={downloadItems.length ? `打包下载全部（${downloadItems.length} 个文件）` : "打包下载"}
                detail={downloadItems.length ? "ZIP 一次保存，含多图叠层" : "所选区域内没有已生成的媒体"}
                disabled={!onDownloadItems || !downloadItems.length}
                onClick={() => onDownloadItems && runAction(() => onDownloadItems(downloadItems))}
            />
            <MenuButton
                icon={<ListChecks />}
                label="选择下载内容"
                detail="按图片 / 视频筛选或逐项勾选"
                chevron
                disabled={!onDownloadItems || !downloadItems.length}
                onClick={openDownloadPicker}
            />
        </>
    );

    return createPortal(
        <>
            <SpotlightSurface
                spotlightColor={theme.toolbar.itemHover}
                data-canvas-context-menu
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
                className={`canvas-context-panel aceternity-floating-panel fixed z-[var(--z-popover)] flex ${downloadPickerOpen ? "w-[292px]" : "w-[224px]"} origin-top-left flex-col overflow-hidden rounded-[var(--r-lg)] border p-2 backdrop-blur-2xl backdrop-saturate-150`}
                style={
                    {
                        left: position.left,
                        "--canvas-context-anchor-y": `${position.top}px`,
                        background: theme.spatial.elevated,
                        borderColor: theme.toolbar.border,
                        color: theme.node.text,
                        "--menu-hover": theme.toolbar.itemHover,
                        "--tw-ring-color": theme.node.muted,
                    } as CSSProperties
                }
                onContextMenu={(event) => event.preventDefault()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <div className="thin-scrollbar flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain [&>*]:shrink-0">
                    {downloadPickerOpen ? (
                        <DownloadPickerPanel
                            items={downloadItems}
                            selectedKeys={selectedDownloadKeys}
                            onChangeSelected={setSelectedDownloadKeys}
                            onBack={() => setDownloadPickerOpen(false)}
                            onConfirm={(selected) => runAction(() => onDownloadItems?.(selected))}
                        />
                    ) : menu.type === "node" && isFrame && frameColorOpen ? (
                        <>
                            <MenuHeader title="设置背板颜色" description={node?.title} onBack={() => setFrameColorOpen(false)} />
                            <MenuSection label="颜色" />
                            <div className="grid grid-cols-4 gap-2 px-2 pb-2">
                                {FRAME_COLOR_OPTIONS.map((option) => (
                                    <button
                                        key={option.value}
                                        type="button"
                                        className="grid size-8 place-items-center rounded-full border transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                                        style={{ background: option.swatch, borderColor: theme.toolbar.border, color: "white", outlineColor: theme.frame.activeStroke }}
                                        aria-label={option.label}
                                        title={option.label}
                                        onClick={() => runAction(() => onSetFrameColor(option.value))}
                                    >
                                        {node?.metadata?.frame?.color === option.value ? <Check className="size-4" /> : null}
                                    </button>
                                ))}
                            </div>
                            <MenuButton icon={<PanelTop />} label="恢复默认颜色" onClick={() => runAction(() => onSetFrameColor(undefined))} />
                        </>
                    ) : menu.type === "node" && isMedia && categoryOpen ? (
                        <>
                            <MenuHeader title="设置资产分类" description={node?.title || nodeTypeLabel(node)} onBack={() => setCategoryOpen(false)} />
                            <MenuSection label="项目用途" />
                            {assetCategoryOptions.map((option) => (
                                <MenuButton key={option.value} icon={assetCategory === option.value ? <Check /> : <Tags />} label={option.label} active={assetCategory === option.value} onClick={() => runAction(() => onSetAssetCategory(option.value))} />
                            ))}
                        </>
                    ) : menu.type === "canvas" ? (
                        <>
                            {hasMultiSelection ? (
                                <>
                                    <MenuButton icon={<LayoutTemplate className="size-4" />} label="自适应整理画布" detail="保持相对布局并加大边距" disabled={!onSpreadSelection} onClick={() => onSpreadSelection && runAction(onSpreadSelection)} />
                                    {downloadMenuButtons}
                                    <MenuDivider />
                                </>
                            ) : null}
                            <MenuButton icon={<Plus className="size-4" />} label="添加节点" expanded={addOpen} onClick={() => setAddOpen((value) => !value)} />
                            <MenuButton icon={<Upload className="size-4" />} label="上传到这里" onClick={() => runAction(onUpload)} />
                            {!isProjectLinked ? <MenuButton icon={<FolderOpen className="size-4" />} label="从素材库插入" onClick={() => runAction(onOpenAssets)} /> : null}
                            <MenuDivider />
                            <MenuButton icon={<Undo2 className="size-4" />} label="撤销" shortcut="⌘Z" disabled={!canUndo} onClick={() => runAction(onUndo)} />
                            <MenuButton icon={<Redo2 className="size-4" />} label="重做" shortcut="⇧⌘Z" disabled={!canRedo} onClick={() => runAction(onRedo)} />
                            <MenuButton icon={<Clipboard className="size-4" />} label="粘贴" shortcut="⌘V" disabled={!canPaste} onClick={() => runAction(onPaste)} />
                        </>
                    ) : menu.type === "node" && hasMultiSelection ? (
                        <>
                            <MenuHeader title={`已选 ${selectedCount} 个节点`} />
                            <MenuSection label="选区" />
                            <MenuButton icon={<LayoutTemplate />} label="自适应整理画布" detail="保持相对布局并加大边距" disabled={!onSpreadSelection} onClick={() => onSpreadSelection && runAction(onSpreadSelection)} />
                            <MenuDivider />
                            <MenuButton icon={<Copy />} label={`复制 ${selectedCount} 个节点`} shortcut="⌘C" disabled={!onCopySelection} onClick={() => onCopySelection && runAction(onCopySelection)} />
                            {downloadMenuButtons}
                            <MenuButton icon={<AtSign />} label="发送到 Agent" disabled={!onSendToAgent} onClick={() => onSendToAgent && runAction(onSendToAgent)} />
                            <MenuButton icon={<Trash2 />} label={`删除 ${selectedCount} 个节点`} danger disabled={!onDeleteSelection} onClick={() => onDeleteSelection && runAction(onDeleteSelection)} />
                        </>
                    ) : menu.type === "node" ? (
                        <>
                            {isCharacterReference ? (
                                <>
                                    <MenuHeader title="角色卡" description={node?.metadata?.characterName || node?.title} />
                                    <MenuSection label="角色引用" />
                                    <MenuButton icon={<UserRound />} label="查看角色详情" onClick={() => runAction(onEditText)} />
                                    <MenuDivider />
                                    <MenuSection label="节点" />
                                    <MenuButton icon={<AtSign />} label="发送到 Agent" disabled={!onSendToAgent} onClick={() => onSendToAgent && runAction(onSendToAgent)} />
                                    <MenuButton icon={<Copy />} label="复制角色引用" shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                    <MenuButton icon={<Layers3 />} label="创建引用副本" shortcut="⌘D" onClick={() => runAction(onDuplicate)} />
                                    <MenuButton icon={<Trash2 />} label="删除节点" danger onClick={() => runAction(onDelete)} />
                                </>
                            ) : isMedia ? (
                                <>
                                    <MenuHeader title={isImage ? "图片" : "视频"} description={node?.title || nodeTypeLabel(node)} />
                                    <MenuSection label="查看与归档" />
                                    <MenuButton icon={<Maximize2 />} label="进入全景预览" disabled={!canOpenPreview} onClick={() => runAction(onViewMedia)} />
                                    {onAdoptToDrama ? <MenuButton icon={<CircleCheckBig />} label="采用到短剧" detail={isImage ? "设为设定参考图" : "设为剧情段视频"} disabled={!hasNodeContent} onClick={() => runAction(onAdoptToDrama)} /> : null}
                                    {versionMenuButton}
                                    <MenuButton icon={<Tags />} label="设置资产分类" chevron onClick={() => setCategoryOpen(true)} />
                                    {isImage ? <MenuButton icon={<CloudUpload />} label="上传到方舟素材库" onClick={() => runAction(onUploadToArkPrivateAsset)} /> : null}
                                    <MenuDivider />
                                    {downloadMenuButtons}
                                    <MenuDivider />
                                    <MenuSection label="节点" />
                                    <MenuButton icon={<AtSign />} label="发送到 Agent" disabled={!onSendToAgent} onClick={() => onSendToAgent && runAction(onSendToAgent)} />
                                    <MenuButton icon={<Copy />} label="复制节点" shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                    {isImage ? <MenuButton icon={<Clipboard />} label="复制图片" disabled={!hasNodeContent} onClick={() => runAction(onCopyContent)} /> : null}
                                    <MenuButton icon={<Link2 />} label={isImage ? "复制图片地址" : "复制视频地址"} disabled={!canCopyMediaUrl} onClick={() => runAction(onCopyMediaUrl)} />
                                    <MenuButton icon={<Copy />} label="创建生成副本" onClick={() => runAction(onCreateGenerationCopy)} />
                                    <MenuButton icon={<Layers3 />} label="创建参数变体" shortcut="⌘D" onClick={() => runAction(onDuplicate)} />
                                    <MenuButton icon={<Trash2 />} label="删除节点" danger onClick={() => runAction(onDelete)} />
                                </>
                            ) : (
                                <>
                                    <MenuHeader title={node?.title || nodeTypeLabel(node)} />
                                    <MenuSection label="节点操作" />
                                    {isFrame ? (
                                        <>
                                            <MenuButton
                                                icon={isFolder ? <FolderOpen /> : <PanelTop />}
                                                label={node?.metadata?.frame?.collapsed ? `展开${isFolder ? "文件夹" : "背板"}` : `折叠${isFolder ? "文件夹" : "背板"}`}
                                                onClick={() => runAction(onToggleFrame)}
                                            />
                                            {!isFolder ? <MenuButton icon={<PanelTop />} label="设置背板颜色" chevron onClick={() => setFrameColorOpen(true)} /> : null}
                                            <MenuDivider />
                                            {downloadMenuButtons}
                                        </>
                                    ) : (
                                        <MenuButton icon={<FolderPlus />} label="保存到我的素材" disabled={!canSaveAsset} onClick={() => runAction(onSaveAsset)} />
                                    )}
                                    {isText ? <MenuButton icon={<Maximize2 />} label="放大编辑" onClick={() => runAction(onEditText)} /> : null}
                                    {isDrawing ? <MenuButton icon={<Pencil />} label="打开绘图" onClick={() => runAction(onOpenDrawing)} /> : null}
                                    {isAudio ? versionMenuButton : null}
                                    {isText ? <MenuButton icon={<ImageIcon />} label="用文本生图" disabled={!canGenerateFromText} onClick={() => runAction(onGenerateImage)} /> : null}
                                    {onCreateDramaFromStoryboard ? <MenuButton icon={<Clapperboard />} label="交给短剧自动制作" detail="按分镜原样转录，生成参考图与视频" onClick={() => runAction(onCreateDramaFromStoryboard)} /> : null}
                                    <MenuDivider />
                                    <MenuSection label="副本与内容" />
                                    <MenuButton icon={<AtSign />} label="发送到 Agent" disabled={!onSendToAgent} onClick={() => onSendToAgent && runAction(onSendToAgent)} />
                                    <MenuButton icon={<Copy />} label={isFrame ? `复制${isFolder ? "文件夹" : "背板"}及内容` : "复制节点"} shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                    {isText ? <MenuButton icon={<Clipboard />} label="复制文本" disabled={!hasNodeContent} onClick={() => runAction(onCopyContent)} /> : null}
                                    <MenuButton icon={<Copy />} label={isFrame ? `创建${isFolder ? "文件夹" : "背板"}副本` : "创建参数变体"} shortcut="⌘D" onClick={() => runAction(onDuplicate)} />
                                    <MenuButton icon={<Clipboard />} label="粘贴" shortcut="⌘V" disabled={!canPaste} onClick={() => runAction(onPaste)} />
                                    <MenuButton icon={<Trash2 />} label={isFrame ? `删除${isFolder ? "文件夹" : "背板"}` : "删除节点"} danger onClick={() => runAction(onDelete)} />
                                </>
                            )}
                        </>
                    ) : (
                        <>
                            <MenuHeader title="连接" />
                            <MenuButton icon={<Trash2 className="size-4" />} label="删除连接" danger onClick={() => runAction(onDelete)} />
                        </>
                    )}
                </div>
            </SpotlightSurface>

            <AnimatePresence>
                {menu.type === "canvas" && addOpen ? (
                    <AddNodeContextMenu
                        parentPosition={position}
                        workspaceMode={workspaceMode}
                        isProjectLinked={isProjectLinked}
                        onAddNode={(type) => runAction(() => onAddNode(type))}
                        onAddFolder={() => runAction(onAddFolder)}
                        onChooseStyle={() => runAction(onChooseStyle)}
                        onOpenPrevis={() => runAction(() => onOpenPrevis(menu.position))}
                        onUpload={() => runAction(onUpload)}
                        onOpenAssets={() => runAction(onOpenAssets)}
                        onOpenProjectCharacters={() => runAction(onOpenProjectCharacters)}
                        onOpenPoseLibrary={onOpenPoseLibrary ? () => runAction(onOpenPoseLibrary) : undefined}
                    />
                ) : null}
            </AnimatePresence>
        </>,
        document.body,
    );
}

function AddNodeContextMenu({
    parentPosition,
    workspaceMode,
    isProjectLinked,
    onAddNode,
    onAddFolder,
    onChooseStyle,
    onOpenPrevis,
    onUpload,
    onOpenAssets,
    onOpenProjectCharacters,
    onOpenPoseLibrary,
}: {
    parentPosition: { left: number; top: number };
    workspaceMode: CanvasWorkspaceMode;
    isProjectLinked: boolean;
    onAddNode: (type: CanvasNodeTypeId) => void;
    onAddFolder: () => void;
    onChooseStyle: () => void;
    onOpenPrevis: () => void;
    onUpload: () => void;
    onOpenAssets: () => void;
    onOpenProjectCharacters: () => void;
    onOpenPoseLibrary?: () => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const installations = usePluginStore((state) => state.installations);
    const pluginStates = usePluginStore((state) => state.pluginStates);
    const left = getSubmenuLeft(parentPosition.left);
    const createContext: AddNodeMenuContext = {
        workspaceMode,
        isProjectLinked,
        enabledPluginIds: new Set(installations.filter((item) => pluginStates[item.manifest.id]?.effectiveEnabled ?? item.enabled).map((item) => item.manifest.id)),
        handlers: {
            onAddText: () => onAddNode(CanvasNodeType.Text),
            onAddImage: () => onAddNode(CanvasNodeType.Image),
            onAddVideo: () => onAddNode(CanvasNodeType.Video),
            onAddAudio: () => onAddNode(CanvasNodeType.Audio),
            onAddScript: () => onAddNode(CanvasNodeType.Script),
            onAddFrame: () => onAddNode(CanvasNodeType.Frame),
            onAddFolder,
            onAddDrawing: () => onAddNode(CanvasNodeType.Drawing),
            onAddExtensionNode: onAddNode,
            onAddWorkflow: () => onAddNode(CanvasNodeType.Config),
            onChooseStyle,
            onOpenPrevis,
            onUpload,
            onOpenMyAssets: onOpenAssets,
            onOpenProjectCharacters,
            onOpenPoseLibrary,
        },
    };
    const commands: CanvasCreateCommand[] = resolveAddNodeMenuCommands(createContext).map((command) => ({
        id: command.id,
        label: command.label,
        icon: command.icon,
        badge: command.badge,
        section: command.section,
        onClick: () => command.run(createContext),
    }));

    return (
        <SpotlightSurface
            spotlightColor={theme.toolbar.itemHover}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
            className="canvas-context-panel aceternity-floating-panel fixed z-[var(--z-popover)] flex w-[360px] max-w-[calc(100vw-24px)] origin-top flex-col overflow-hidden rounded-[var(--r-lg)] border p-2 backdrop-blur-2xl backdrop-saturate-150"
            contentClassName="thin-scrollbar relative z-[1] min-h-0 overflow-y-auto overscroll-contain"
            style={{ left, "--canvas-context-anchor-y": `${parentPosition.top}px`, background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text } as CSSProperties}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <CanvasCreateMenu commands={commands} />
        </SpotlightSurface>
    );
}

function MenuHeader({ title, description, onBack }: { title: string; description?: string; onBack?: () => void }) {
    const theme = canvasThemes[useActiveTheme()];
    return (
        <div className="mb-1 flex items-center gap-1.5 px-2 pb-1.5 pt-1.5">
            {onBack ? (
                <button type="button" onClick={onBack} className="grid size-6 shrink-0 place-items-center rounded-[var(--r-md)] outline-none transition-colors hover:bg-[var(--menu-hover)] focus-visible:ring-2" aria-label="返回媒体操作">
                    <ArrowLeft className="size-3.5" />
                </button>
            ) : null}
            <span className="min-w-0">
                <span className="block truncate font-semibold leading-5" style={{ fontSize: "var(--fs-ui)" }}>
                    {title}
                </span>
                {description && description !== title ? (
                    <span className="block truncate leading-4" style={{ color: theme.node.muted, fontSize: "var(--fs-label)" }}>
                        {description}
                    </span>
                ) : null}
            </span>
        </div>
    );
}

const FRAME_COLOR_OPTIONS: Array<{ value: CanvasFrameColor; label: string; swatch: string }> = [
    { value: "blue", label: "蓝色", swatch: "#5b8def" },
    { value: "green", label: "绿色", swatch: "#56a978" },
    { value: "violet", label: "紫色", swatch: "#9b68d0" },
    { value: "amber", label: "琥珀色", swatch: "#d99a36" },
    { value: "rose", label: "玫瑰色", swatch: "#d96976" },
    { value: "teal", label: "青色", swatch: "#42a6a0" },
    { value: "slate", label: "灰色", swatch: "#7c8492" },
];

function MenuSection({ label }: { label: string }) {
    const theme = canvasThemes[useActiveTheme()];
    return (
        <div className="px-2 pb-1 pt-1.5 font-medium leading-4" style={{ color: theme.node.faint, fontSize: "var(--fs-label)" }}>
            {label}
        </div>
    );
}

function MenuButton({
    icon,
    label,
    detail,
    shortcut,
    badge,
    chevron = false,
    expanded,
    active = false,
    disabled = false,
    danger = false,
    onClick,
}: {
    icon: ReactNode;
    label: string;
    detail?: string;
    shortcut?: string;
    badge?: string;
    chevron?: boolean;
    expanded?: boolean;
    active?: boolean;
    disabled?: boolean;
    danger?: boolean;
    onClick?: () => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const color = danger ? theme.accent.danger : theme.node.text;
    // 菜单项默认无边无底：图标裸放、hover 只提亮表面，危险项改用淡红底。
    return (
        <button
            type="button"
            className={`canvas-menu-item group flex w-full items-center gap-2.5 rounded-[var(--r-md)] px-2.5 text-left outline-none enabled:hover:bg-[var(--menu-item-hover)] focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40 ${detail ? "min-h-11 py-1.5" : "h-9"}`}
            style={{ color, background: active ? theme.toolbar.activeBg : undefined, "--menu-item-hover": danger ? `${theme.accent.danger}1a` : "var(--menu-hover)" } as CSSProperties}
            disabled={disabled}
            aria-expanded={expanded}
            onClick={onClick}
        >
            <span className={`canvas-menu-item-icon grid size-4 shrink-0 place-items-center [&_svg]:size-4 [&_svg]:stroke-[1.75] ${detail ? "self-start mt-0.5" : ""} ${danger || active ? "" : "opacity-60 group-hover:opacity-100"}`}>{icon}</span>
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 font-medium leading-5" style={{ fontSize: "var(--fs-ui)" }}>
                    <span className="truncate">{label}</span>
                    {badge ? (
                        <span className="rounded-[var(--r-xs)] px-1 font-medium leading-4 tabular-nums" style={{ background: "var(--menu-hover)", color: theme.node.muted, fontSize: "var(--fs-label)" }}>
                            {badge}
                        </span>
                    ) : null}
                </span>
                {detail ? (
                    <span className="block truncate leading-4" style={{ color: theme.node.muted, fontSize: "var(--fs-label)" }}>
                        {detail}
                    </span>
                ) : null}
            </span>
            {shortcut ? (
                <kbd className="shrink-0 font-sans tracking-[.04em] tabular-nums" style={{ color: theme.node.faint, fontSize: "var(--fs-label)" }}>
                    {shortcut}
                </kbd>
            ) : null}
            {chevron || expanded !== undefined ? (
                <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-[var(--r-sm)]" style={{ color: expanded ? theme.node.text : theme.node.faint, background: expanded ? theme.toolbar.activeBg : undefined }}>
                    <ChevronRight className="size-3.5" />
                </span>
            ) : null}
        </button>
    );
}

function MenuDivider() {
    const theme = canvasThemes[useActiveTheme()];
    return <div role="separator" className="mx-2 my-1 h-px" style={{ background: theme.toolbar.border, opacity: 0.7 }} />;
}

function downloadItemFolder(item: CanvasBatchDownloadItem) {
    const slash = item.relativePath.lastIndexOf("/");
    return slash > 0 ? item.relativePath.slice(0, slash) : undefined;
}

function downloadItemExtLabel(item: CanvasBatchDownloadItem) {
    const dot = item.fileName.lastIndexOf(".");
    return dot >= 0 ? item.fileName.slice(dot + 1).toUpperCase() : "";
}

function DownloadPickerPanel({
    items,
    selectedKeys,
    onChangeSelected,
    onBack,
    onConfirm,
}: {
    items: CanvasBatchDownloadItem[];
    selectedKeys: Set<string>;
    onChangeSelected: (keys: Set<string>) => void;
    onBack: () => void;
    onConfirm: (items: CanvasBatchDownloadItem[]) => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const imageItems = items.filter((item) => item.node.type === CanvasNodeType.Image);
    const videoItems = items.filter((item) => item.node.type === CanvasNodeType.Video);

    const groups: Array<{ folder?: string; entries: CanvasBatchDownloadItem[] }> = [];
    for (const item of items) {
        const folder = downloadItemFolder(item);
        const last = groups[groups.length - 1];
        if (last && last.folder === folder) last.entries.push(item);
        else groups.push({ folder, entries: [item] });
    }

    const selectKind = (kind: "all" | "image" | "video" | "none") => {
        if (kind === "all") onChangeSelected(new Set(items.map((item) => item.key)));
        else if (kind === "none") onChangeSelected(new Set());
        else {
            const list = kind === "image" ? imageItems : videoItems;
            onChangeSelected(new Set(list.map((item) => item.key)));
        }
    };

    const toggleItem = (key: string) => {
        const next = new Set(selectedKeys);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        onChangeSelected(next);
    };

    const selectedItems = items.filter((item) => selectedKeys.has(item.key));
    const matchesExact = (list: CanvasBatchDownloadItem[]) => list.length === selectedKeys.size && list.every((item) => selectedKeys.has(item.key));
    const activeQuickKind = matchesExact(items) ? "all" : imageItems.length && matchesExact(imageItems) ? "image" : videoItems.length && matchesExact(videoItems) ? "video" : !selectedKeys.size ? "none" : undefined;
    const quickButtons: Array<{ kind: "all" | "image" | "video" | "none"; label: string; count?: number; disabled?: boolean }> = [
        { kind: "all", label: "全选", count: items.length },
        { kind: "image", label: "仅图片", count: imageItems.length, disabled: !imageItems.length },
        { kind: "video", label: "仅视频", count: videoItems.length, disabled: !videoItems.length },
        { kind: "none", label: "清空" },
    ];

    return (
        <>
            <MenuHeader
                title="选择下载内容"
                description={`共 ${imageItems.length} 张图片 · ${videoItems.length} 个视频`}
                onBack={onBack}
            />
            <div className="grid grid-cols-4 gap-1 px-1 pb-1">
                {quickButtons.map((btn) => (
                    <button
                        key={btn.kind}
                        type="button"
                        disabled={btn.disabled}
                        onClick={() => selectKind(btn.kind)}
                        className="h-7 rounded-[var(--r-md)] border text-center font-medium transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-35"
                        style={{
                            borderColor: activeQuickKind === btn.kind ? theme.accent.primary : theme.toolbar.border,
                            color: activeQuickKind === btn.kind ? theme.accent.primary : theme.node.text,
                            fontSize: "var(--fs-label)",
                            background: activeQuickKind === btn.kind ? theme.accent.primarySoft : "transparent",
                        }}
                    >
                        {btn.label}
                        {typeof btn.count === "number" ? ` ${btn.count}` : ""}
                    </button>
                ))}
            </div>
            <div className="thin-scrollbar max-h-[260px] overflow-y-auto rounded-[var(--r-md)] py-0.5">
                {groups.map((group, groupIndex) => (
                    <div key={group.folder || `ungrouped-${groupIndex}`}>
                        {group.folder ? (
                            <div className="truncate px-2.5 pb-0.5 pt-1.5 font-medium" style={{ color: theme.node.muted, fontSize: "var(--fs-label)" }}>
                                {group.folder}
                            </div>
                        ) : null}
                        {group.entries.map((item) => {
                            const checked = selectedKeys.has(item.key);
                            const isVid = item.node.type === CanvasNodeType.Video;
                            const label = item.fileName.replace(/\.[^.]+$/, "");
                            return (
                                <button
                                    key={item.key}
                                    type="button"
                                    onClick={() => toggleItem(item.key)}
                                    className="flex w-full items-center gap-2 rounded-[var(--r-md)] px-2 py-1.5 text-left outline-none hover:bg-[var(--menu-hover)]"
                                    style={{ color: theme.node.text }}
                                >
                                    <span
                                        className="grid size-4 shrink-0 place-items-center rounded-[4px] border"
                                        style={{
                                            borderColor: checked ? theme.accent.primary : theme.node.muted,
                                            background: checked ? theme.accent.primary : "transparent",
                                            color: theme.accent.onPrimary,
                                        }}
                                    >
                                        {checked ? <Check className="size-3" strokeWidth={3} /> : null}
                                    </span>
                                    <span className="shrink-0 opacity-65">
                                        {isVid ? <Film className="size-3.5" /> : <ImageIcon className="size-3.5" />}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate" style={{ fontSize: "var(--fs-ui)" }} title={item.relativePath}>
                                        {label}
                                    </span>
                                    <span className="shrink-0" style={{ color: theme.node.faint, fontSize: "var(--fs-label)" }}>
                                        {downloadItemExtLabel(item)}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                ))}
            </div>
            <button
                type="button"
                disabled={!selectedItems.length}
                onClick={() => onConfirm(selectedItems)}
                className="mt-1.5 flex h-9 w-full items-center justify-center gap-1.5 rounded-[var(--r-md)] font-semibold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                style={{
                    background: theme.accent.primary,
                    color: theme.accent.onPrimary,
                    fontSize: "var(--fs-ui)",
                }}
            >
                <Download className="size-3.5" />
                打包下载已选（{selectedItems.length} 个文件）
            </button>
        </>
    );
}

function getContextMenuPosition(menu: ContextMenuState) {
    if (typeof window === "undefined") return { left: menu.x, top: menu.y };
    const width = 224;
    return {
        left: clamp(menu.x, 12, Math.max(12, window.innerWidth - width - 12)),
        top: menu.y,
    };
}

function getSubmenuLeft(parentLeft: number) {
    if (typeof window === "undefined") return parentLeft + 192;
    return parentLeft + 224 + 8 + 360 <= window.innerWidth - 12 ? parentLeft + 232 : Math.max(12, parentLeft - 368);
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

function nodeTypeLabel(node?: CanvasNodeData | null) {
    if (!node) return "节点";
    if (node.type === CanvasNodeType.Image) return "图片节点";
    if (node.type === CanvasNodeType.Text) return "文本节点";
    if (node.type === CanvasNodeType.Script) return "分镜脚本节点";
    if (node.type === CanvasNodeType.Skill) return "技能节点";
    if (node.type === CanvasNodeType.Video) return "视频节点";
    if (node.type === CanvasNodeType.Audio) return "音频节点";
    if (node.type === CanvasNodeType.Drawing) return "绘图节点";
    if (node.type === CanvasNodeType.Frame) return isCanvasFolderNode(node) ? "文件夹" : "背板";
    return "生成配置节点";
}
