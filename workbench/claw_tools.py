from __future__ import annotations

from datetime import date, datetime, timedelta
import json
import os
import re
import subprocess
import sys

from .common import ApiError, check_date, check_time, get_db, now_iso, row_of
from .project_workspace import (
    TEXT_EXTS,
    _create_file_snapshot,
    _open_in_app,
    _open_native,
    _project_root,
    _run_git,
    _safe_join,
)

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLAW_DIR = os.path.join(APP_DIR, "data", "claw")
MEMORY_PATH = os.path.join(CLAW_DIR, "MEMORY.md")
HEARTBEAT_PATH = os.path.join(CLAW_DIR, "HEARTBEAT.md")
SKILLS_DIR = os.path.join(CLAW_DIR, "skills")

DEFAULT_MEMORY_MD = """# 知行台 · 长期工作记忆（MEMORY）

> 本文件由你与知行台 Claw 共同维护，完全透明可读、随时可编辑。
> 每次对话会自动将这里的精简要点注入上下文，避免重复交代背景。

## 工作习惯与偏好
- 回复风格：直接给结论和可执行步骤，使用简体中文，简洁有条理。

## 重点关注领域
- （可在此补充你长期推进的项目、常用术语或时间安排习惯）
"""

DEFAULT_HEARTBEAT_MD = """# 知行台 · 主动巡检清单（HEARTBEAT）

> 巡检按「先代码过滤，再调用模型」运行：只有检测到实际待处理事项时，才会调用大模型生成简报并发送系统通知，绝不空烧 Token。

## 巡检规则
- 汇总今日关键日程与即将开始的会议提醒
- 列出已逾期或今日到期的优先任务，给出建议处理顺序
- 提醒 3 天内到期的项目里程碑
- 如绑定了本机 Git 项目且存在未提交改动，提醒是否需要整理提交
- 如有未清理的收集箱记录，提醒集中归类
"""

DEFAULT_SKILLS = {
    "周报生成": """---
description: 按项目汇总本周完成任务、里程碑与专注记录，输出适合汇报的周报草稿。
---
# 周报生成规范

1. 先调用 `get_today_overview`、`list_projects` 与 `list_tasks` 获取近期完成的任务与项目进展。
2. 按「核心交付成果」「项目推进进度」「下周重点计划」「风险与需协调项」四个部分组织。
3. 每条成果尽量量化或写明产出物，语言简洁专业，避免流水账。
4. 如用户要求保存，可调用 `create_note` 存入内置知识库。
""",
    "会议纪要转行动": """---
description: 将会议记录或口述要点拆解为明确日程、项目任务与知识库纪要。
---
# 会议纪要转行动流程

1. 先调用 `list_projects` 识别涉及的项目 ID。
2. 从用户输入中提取：
   - 明确时间点的后续会议或节点 → 调用 `create_schedule`
   - 明确责任人与交付物的行动项 → 调用 `create_task`（自动关联对应项目）
   - 关键结论与背景 → 调用 `create_note` 归档会议纪要
3. 最后用清单汇报已创建的日程、任务和笔记名称与编号。
""",
    "项目发版检查": """---
description: 检查指定绑定项目的 Git 状态、近期改动、未完成高优任务并提示是否需要封版或提交。
---
# 项目发版前检查清单

1. 调用 `list_projects` 找到目标项目 ID。
2. 调用 `git_status_and_diff` 检查当前分支与未提交改动。
3. 调用 `list_tasks` 检查该项目下是否还有未完成的高优先级任务。
4. 给出清晰的发版就绪评估（绿色通过项 + 待处理风险项），若用户确认需要提交，再发起 `git_commit_or_push`。
""",
}


def ensure_claw_files() -> None:
    os.makedirs(SKILLS_DIR, exist_ok=True)
    if not os.path.isfile(MEMORY_PATH):
        with open(MEMORY_PATH, "w", encoding="utf-8") as fh:
            fh.write(DEFAULT_MEMORY_MD)
    if not os.path.isfile(HEARTBEAT_PATH):
        with open(HEARTBEAT_PATH, "w", encoding="utf-8") as fh:
            fh.write(DEFAULT_HEARTBEAT_MD)
    if not os.listdir(SKILLS_DIR):
        for name, content in DEFAULT_SKILLS.items():
            path = os.path.join(SKILLS_DIR, f"{name}.md")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(content)


def read_memory_text(max_chars: int = 3500) -> str:
    ensure_claw_files()
    try:
        with open(MEMORY_PATH, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read().strip()[:max_chars]
    except OSError:
        return ""


def write_memory_text(content: str) -> str:
    ensure_claw_files()
    text = (content or "").strip() + "\n"
    with open(MEMORY_PATH, "w", encoding="utf-8") as fh:
        fh.write(text)
    return text


def read_heartbeat_text() -> str:
    ensure_claw_files()
    try:
        with open(HEARTBEAT_PATH, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read()
    except OSError:
        return DEFAULT_HEARTBEAT_MD


def write_heartbeat_text(content: str) -> str:
    ensure_claw_files()
    text = (content or "").strip() + "\n"
    with open(HEARTBEAT_PATH, "w", encoding="utf-8") as fh:
        fh.write(text)
    return text


def _safe_skill_name(name: str) -> str:
    cleaned = re.sub(r"[/\\:*?\"<>|\r\n]+", "", (name or "").strip())
    cleaned = re.sub(r"\.md$", "", cleaned, flags=re.I).strip()
    if not cleaned:
        raise ApiError(400, "技能名称不能为空")
    return cleaned[:60]


def list_skills() -> list[dict]:
    ensure_claw_files()
    items = []
    for fname in sorted(os.listdir(SKILLS_DIR)):
        if not fname.endswith(".md"):
            continue
        full = os.path.join(SKILLS_DIR, fname)
        if not os.path.isfile(full):
            continue
        name = fname[:-3]
        try:
            with open(full, "r", encoding="utf-8", errors="replace") as fh:
                content = fh.read()
        except OSError:
            continue
        desc = ""
        m = re.search(r"^description:\s*(.+)$", content, re.M)
        if m:
            desc = m.group(1).strip().strip('"').strip("'")
        else:
            for line in content.splitlines():
                s = line.strip()
                if s and not s.startswith(("#", "---", ">")):
                    desc = s[:120]
                    break
        items.append({"name": name, "description": desc, "content": content})
    return items


def read_skill_content(name: str) -> dict:
    safe = _safe_skill_name(name)
    full = os.path.join(SKILLS_DIR, f"{safe}.md")
    if not os.path.isfile(full):
        raise ApiError(404, f"未找到技能：{safe}")
    with open(full, "r", encoding="utf-8", errors="replace") as fh:
        content = fh.read()
    return {"name": safe, "content": content}


def save_skill_content(name: str, content: str) -> dict:
    ensure_claw_files()
    safe = _safe_skill_name(name)
    full = os.path.join(SKILLS_DIR, f"{safe}.md")
    with open(full, "w", encoding="utf-8") as fh:
        fh.write((content or "").strip() + "\n")
    return {"name": safe, "content": (content or "").strip() + "\n"}


def delete_skill_file(name: str) -> None:
    safe = _safe_skill_name(name)
    full = os.path.join(SKILLS_DIR, f"{safe}.md")
    if os.path.isfile(full):
        os.remove(full)


def _resolve_workspace_root(conn, project_id=None, mount_id=None) -> tuple[str, str]:
    if project_id is not None:
        proj, root = _project_root(conn, int(project_id))
        return root, f"项目「{proj['name']}」"
    if mount_id is not None:
        row = row_of(conn, "kb_mounts", int(mount_id), "知识库目录")
        root = os.path.realpath(os.path.expanduser(row["root_path"]))
        if not os.path.isdir(root):
            raise ApiError(404, f"知识库目录不存在：{root}")
        return root, f"知识库「{row['name']}」"
    raise ApiError(400, "请指定 project_id（绑定项目）或 mount_id（挂载知识库）")


# ==================== Tool Registry ====================
# level: "L0" (read-only), "L1" (workbench reversible write), "L2" (high-risk / requires explicit user approval)

TOOL_META: dict[str, dict] = {
    "get_today_overview": {"label": "查看今日概览", "level": "L0", "mutates": False},
    "list_schedule": {"label": "查询日程安排", "level": "L0", "mutates": False},
    "list_tasks": {"label": "查询任务列表", "level": "L0", "mutates": False},
    "list_projects": {"label": "查询项目与工作区", "level": "L0", "mutates": False},
    "list_inbox": {"label": "查看收集箱", "level": "L0", "mutates": False},
    "search_workbench": {"label": "跨模块检索知识库与记录", "level": "L0", "mutates": False},
    "list_workspace_files": {"label": "浏览本机绑定目录", "level": "L0", "mutates": False},
    "read_workspace_file": {"label": "读取本机文件内容", "level": "L0", "mutates": False},
    "git_status_and_diff": {"label": "检查项目 Git 状态与改动", "level": "L0", "mutates": False},
    "read_skill": {"label": "读取自定义技能规范", "level": "L0", "mutates": False},
    "create_schedule": {"label": "创建日程", "level": "L1", "mutates": True},
    "create_task": {"label": "创建任务", "level": "L1", "mutates": True},
    "update_task": {"label": "更新任务状态", "level": "L1", "mutates": True},
    "create_project": {"label": "创建项目", "level": "L1", "mutates": True},
    "add_inbox_item": {"label": "写入收集箱", "level": "L1", "mutates": True},
    "create_note": {"label": "创建知识库笔记", "level": "L1", "mutates": True},
    "save_file_version": {"label": "保存文档版本快照", "level": "L1", "mutates": True},
    "open_local_target": {"label": "打开本机目录或文件", "level": "L1", "mutates": False},
    "append_memory": {"label": "记录长期工作记忆", "level": "L1", "mutates": False},
    "delete_workbench_item": {"label": "删除工作台条目", "level": "L2", "mutates": True},
    "write_workspace_file": {"label": "写入或覆盖本机文件", "level": "L2", "mutates": True},
    "git_commit_or_push": {"label": "执行 Git 提交或推送", "level": "L2", "mutates": True},
    "run_shell_command": {"label": "在项目目录执行终端命令", "level": "L2", "mutates": True},
}


def build_risk_note(name: str, args: dict) -> str:
    if name == "delete_workbench_item":
        return f"将永久删除 {args.get('item_type')} #{args.get('item_id')}，请确认。"
    if name == "write_workspace_file":
        return f"将在绑定目录内写入/覆盖文件：{args.get('rel_path', '')}（约 {len(str(args.get('content', '')))} 字）。"
    if name == "git_commit_or_push":
        act = args.get("action", "commit")
        msg = args.get("message", "")
        return f"将在项目 #{args.get('project_id')} 仓库中执行 git {act}" + (f"（说明：{msg}）" if msg else "") + "。"
    if name == "run_shell_command":
        return f"将在项目 #{args.get('project_id') or args.get('mount_id')} 目录执行命令：{args.get('command', '')}"
    return "此操作属于高风险变更，请确认后执行。"


TOOL_SPECS: list[dict] = [
    {
        "type": "function",
        "function": {
            "name": "get_today_overview",
            "description": "获取今日日期、今日日程、今日焦点任务、未完成高优任务、活跃项目与收集箱待处理数。",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_schedule",
            "description": "查询指定日期范围内的日程，用于查看日程安排或寻找空闲时间段。",
            "parameters": {
                "type": "object",
                "properties": {
                    "start_date": {"type": "string", "description": "开始日期 YYYY-MM-DD，默认今天"},
                    "end_date": {"type": "string", "description": "结束日期 YYYY-MM-DD，默认开始日期后 7 天"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_tasks",
            "description": "查询任务列表，支持按项目、完成状态、优先级或关键词过滤。",
            "parameters": {
                "type": "object",
                "properties": {
                    "only_open": {"type": "boolean", "description": "是否仅返回未完成任务，默认 true"},
                    "project_id": {"type": "integer", "description": "按项目 ID 筛选（可选）"},
                    "priority": {"type": "string", "enum": ["high", "medium", "low"], "description": "优先级筛选（可选）"},
                    "keyword": {"type": "string", "description": "关键词筛选（可选）"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_projects",
            "description": "查询所有项目及其 ID、状态、进度、下一步行动、绑定的本机目录路径、是否为 Git 仓库和置顶核心文件。",
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {"type": "string", "enum": ["active", "paused", "done", "all"], "description": "状态过滤，默认 all"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_inbox",
            "description": "查看收集箱里的随手记条目。",
            "parameters": {
                "type": "object",
                "properties": {
                    "only_pending": {"type": "boolean", "description": "是否仅查看待处理条目，默认 true"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_workbench",
            "description": "跨任务、项目、日程、内置笔记、收集箱、资源与已挂载本地知识库进行全文搜索。",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "搜索关键词"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_workspace_files",
            "description": "列出已绑定项目工作目录或已挂载知识库目录内的子文件夹与文件。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID（与 mount_id 二选一）"},
                    "mount_id": {"type": "integer", "description": "知识库挂载目录 ID（与 project_id 二选一）"},
                    "rel_path": {"type": "string", "description": "相对子目录路径，留空表示根目录"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_workspace_file",
            "description": "读取已绑定项目目录或已挂载知识库目录中的文本/Markdown/代码文件内容。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID（与 mount_id 二选一）"},
                    "mount_id": {"type": "integer", "description": "知识库挂载目录 ID（与 project_id 二选一）"},
                    "rel_path": {"type": "string", "description": "文件相对路径"},
                },
                "required": ["rel_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_status_and_diff",
            "description": "查看已绑定本机目录的项目的 Git 当前分支、未提交文件列表、最近提交与差异摘要。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID"},
                    "include_diff": {"type": "boolean", "description": "是否包含详细 diff 文本，默认 true"},
                },
                "required": ["project_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_skill",
            "description": "按需读取用户自定义 Markdown 技能的完整执行步骤。",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "技能名称（不含 .md 后缀）"},
                },
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_schedule",
            "description": "在日历中创建一个新日程。",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "日程标题"},
                    "date": {"type": "string", "description": "日期 YYYY-MM-DD"},
                    "start_time": {"type": "string", "description": "开始时间 HH:MM（可选）"},
                    "end_time": {"type": "string", "description": "结束时间 HH:MM（可选）"},
                    "category": {"type": "string", "enum": ["work", "meeting", "personal", "study", "other"], "description": "分类"},
                    "location": {"type": "string", "description": "地点或会议链接（可选）"},
                    "note": {"type": "string", "description": "备注或议程（可选）"},
                    "project_id": {"type": "integer", "description": "关联项目 ID（可选）"},
                },
                "required": ["title", "date"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_task",
            "description": "创建一条新任务，支持关联项目、设置优先级、截止日期和今日焦点。",
            "parameters": {
                "type": "object",
                "properties": {
                    "content": {"type": "string", "description": "任务内容"},
                    "project_id": {"type": "integer", "description": "关联项目 ID（可选）"},
                    "priority": {"type": "string", "enum": ["high", "medium", "low"], "description": "优先级，默认 medium"},
                    "due_date": {"type": "string", "description": "截止日期 YYYY-MM-DD（可选）"},
                    "estimate_minutes": {"type": "integer", "description": "预计耗时分钟数（可选）"},
                    "focus_today": {"type": "boolean", "description": "是否设为今日焦点"},
                    "note": {"type": "string", "description": "任务备注（可选）"},
                },
                "required": ["content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_task",
            "description": "更新指定任务的状态（完成/进行中/待办）、优先级、截止日期或备注。",
            "parameters": {
                "type": "object",
                "properties": {
                    "task_id": {"type": "integer", "description": "任务 ID"},
                    "done": {"type": "boolean", "description": "是否完成"},
                    "status": {"type": "string", "enum": ["todo", "doing", "blocked", "done"], "description": "任务状态"},
                    "priority": {"type": "string", "enum": ["high", "medium", "low"], "description": "优先级"},
                    "due_date": {"type": "string", "description": "截止日期 YYYY-MM-DD"},
                    "note": {"type": "string", "description": "更新备注"},
                },
                "required": ["task_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_project",
            "description": "创建一个新项目。",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "项目名称"},
                    "description": {"type": "string", "description": "项目说明"},
                    "category": {"type": "string", "description": "分类，默认 工作"},
                    "target_date": {"type": "string", "description": "目标日期 YYYY-MM-DD"},
                    "next_action": {"type": "string", "description": "下一步行动"},
                },
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "add_inbox_item",
            "description": "向收集箱快速添加一条记录。",
            "parameters": {
                "type": "object",
                "properties": {
                    "content": {"type": "string", "description": "收集箱内容"},
                },
                "required": ["content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_note",
            "description": "在内置知识库中创建一篇 Markdown 笔记文档。",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "笔记标题"},
                    "content": {"type": "string", "description": "Markdown 正文"},
                    "tags": {"type": "string", "description": "标签，逗号分隔（可选）"},
                    "project_id": {"type": "integer", "description": "关联项目 ID（可选）"},
                },
                "required": ["title", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "save_file_version",
            "description": "为已绑定项目目录中的某个文件保存独立版本快照（自动递增版本号）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID"},
                    "rel_path": {"type": "string", "description": "文件相对路径"},
                    "version_tag": {"type": "string", "description": "版本号（留空自动递增）"},
                    "note": {"type": "string", "description": "版本说明"},
                },
                "required": ["project_id", "rel_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "open_local_target",
            "description": "用本机应用（访达、VS Code、Cursor、终端、Xcode 或默认应用）打开已绑定的项目目录或其中文件。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID"},
                    "rel_path": {"type": "string", "description": "相对文件路径（留空则打开整个项目目录）"},
                    "app": {"type": "string", "enum": ["finder", "vscode", "cursor", "terminal", "xcode"], "description": "打开目录时的应用"},
                },
                "required": ["project_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "append_memory",
            "description": "当用户明确要求“记住某条偏好/规则/长期背景”时，将其精简追加到 MEMORY.md。",
            "parameters": {
                "type": "object",
                "properties": {
                    "fact": {"type": "string", "description": "要记住的精简要点（一句话）"},
                },
                "required": ["fact"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "delete_workbench_item",
            "description": "【高危·需用户确认】删除工作台中的某条任务、日程、笔记或收集箱记录。",
            "parameters": {
                "type": "object",
                "properties": {
                    "item_type": {"type": "string", "enum": ["todo", "event", "article", "inbox"], "description": "条目类型"},
                    "item_id": {"type": "integer", "description": "条目 ID"},
                },
                "required": ["item_type", "item_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_workspace_file",
            "description": "【高危·需用户确认】在已绑定项目目录或已挂载知识库目录内新建或覆盖一个文本/Markdown 文件。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID（与 mount_id 二选一）"},
                    "mount_id": {"type": "integer", "description": "知识库挂载目录 ID（与 project_id 二选一）"},
                    "rel_path": {"type": "string", "description": "相对文件路径"},
                    "content": {"type": "string", "description": "写入的完整文本内容"},
                },
                "required": ["rel_path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git_commit_or_push",
            "description": "【高危·需用户确认】在已绑定 Git 项目的目录中执行 git commit 或 git push。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID"},
                    "action": {"type": "string", "enum": ["commit", "push"], "description": "commit 或 push"},
                    "message": {"type": "string", "description": "commit 时的提交说明"},
                },
                "required": ["project_id", "action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_shell_command",
            "description": "【高危·需用户确认】在已绑定项目目录或已挂载知识库目录内执行一条受控终端命令（如跑测试、检查状态）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "project_id": {"type": "integer", "description": "项目 ID（与 mount_id 二选一）"},
                    "mount_id": {"type": "integer", "description": "知识库挂载目录 ID（与 project_id 二选一）"},
                    "command": {"type": "string", "description": "要执行的单行终端命令"},
                },
                "required": ["command"],
            },
        },
    },
]


def execute_tool(name: str, args: dict) -> dict:
    args = args if isinstance(args, dict) else {}
    conn = get_db()
    try:
        today = date.today().isoformat()

        if name == "get_today_overview":
            events = [
                dict(r)
                for r in conn.execute(
                    "SELECT id,title,date,start_time,end_time,category,location FROM events WHERE date=? ORDER BY start_time ASC",
                    (today,),
                ).fetchall()
            ]
            todos = [
                dict(r)
                for r in conn.execute(
                    "SELECT id,content,priority,status,due_date,focus_date,project_id FROM todos WHERE done=0 ORDER BY "
                    "CASE WHEN due_date!='' AND due_date<? THEN 0 WHEN focus_date=? THEN 1 WHEN due_date=? THEN 2 ELSE 3 END, "
                    "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END LIMIT 25",
                    (today, today, today),
                ).fetchall()
            ]
            projects = [
                dict(r)
                for r in conn.execute(
                    "SELECT id,name,status,progress,next_action,target_date,local_path FROM projects WHERE status='active' ORDER BY updated_at DESC LIMIT 15"
                ).fetchall()
            ]
            inbox_cnt = conn.execute("SELECT COUNT(*) FROM quick_notes WHERE processed_at IS NULL").fetchone()[0]
            return {
                "today": today,
                "weekday": "周" + "一二三四五六日"[date.today().weekday()],
                "events": events,
                "open_tasks": todos,
                "active_projects": projects,
                "pending_inbox_count": inbox_cnt,
            }

        if name == "list_schedule":
            s_raw = str(args.get("start_date") or "").strip() or today
            s_date = check_date(s_raw)
            e_raw = str(args.get("end_date") or "").strip()
            e_date = check_date(e_raw) if e_raw else (date.fromisoformat(s_date) + timedelta(days=7)).isoformat()
            rows = conn.execute(
                "SELECT id,title,date,start_time,end_time,category,location,note,project_id FROM events WHERE date>=? AND date<=? ORDER BY date ASC, start_time ASC LIMIT 80",
                (s_date, e_date),
            ).fetchall()
            return {"start_date": s_date, "end_date": e_date, "items": [dict(r) for r in rows]}

        if name == "list_tasks":
            only_open = args.get("only_open", True)
            clauses = []
            params = []
            if only_open:
                clauses.append("done=0")
            if args.get("project_id") is not None:
                clauses.append("project_id=?")
                params.append(int(args["project_id"]))
            if args.get("priority") in ("high", "medium", "low"):
                clauses.append("priority=?")
                params.append(args["priority"])
            kw = str(args.get("keyword") or "").strip()
            if kw:
                clauses.append("(content LIKE ? OR note LIKE ?)")
                params.extend([f"%{kw}%", f"%{kw}%"])
            where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
            rows = conn.execute(
                f"SELECT id,content,priority,status,done,due_date,focus_date,project_id,estimate_minutes,note FROM todos{where} ORDER BY done ASC, due_date ASC, id DESC LIMIT 50",
                params,
            ).fetchall()
            return {"items": [dict(r) for r in rows]}

        if name == "list_projects":
            st = str(args.get("status") or "all").strip()
            if st in ("active", "paused", "done"):
                rows = conn.execute("SELECT * FROM projects WHERE status=? ORDER BY updated_at DESC", (st,)).fetchall()
            else:
                rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
            out = []
            for r in rows:
                d = dict(r)
                lp = (d.get("local_path") or "").strip()
                expanded = os.path.realpath(os.path.expanduser(lp)) if lp else ""
                d["local_exists"] = bool(expanded and os.path.isdir(expanded))
                d["is_git"] = bool(d["local_exists"] and os.path.exists(os.path.join(expanded, ".git")))
                pins = conn.execute("SELECT rel_path, label FROM project_files WHERE project_id=?", (d["id"],)).fetchall()
                d["pinned_files"] = [dict(p) for p in pins]
                out.append(d)
            return {"items": out}

        if name == "list_inbox":
            only_pending = args.get("only_pending", True)
            sql = "SELECT id,content,created_at,processed_at,converted_type FROM quick_notes"
            if only_pending:
                sql += " WHERE processed_at IS NULL"
            sql += " ORDER BY id DESC LIMIT 40"
            rows = conn.execute(sql).fetchall()
            return {"items": [dict(r) for r in rows]}

        if name == "search_workbench":
            q = str(args.get("query") or "").strip()
            if not q:
                raise ApiError(400, "搜索关键词不能为空")
            like = f"%{q}%"
            tasks = [dict(r) for r in conn.execute("SELECT id,content,status,due_date,project_id FROM todos WHERE content LIKE ? OR note LIKE ? LIMIT 10", (like, like)).fetchall()]
            projects = [dict(r) for r in conn.execute("SELECT id,name,description,local_path FROM projects WHERE name LIKE ? OR description LIKE ? LIMIT 8", (like, like)).fetchall()]
            events = [dict(r) for r in conn.execute("SELECT id,title,date,start_time FROM events WHERE title LIKE ? OR note LIKE ? LIMIT 10", (like, like)).fetchall()]
            notes = [dict(r) for r in conn.execute("SELECT id,title,substr(content,1,240) AS excerpt,tags FROM articles WHERE title LIKE ? OR content LIKE ? LIMIT 8", (like, like)).fetchall()]
            mounts = [dict(r) for r in conn.execute("SELECT id,name,root_path FROM kb_mounts ORDER BY sort_order ASC, id ASC").fetchall()]
            kb_hits = []
            q_low = q.lower()
            for m in mounts:
                root = os.path.realpath(os.path.expanduser(m["root_path"]))
                if not os.path.isdir(root):
                    continue
                for cur, dirs, files in os.walk(root):
                    dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("node_modules", ".venv", "__pycache__")]
                    for fn in files:
                        if fn.startswith("."):
                            continue
                        ext = os.path.splitext(fn)[1].lower()
                        if ext not in TEXT_EXTS:
                            continue
                        full = os.path.join(cur, fn)
                        rel = os.path.relpath(full, root).replace("\\", "/")
                        matched = q_low in fn.lower()
                        snippet = ""
                        try:
                            if os.path.getsize(full) <= 512 * 1024:
                                with open(full, "r", encoding="utf-8", errors="replace") as fh:
                                    txt = fh.read()
                                idx = txt.lower().find(q_low)
                                if idx != -1:
                                    matched = True
                                    snippet = txt[max(0, idx - 60): idx + 140].replace("\n", " ")
                        except OSError:
                            continue
                        if matched:
                            kb_hits.append({"mount_id": m["id"], "mount_name": m["name"], "rel_path": rel, "snippet": snippet})
                            if len(kb_hits) >= 10:
                                break
                    if len(kb_hits) >= 10:
                        break
            return {"query": q, "tasks": tasks, "projects": projects, "events": events, "notes": notes, "local_kb_hits": kb_hits}

        if name == "list_workspace_files":
            root, label = _resolve_workspace_root(conn, args.get("project_id"), args.get("mount_id"))
            target, norm_rel = _safe_join(root, str(args.get("rel_path") or ""))
            if not os.path.isdir(target):
                raise ApiError(404, "目标子目录不存在")
            dirs, files = [], []
            for entry in os.scandir(target):
                if entry.name.startswith("."):
                    continue
                rel = f"{norm_rel}/{entry.name}" if norm_rel else entry.name
                if entry.is_dir():
                    dirs.append(rel)
                elif entry.is_file():
                    files.append({"rel_path": rel, "size": entry.stat().st_size})
            dirs.sort()
            files.sort(key=lambda x: x["rel_path"].lower())
            return {"workspace": label, "rel_path": norm_rel, "dirs": dirs[:60], "files": files[:80]}

        if name == "read_workspace_file":
            root, label = _resolve_workspace_root(conn, args.get("project_id"), args.get("mount_id"))
            target, norm_rel = _safe_join(root, str(args.get("rel_path") or ""))
            if not os.path.isfile(target):
                raise ApiError(404, f"文件不存在：{norm_rel}")
            if os.path.getsize(target) > 2 * 1024 * 1024:
                raise ApiError(400, "文件超过 2MB，无法直接读取全文")
            with open(target, "r", encoding="utf-8", errors="replace") as fh:
                content = fh.read()
            return {"workspace": label, "rel_path": norm_rel, "content": content[:12000], "truncated": len(content) > 12000}

        if name == "git_status_and_diff":
            pid = int(args["project_id"])
            proj, root = _project_root(conn, pid)
            if not os.path.exists(os.path.join(root, ".git")):
                return {"project": proj["name"], "is_git": False}
            br = _run_git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
            st = _run_git(root, ["status", "--short"])
            lg = _run_git(root, ["log", "-n", "8", "--pretty=format:%h %ad %s", "--date=short"])
            res = {
                "project": proj["name"],
                "is_git": True,
                "branch": (br.stdout or "main").strip(),
                "status_short": (st.stdout or "").strip(),
                "recent_commits": (lg.stdout or "").strip().splitlines(),
            }
            if args.get("include_diff", True):
                df = _run_git(root, ["diff", "--stat", "HEAD"])
                patch = _run_git(root, ["diff", "--no-color", "HEAD"])
                res["diff_stat"] = (df.stdout or "").strip()
                res["diff_excerpt"] = (patch.stdout or "")[:5000]
            return res

        if name == "read_skill":
            return read_skill_content(str(args.get("name") or ""))

        if name == "create_schedule":
            title = str(args.get("title") or "").strip()[:120]
            if not title:
                raise ApiError(400, "日程标题不能为空")
            ev_date = check_date(str(args.get("date") or today))
            st = check_time(str(args.get("start_time") or ""), "开始时间") if args.get("start_time") else ""
            et = check_time(str(args.get("end_time") or ""), "结束时间") if args.get("end_time") else ""
            if et and (not st or et <= st):
                et = ""
            cat = args.get("category") if args.get("category") in ("work", "meeting", "personal", "study", "other") else "work"
            loc = str(args.get("location") or "").strip()[:120]
            note = str(args.get("note") or "").strip()[:1000]
            pid = int(args["project_id"]) if args.get("project_id") is not None else None
            if pid is not None and not conn.execute("SELECT id FROM projects WHERE id=?", (pid,)).fetchone():
                pid = None
            now = now_iso()
            cur = conn.execute(
                "INSERT INTO events (title,date,start_time,end_time,category,location,note,created_at,updated_at,project_id) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (title, ev_date, st, et, cat, loc, note, now, now, pid),
            )
            conn.commit()
            return {"ok": True, "id": cur.lastrowid, "title": title, "date": ev_date, "start_time": st, "end_time": et}

        if name == "create_task":
            content = str(args.get("content") or "").strip()[:300]
            if not content:
                raise ApiError(400, "任务内容不能为空")
            pri = args.get("priority") if args.get("priority") in ("high", "medium", "low") else "medium"
            due = check_date(str(args.get("due_date") or "")) if args.get("due_date") else ""
            focus_date = today if args.get("focus_today") else ""
            pid = int(args["project_id"]) if args.get("project_id") is not None else None
            if pid is not None and not conn.execute("SELECT id FROM projects WHERE id=?", (pid,)).fetchone():
                pid = None
            try:
                est = max(0, min(480, int(args.get("estimate_minutes") or 25)))
            except (TypeError, ValueError):
                est = 25
            note = str(args.get("note") or "").strip()[:4000]
            now = now_iso()
            cur = conn.execute(
                "INSERT INTO todos (content,priority,due_date,done,created_at,project_id,status,note,estimate_minutes,focus_date,updated_at) VALUES (?,?,?,0,?,?,'todo',?,?,?,?)",
                (content, pri, due, now, pid, note, est, focus_date, now),
            )
            conn.commit()
            return {"ok": True, "id": cur.lastrowid, "content": content, "priority": pri, "due_date": due, "project_id": pid}

        if name == "update_task":
            tid = int(args["task_id"])
            row = dict(row_of(conn, "todos", tid, "任务"))
            status = args.get("status") if args.get("status") in ("todo", "doing", "blocked", "done") else row["status"]
            done = row["done"]
            if "done" in args:
                done = 1 if args["done"] else 0
                status = "done" if done else ("todo" if status == "done" else status)
            elif status == "done":
                done = 1
            elif "status" in args:
                done = 0
            pri = args.get("priority") if args.get("priority") in ("high", "medium", "low") else row["priority"]
            due = check_date(str(args["due_date"])) if args.get("due_date") else row["due_date"]
            note = str(args["note"])[:4000] if "note" in args else row["note"]
            now = now_iso()
            comp = now if done and not row["completed_at"] else (None if not done else row["completed_at"])
            conn.execute(
                "UPDATE todos SET done=?,status=?,priority=?,due_date=?,note=?,completed_at=?,updated_at=? WHERE id=?",
                (done, status, pri, due, note, comp, now, tid),
            )
            conn.commit()
            return {"ok": True, "id": tid, "content": row["content"], "status": status, "done": bool(done)}

        if name == "create_project":
            pname = str(args.get("name") or "").strip()[:120]
            if not pname:
                raise ApiError(400, "项目名称不能为空")
            desc = str(args.get("description") or "").strip()[:4000]
            cat = str(args.get("category") or "工作").strip()[:30]
            due = check_date(str(args.get("target_date") or "")) if args.get("target_date") else ""
            nxt = str(args.get("next_action") or "").strip()[:500]
            now = now_iso()
            cur = conn.execute(
                "INSERT INTO projects (name,description,category,color,status,target_date,progress,next_action,created_at,updated_at) VALUES (?,?,?,'#2d725f','active',?,0,?,?,?)",
                (pname, desc, cat, due, nxt, now, now),
            )
            conn.commit()
            return {"ok": True, "id": cur.lastrowid, "name": pname}

        if name == "add_inbox_item":
            content = str(args.get("content") or "").strip()[:2000]
            if not content:
                raise ApiError(400, "收集箱内容不能为空")
            cur = conn.execute("INSERT INTO quick_notes (content, created_at) VALUES (?,?)", (content, now_iso()))
            conn.commit()
            return {"ok": True, "id": cur.lastrowid, "content": content}

        if name == "create_note":
            title = str(args.get("title") or "").strip()[:160]
            content = str(args.get("content") or "").strip()
            if not title:
                raise ApiError(400, "笔记标题不能为空")
            tags = str(args.get("tags") or "Claw").strip()[:120]
            pid = int(args["project_id"]) if args.get("project_id") is not None else None
            if pid is not None and not conn.execute("SELECT id FROM projects WHERE id=?", (pid,)).fetchone():
                pid = None
            now = now_iso()
            cur = conn.execute(
                "INSERT INTO articles (title,content,tags,pinned,created_at,updated_at,project_id) VALUES (?,?,?,0,?,?,?)",
                (title, content, tags, now, now, pid),
            )
            conn.commit()
            return {"ok": True, "id": cur.lastrowid, "title": title}

        if name == "save_file_version":
            pid = int(args["project_id"])
            _, root = _project_root(conn, pid)
            item = _create_file_snapshot(
                conn, pid, root, str(args.get("rel_path") or ""), str(args.get("version_tag") or ""), str(args.get("note") or "")
            )
            return {"ok": True, "version_tag": item["version_tag"], "rel_path": item["rel_path"], "id": item["id"]}

        if name == "open_local_target":
            pid = int(args["project_id"])
            proj, root = _project_root(conn, pid)
            rel = str(args.get("rel_path") or "").strip()
            if rel:
                target, norm_rel = _safe_join(root, rel)
                if not os.path.exists(target):
                    raise ApiError(404, f"文件不存在：{norm_rel}")
                _open_native(target, reveal=False)
                return {"ok": True, "opened": norm_rel}
            app_key = str(args.get("app") or proj.get("preferred_app") or "finder")
            opened_by = _open_in_app(root, app_key)
            return {"ok": True, "opened_by": opened_by, "path": root}

        if name == "append_memory":
            fact = str(args.get("fact") or "").strip()
            if not fact:
                raise ApiError(400, "记忆内容不能为空")
            cur_text = read_memory_text(max_chars=20000)
            line = f"- [{today}] {fact}"
            write_memory_text(cur_text.rstrip() + "\n" + line)
            return {"ok": True, "appended": line}

        # ==================== L2 High-Risk Tools ====================
        if name == "delete_workbench_item":
            item_type = str(args.get("item_type") or "")
            item_id = int(args["item_id"])
            table_map = {"todo": "todos", "event": "events", "article": "articles", "inbox": "quick_notes"}
            if item_type not in table_map:
                raise ApiError(400, f"不支持删除类型：{item_type}")
            table = table_map[item_type]
            row_of(conn, table, item_id, item_type)
            conn.execute(f"DELETE FROM {table} WHERE id=?", (item_id,))
            conn.commit()
            return {"ok": True, "deleted": f"{item_type}#{item_id}"}

        if name == "write_workspace_file":
            root, label = _resolve_workspace_root(conn, args.get("project_id"), args.get("mount_id"))
            rel = str(args.get("rel_path") or "").strip()
            if not rel:
                raise ApiError(400, "缺少目标文件路径")
            target, norm_rel = _safe_join(root, rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            content = str(args.get("content") or "")
            with open(target, "w", encoding="utf-8") as fh:
                fh.write(content)
            return {"ok": True, "workspace": label, "rel_path": norm_rel, "bytes": len(content.encode("utf-8"))}

        if name == "git_commit_or_push":
            pid = int(args["project_id"])
            action = str(args.get("action") or "commit").lower()
            _, root = _project_root(conn, pid)
            if not os.path.exists(os.path.join(root, ".git")):
                raise ApiError(400, "该项目目录不是 Git 仓库")
            if action == "commit":
                msg = str(args.get("message") or "").strip()
                if not msg:
                    raise ApiError(400, "commit 需要提供提交说明 message")
                add_p = _run_git(root, ["add", "-A"])
                if add_p.returncode != 0:
                    raise ApiError(500, add_p.stderr.strip() or "git add 失败")
                cm_p = _run_git(root, ["commit", "-m", msg])
                if cm_p.returncode != 0:
                    raise ApiError(400, (cm_p.stderr or cm_p.stdout or "git commit 失败").strip()[:300])
                return {"ok": True, "action": "commit", "output": (cm_p.stdout or "").strip()[:400]}
            if action == "push":
                ps_p = _run_git(root, ["push"], timeout=45)
                if ps_p.returncode != 0:
                    raise ApiError(500, (ps_p.stderr or ps_p.stdout or "git push 失败").strip()[:300])
                return {"ok": True, "action": "push", "output": (ps_p.stdout or ps_p.stderr or "推送成功").strip()[:400]}
            raise ApiError(400, "action 仅支持 commit 或 push")

        if name == "run_shell_command":
            cmd = str(args.get("command") or "").strip()
            if not cmd:
                raise ApiError(400, "命令不能为空")
            root, label = _resolve_workspace_root(conn, args.get("project_id"), args.get("mount_id"))
            proc = subprocess.run(
                cmd,
                shell=True,
                cwd=root,
                capture_output=True,
                text=True,
                timeout=20,
            )
            return {
                "ok": proc.returncode == 0,
                "workspace": label,
                "exit_code": proc.returncode,
                "stdout": (proc.stdout or "")[:4000],
                "stderr": (proc.stderr or "")[:2000],
            }

        raise ApiError(400, f"未知工具：{name}")
    finally:
        conn.close()
