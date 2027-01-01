#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""yingce-bridge: local stdio MCP server bridging WorkBuddy -> 影策 canvas API.

WorkBuddy owns the shell and runs the full popost CLI; this bridge maps popost
project outputs (materials, segments, tracks, exports) into 影策 canvas nodes.

鉴权配置（二选一，切勿把真实 token 提交到 Git）：
1. 环境变量：YINGCE_BASE_URL（默认 http://127.0.0.1:8080）、YINGCE_SESSION_TOKEN
2. 本地配置文件：将 local.json.example 复制为 local.json 后填写 session_token（已被 .gitignore 忽略）
"""
import base64
import hashlib
import json
import mimetypes
import os
import sys
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONFIG_PATH = Path(os.environ.get("YINGCE_BRIDGE_CONFIG", str(HERE / "local.json")))

CONFIG = {}
if CONFIG_PATH.is_file():
    with open(CONFIG_PATH, "r", encoding="utf-8") as _f:
        CONFIG = json.load(_f)
BASE_URL = os.environ.get("YINGCE_BASE_URL", CONFIG.get("base_url", "http://127.0.0.1:8080")).rstrip("/")
COOKIE_NAME = os.environ.get("YINGCE_COOKIE_NAME", CONFIG.get("cookie_name", "open_ai_canvas_session"))
SESSION_TOKEN = os.environ.get("YINGCE_SESSION_TOKEN", CONFIG.get("session_token", ""))


class ApiError(Exception):
    pass


def api(method, path, body=None, multipart=None, timeout=180):
    url = BASE_URL + path
    headers = {"Cookie": f"{COOKIE_NAME}={SESSION_TOKEN}"}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    elif multipart is not None:
        boundary = "----yingceBridge" + uuid.uuid4().hex
        parts = []
        for key, value in multipart.get("fields", {}).items():
            parts.append(
                (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n").encode("utf-8")
            )
        file_path = multipart["file_path"]
        file_name = os.path.basename(file_path)
        mime = mimetypes.guess_type(file_name)[0] or "application/octet-stream"
        parts.append(
            (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\n"
             f"Content-Type: {mime}\r\n\r\n").encode("utf-8")
        )
        with open(file_path, "rb") as f:
            parts.append(f.read())
        parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
        data = b"".join(parts)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        raise ApiError(f"HTTP {e.code}: {raw[:600]}")
    except urllib.error.URLError as e:
        raise ApiError(f"无法连接影策服务 {BASE_URL}: {e.reason}")
    try:
        parsed = json.loads(raw)
    except Exception:
        raise ApiError(f"非 JSON 响应: {raw[:400]}")
    if parsed.get("code") not in (0, None):
        raise ApiError(f"影策 API 错误 code={parsed.get('code')} msg={parsed.get('msg') or parsed.get('message')}")
    return parsed.get("data", parsed)


def text_result(obj):
    return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False, indent=2)}]}


def error_result(msg):
    return {"content": [{"type": "text", "text": f"ERROR: {msg}"}], "isError": True}


# ---------------- 影策画布操作 ----------------

def list_canvases(args):
    page = int(args.get("page", 1))
    size = int(args.get("pageSize", 30))
    data = api("GET", f"/api/canvas-projects?page={page}&pageSize={size}")
    projects = data.get("projects", [])
    return {"projects": [
        {"id": p["id"], "title": p.get("title"), "revision": p.get("revision"),
         "nodeCount": p.get("nodeCount"), "updatedAt": p.get("updatedAt")}
        for p in projects
    ]}


def get_canvas(args):
    cid = args["canvas_id"]
    data = api("GET", f"/api/canvas-projects/{urllib.parse.quote(cid)}")
    project = data.get("project", data)
    nodes = project.get("nodes", [])
    connections = project.get("connections", [])
    if args.get("full"):
        return {"project": project}
    return {
        "id": project.get("id"), "title": project.get("title"), "revision": project.get("revision"),
        "nodeCount": len(nodes), "connectionCount": len(connections),
        "nodes": [{"id": n.get("id"), "type": n.get("type"), "title": n.get("title"),
                   "position": n.get("position"), "metadataKeys": list((n.get("metadata") or {}).keys())}
                  for n in nodes],
        "connections": connections,
    }


def apply_operations(args):
    cid = args["canvas_id"]
    ops = args["operations"]
    if not isinstance(ops, list) or not ops:
        raise ApiError("operations 不能为空")
    payload = {"mutationId": args.get("mutation_id") or ("bridge-" + uuid.uuid4().hex), "operations": ops}
    if args.get("base_revision") is not None:
        payload["baseRevision"] = int(args["base_revision"])
    res = api("PATCH", f"/api/canvas-projects/{urllib.parse.quote(cid)}/operations", payload)
    fresh = get_canvas({"canvas_id": cid})
    return {"ok": True, "mutationId": res.get("mutationId"), "revision": fresh.get("revision"),
            "nodeCount": fresh.get("nodeCount"), "connectionCount": fresh.get("connectionCount")}


def add_nodes(args):
    cid = args["canvas_id"]
    nodes = args["nodes"]
    start_x = int(args.get("start_x", 80))
    start_y = int(args.get("start_y", 80))
    cols = int(args.get("columns", 4))
    gap_x, gap_y = 340, 280
    prepared = []
    for i, n in enumerate(nodes):
        item = dict(n)
        if not item.get("id"):
            item["id"] = "bridge_" + uuid.uuid4().hex[:12]
        if "position" not in item:
            item["position"] = {"x": start_x + (i % cols) * gap_x, "y": start_y + (i // cols) * gap_y}
        prepared.append({"type": "create_node", "node": item})
    for c in args.get("connections", []) or []:
        prepared.append({"type": "create_connection", "connection": c})
    res = apply_operations({"canvas_id": cid, "operations": prepared, "mutation_id": args.get("mutation_id")})
    res["createdNodeIds"] = [n["node"]["id"] for n in prepared if n["type"] == "create_node"]
    return res


def connect_nodes(args):
    ops = [{"type": "create_connection", "connection": c} for c in args["connections"]]
    return apply_operations({"canvas_id": cid_or(args), "operations": ops})


def cid_or(args):
    if not args.get("canvas_id"):
        raise ApiError("缺少 canvas_id")
    return args["canvas_id"]


def upload_resource(args):
    file_path = os.path.abspath(os.path.expanduser(args["file_path"]))
    if not os.path.isfile(file_path):
        raise ApiError(f"文件不存在: {file_path}")
    kind = args.get("kind")
    if not kind:
        ext = Path(file_path).suffix.lower()
        kind = "video" if ext in (".mp4", ".mov", ".webm", ".mkv") else (
            "audio" if ext in (".mp3", ".wav", ".m4a", ".ogg") else "image")
    fields = {"kind": kind}
    for k in ("width", "height", "durationMs"):
        if args.get(k) is not None:
            fields[k] = str(args[k])
    res = api("POST", "/api/resources", multipart={"file_path": file_path, "fields": fields})
    r = res.get("resource", res)
    return {"resource": r, "storageKey": f"resource:{r.get('id')}", "publicUrl": r.get("publicUrl"),
            "kind": r.get("kind"), "file": file_path}


# ---------------- popost 全量同步 ----------------

def find_project_json(project_dir):
    for name in ("video.json", "social-studio-project.json"):
        p = Path(project_dir) / name
        if p.is_file():
            return p
    for p in sorted(Path(project_dir).glob("*.json")):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(d, dict) and ("segments" in d or "pages" in d):
                return p
        except Exception:
            continue
    raise ApiError(f"在 {project_dir} 未找到 video.json / social-studio-project.json")


def safe_id(s):
    return "".join(ch if (ch.isalnum() or ch in "_-") else "_" for ch in str(s))[:80]


def sync_popost_project(args):
    project_dir = os.path.abspath(os.path.expanduser(args["project_dir"]))
    cid = args["canvas_id"]
    if not os.path.isdir(project_dir):
        raise ApiError(f"项目目录不存在: {project_dir}")
    manifest = find_project_json(project_dir)
    spec = json.loads(manifest.read_text(encoding="utf-8"))
    fps = (spec.get("canvas") or {}).get("fps", 30)
    dry_run = bool(args.get("dry_run", False))
    prefix = "popost_" + hashlib.sha1(project_dir.encode("utf-8")).hexdigest()[:8]
    canvas = api("GET", f"/api/canvas-projects/{urllib.parse.quote(cid)}")
    canvas = canvas.get("project", canvas)
    existing_ids = {n.get("id") for n in canvas.get("nodes", [])}
    report = {"projectDir": project_dir, "manifest": str(manifest), "canvasId": cid,
              "prefix": prefix, "uploaded": [], "skipped": [], "nodes": [], "connections": []}

    # 1) 上传素材
    storage_by_id = {}
    for m in spec.get("materials", []) or []:
        mid = m.get("id")
        rel = m.get("file")
        if not rel:
            continue
        fp = Path(project_dir) / rel
        if not fp.is_file():
            report["skipped"].append(f"素材不存在: {rel}")
            continue
        if dry_run:
            storage_by_id[mid] = f"DRYRUN:{rel}"
            continue
        try:
            up = upload_resource({"file_path": str(fp), "kind": m.get("kind")})
            storage_by_id[mid] = up["storageKey"]
            report["uploaded"].append({"id": mid, "file": rel, "storageKey": up["storageKey"]})
        except Exception as e:
            report["skipped"].append(f"素材上传失败 {rel}: {e}")

    # 2) 生成分镜表与逐镜节点
    segments = spec.get("segments", []) or []
    tracks = spec.get("tracks", []) or []
    nodes = []
    connections = []
    script_lines = [f"# Popost 复刻分镜｜{Path(project_dir).name}", "", f"帧率：{fps} fps", ""]
    for idx, seg in enumerate(segments, 1):
        sid = seg.get("id", f"shot-{idx:02d}")
        nid = f"{prefix}_seg_{safe_id(sid)}"
        frames = seg.get("frames")
        dur = round(frames / fps, 2) if isinstance(frames, (int, float)) else None
        base = seg.get("base") or {}
        mat_id = base.get("material")
        storage_key = storage_by_id.get(mat_id)
        seg_tracks = [t for t in tracks if (t.get("during") or {}).get("segment") == sid]
        lines = [t.get("text", "") for t in seg_tracks if t.get("type") == "text"]
        script_lines.append(f"- {idx:02d}. {sid}｜{dur if dur is not None else '?'}s｜素材：{mat_id or base.get('scene') or '纯色'}｜字幕：{' / '.join(lines)}")
        mat_kind = next((m.get("kind") for m in spec.get("materials", []) if m.get("id") == mat_id), None)
        ntype = "image" if mat_kind == "image" else "video"
        nodes.append({
            "id": nid, "type": ntype, "title": f"镜{idx:02d}｜{sid}" + (f"（{dur}s）" if dur else ""),
            "position": {"x": 80 + ((idx - 1) % 4) * 340, "y": 420 + ((idx - 1) // 4) * 280},
            "width": 300, "height": 220,
            "metadata": {"segmentId": sid, "durationMs": int(dur * 1000) if dur else None,
                         "storageKey": storage_key, "fps": fps, "source": "popost"},
        })
        report["nodes"].append(nid)

    script_id = f"{prefix}_storyboard"
    if script_id not in existing_ids:
        nodes.append({
            "id": script_id, "type": "script", "title": f"Popost 分镜表｜{Path(project_dir).name}",
            "position": {"x": 80, "y": 80}, "width": 720, "height": 260,
            "metadata": {"content": "\n".join(script_lines), "source": "popost"},
        })
        report["nodes"].append(script_id)
    for n in nodes:
        if n["id"] in existing_ids and n["id"] != script_id:
            report["skipped"].append(f"节点已存在: {n['id']}")
    to_create = [n for n in nodes if n["id"] not in existing_ids]
    for n in to_create:
        connections.append({"id": f"{prefix}_c_{safe_id(script_id)}_{safe_id(n['id'])}",
                            "fromNodeId": script_id, "toNodeId": n["id"]})

    # 3) text tracks 独立文本节点
    for ti, t in enumerate(tracks, 1):
        if t.get("type") != "text" or not t.get("text"):
            continue
        tid = f"{prefix}_track_{safe_id(t.get('id', ti))}"
        if tid in existing_ids:
            continue
        to_create.append({
            "id": tid, "type": "text", "title": f"字幕/花字｜{t.get('id', ti)}",
            "position": {"x": 80 + ((ti - 1) % 4) * 340, "y": 1100 + ((ti - 1) // 4) * 220},
            "width": 300, "height": 160,
            "metadata": {"content": t.get("text"), "box": t.get("box"), "during": t.get("during"),
                         "style": t.get("style"), "source": "popost"},
        })
        report["nodes"].append(tid)

    # 4) 成片回传（exports 下最新 mp4）
    if args.get("include_exports", True):
        exports = sorted(Path(project_dir).glob("exports/*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
        if exports:
            fp = exports[0]
            eid = f"{prefix}_final_video"
            if eid not in existing_ids:
                if dry_run:
                    skey = f"DRYRUN:{fp.name}"
                else:
                    try:
                        skey = upload_resource({"file_path": str(fp), "kind": "video"})["storageKey"]
                        report["uploaded"].append({"id": "final_video", "file": str(fp), "storageKey": skey})
                    except Exception as e:
                        skey = None
                        report["skipped"].append(f"成片上传失败 {fp.name}: {e}")
                if skey:
                    to_create.append({
                        "id": eid, "type": "video", "title": f"成片｜{fp.stem}",
                        "position": {"x": 80 + (len(segments) % 4) * 340, "y": 80},
                        "width": 480, "height": 300,
                        "metadata": {"storageKey": skey, "source": "popost", "final": True},
                    })
                    report["nodes"].append(eid)

    if dry_run:
        report["dryRun"] = True
        report["plannedNodes"] = [n["id"] for n in to_create]
        report["plannedConnections"] = len(connections)
        return report

    if to_create or connections:
        ops = [{"type": "create_node", "node": n} for n in to_create]
        ops += [{"type": "create_connection", "connection": c} for c in connections]
        report["apply"] = apply_operations({"canvas_id": cid, "operations": ops})
    return report


TOOLS = [
    {"name": "yingce_list_canvases", "description": "列出影策画布（id、标题、版本、节点数）。需要操作画布前先确定 canvas_id。",
     "inputSchema": {"type": "object", "properties": {"page": {"type": "integer"}, "pageSize": {"type": "integer"}}}},
    {"name": "yingce_get_canvas", "description": "读取影策画布的节点与连线；full=true 返回完整文档。",
     "inputSchema": {"type": "object", "required": ["canvas_id"],
                     "properties": {"canvas_id": {"type": "string"}, "full": {"type": "boolean"}}}},
    {"name": "yingce_apply_operations", "description": "对影策画布执行原生操作（create_node / patch_node / remove_node / create_connection / update_connection / remove_connection / set_field）。",
     "inputSchema": {"type": "object", "required": ["canvas_id", "operations"],
                     "properties": {"canvas_id": {"type": "string"}, "operations": {"type": "array", "items": {"type": "object"}},
                                    "mutation_id": {"type": "string"}, "base_revision": {"type": "integer"}}}},
    {"name": "yingce_add_nodes", "description": "批量向影策画布添加节点并可同时添加连线，自动排布位置。节点格式与画布 JSON 一致：{id?,type,title,position?,width?,height?,metadata?}。",
     "inputSchema": {"type": "object", "required": ["canvas_id", "nodes"],
                     "properties": {"canvas_id": {"type": "string"}, "nodes": {"type": "array", "items": {"type": "object"}},
                                    "connections": {"type": "array", "items": {"type": "object"}},
                                    "start_x": {"type": "integer"}, "start_y": {"type": "integer"}, "columns": {"type": "integer"}}}},
    {"name": "yingce_connect_nodes", "description": "在影策画布创建连线，connection 格式 {id?,fromNodeId,toNodeId,fromHandleId?,toHandleId?}。",
     "inputSchema": {"type": "object", "required": ["canvas_id", "connections"],
                     "properties": {"canvas_id": {"type": "string"}, "connections": {"type": "array", "items": {"type": "object"}}}}},
    {"name": "yingce_upload_resource", "description": "把本地图片/视频/音频上传到影策素材库，返回 resource.id 与 storageKey（供画布节点 metadata.storageKey 使用）。",
     "inputSchema": {"type": "object", "required": ["file_path"],
                     "properties": {"file_path": {"type": "string"}, "kind": {"type": "string", "enum": ["image", "video", "audio"]},
                                    "width": {"type": "integer"}, "height": {"type": "integer"}, "durationMs": {"type": "integer"}}}},
    {"name": "yingce_sync_popost_project", "description": "全量同步 popost 项目到影策画布：读取 video.json / social-studio-project.json，上传素材与成片，生成分镜表、逐镜节点、字幕节点与连线。dry_run=true 只预演不写入。",
     "inputSchema": {"type": "object", "required": ["project_dir", "canvas_id"],
                     "properties": {"project_dir": {"type": "string"}, "canvas_id": {"type": "string"},
                                    "include_exports": {"type": "boolean"}, "dry_run": {"type": "boolean"}}}},
]

HANDLERS = {
    "yingce_list_canvases": list_canvases,
    "yingce_get_canvas": get_canvas,
    "yingce_apply_operations": apply_operations,
    "yingce_add_nodes": add_nodes,
    "yingce_connect_nodes": connect_nodes,
    "yingce_upload_resource": upload_resource,
    "yingce_sync_popost_project": sync_popost_project,
}


def handle(msg):
    method = msg.get("method")
    mid = msg.get("id")
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": msg.get("params", {}).get("protocolVersion", "2024-11-05"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "yingce-bridge", "version": "1.0.0"}}}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
    if method == "tools/call":
        params = msg.get("params", {})
        name = params.get("name")
        args = params.get("arguments") or {}
        fn = HANDLERS.get(name)
        if not fn:
            return {"jsonrpc": "2.0", "id": mid, "result": error_result(f"未知工具: {name}")}
        try:
            return {"jsonrpc": "2.0", "id": mid, "result": text_result(fn(args))}
        except Exception as e:
            return {"jsonrpc": "2.0", "id": mid, "result": error_result(f"{type(e).__name__}: {e}")}
    if mid is not None:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Method not found: {method}"}}
    return None


def main():
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        resp = handle(msg)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=True) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
