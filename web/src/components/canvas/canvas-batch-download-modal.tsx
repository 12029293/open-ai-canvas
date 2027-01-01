import { AppModal } from "@/components/ui/product/app-modal";
import { Button, Progress } from "antd";
import type { CanvasBatchDownloadState } from "@/lib/canvas/canvas-batch-download";

type CanvasBatchDownloadModalProps = {
    state: CanvasBatchDownloadState | null;
    onCancel: () => void;
    onClose: () => void;
    onRetryFailed: () => void;
};

function formatSizeMb(bytes: number) {
    if (!bytes) return "0 MB";
    const mb = bytes / (1024 * 1024);
    return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}

export function CanvasBatchDownloadModal({ state, onCancel, onClose, onRetryFailed }: CanvasBatchDownloadModalProps) {
    const open = Boolean(state);
    const current = state;
    const processed = current ? current.completed + current.failed.length : 0;
    const percent = current?.total ? Math.min(100, Math.round((processed / current.total) * 100)) : 0;

    return (
        <AppModal
            open={open}
            title="批量打包下载"
            width={480}
            footer={
                current?.running ? (
                    <div className="flex justify-end gap-2">
                        <Button onClick={onClose}>后台继续</Button>
                        <Button danger onClick={onCancel}>
                            取消下载
                        </Button>
                    </div>
                ) : (
                    <div className="flex justify-end gap-2">
                        {current && current.failed.length > 0 && !current.cancelled ? (
                            <Button type="primary" ghost onClick={onRetryFailed}>
                                重试失败项（{current.failed.length}）
                            </Button>
                        ) : null}
                        <Button type="primary" onClick={onClose}>
                            完成
                        </Button>
                    </div>
                )
            }
            onCancel={current?.running ? onClose : onClose}
            maskClosable={false}
        >
            {current ? (
                <div className="space-y-3 py-2">
                    {current.running ? (
                        <>
                            <div className="flex items-center justify-between text-sm">
                                <span className="font-medium">正在下载并打包到 ZIP…</span>
                                <span className="tabular-nums text-gray-500">
                                    {processed} / {current.total}
                                </span>
                            </div>
                            <Progress percent={percent} status="active" showInfo={false} />
                            <p className="truncate text-xs text-gray-500" title={current.currentName}>
                                正在处理：{current.currentName || "准备中"}
                            </p>
                            <p className="text-xs text-gray-400">
                                已打包 {current.completed} 个{current.failed.length ? `，失败 ${current.failed.length} 个` : ""}
                                {current.skipped ? `，已跳过 ${current.skipped} 个未完成/空节点` : ""}。点「后台继续」可收起弹窗，完成后会弹通知。
                            </p>
                        </>
                    ) : current.cancelled ? (
                        <p className="text-sm text-gray-600">已取消本次打包下载（已完成 {current.completed} / {current.total} 项未保存为 ZIP）。</p>
                    ) : current.saved ? (
                        <>
                            <Progress percent={100} status={current.failed.length ? "exception" : "success"} />
                            <div className="rounded-lg bg-black/[0.03] p-3 text-xs leading-5 text-gray-600 dark:bg-white/[0.04] dark:text-gray-300">
                                <p className="truncate font-medium text-gray-800 dark:text-gray-100" title={current.zipFileName}>
                                    {current.zipFileName}
                                </p>
                                <p className="mt-1">
                                    成功打包 {current.completed} 个文件（{formatSizeMb(current.zipBytes)}）
                                    {current.skipped ? ` · 跳过 ${current.skipped} 个未完成/空节点` : ""}
                                    {current.failed.length ? ` · 失败 ${current.failed.length} 个` : ""}。浏览器已开始保存 ZIP。
                                </p>
                            </div>
                            {current.failed.length > 0 ? (
                                <FailureList failures={current.failed.map((f) => ({ name: f.name, reason: f.reason }))} />
                            ) : null}
                        </>
                    ) : (
                        <p className="text-sm text-red-500">
                            本次下载的所有文件均读取失败，未生成 ZIP。请检查资源是否已生成完成或网络连接。
                            {current.failed.length > 0 ? <FailureList failures={current.failed.map((f) => ({ name: f.name, reason: f.reason }))} /> : null}
                        </p>
                    )}
                </div>
            ) : null}
        </AppModal>
    );
}

function FailureList({ failures }: { failures: { name: string; reason: string }[] }) {
    return (
        <div className="max-h-36 overflow-auto rounded-md border border-black/10 p-2 text-xs dark:border-white/10">
            {failures.map((item, index) => (
                <p key={`${item.name}-${index}`} className="truncate text-red-500" title={`${item.name}：${item.reason}`}>
                    {item.name}：{item.reason}
                </p>
            ))}
        </div>
    );
}
