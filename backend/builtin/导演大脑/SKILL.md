---
name: 导演大脑
description: DirectorSKILL 导演方法集：分镜、走位、景别、焦段、连贯性、声音与提示词细则，可用于短剧四个文字步骤。
metadata:
  version: "2.1.0"
  author: 影策
  owner: yingce-system
  skillId: "cinematic-director-kit"
  tag: drama
  sortWeight: 999
  source: 3
---

# 导演大脑（Cinematic Director）

本技能包收录 DirectorSKILL v2.1.0 的导演方法，供影策短剧制作台、小影和自定义指令把剧本或小说拆成可执行的镜头。正文为通用导演方法，不依赖宿主工具；按当前工序读取以下手册即可。

## 按工序取用

| 工序 | 读什么 | 用它的什么 |
| --- | --- | --- |
| 分集规划 | `assets/beat-sheet-template.md`、`references/production-workflow.md` | 节拍是压力变化；每集结尾落在原文支持的变化、结果或未决问题上。 |
| 资产提取 | `references/continuity-bible.md`、`references/lighting-and-color.md`、`references/genre-playbooks.md` | 连戏锚点、光位方向、年代锁定；人物、场景、道具各写可复用的不变量。 |
| 分镜拆分 | `assets/shot-plan-template.md`、`references/cinematic-language.md`、`references/blocking-and-staging.md`、`references/production-workflow.md` | 先走位后机位；每个镜头必须能说出观众此刻多懂了什么；景别、焦段、视角、运镜、起止状态、光位、轴线、风险一格格写清。 |
| 视频提示词 | `assets/video-prompt-template.md`、`references/prompt-lexicon.md` | 一个主动作 + 一种摄影机行为 + 一种环境反应；动作必须有结束状态；不变量逐字复用；负面词只列本镜真实风险。 |

## 硬规则

1. 镜头是叙事决策：说不出「观众此刻比一秒前多懂了什么」的镜头删掉。
2. 走位先于构图：先决定身体在空间里怎么动，再放摄影机。
3. 一个镜头只有一个主导运镜和一个主动作，动作必须有起态和终态。
4. 写可见行为，不写情绪词。
5. 连贯性是设计出来的：身份、服装、光源方向、画面方向、年代锚点在每镜提示词里逐字重复。
6. 关键帧是控制点：先改静帧，再花视频生成。
7. 接戏几何：相邻两镜要么景别跨两级且轴线不变，要么一级加 30° 以上角度变化。

## 与影策的边界

这里只给导演方法；输出字段、枚举、时长与预算以影策该步骤的系统契约为准。`references/`、`assets/` 中的英文模板是对照范例，字段翻译成影策该步骤的 JSON 字段，不要求在输出中出现英文原文。

## 来源与许可

- 来源：`wuwangzhang1216/DirectorSKILL` v2.1.0（MIT）。
- 版权与许可见包内 LICENSE 与 LICENSE-DirectorSKILL.txt。
- 本包只收录文字方法，不包含上游脚本与评测文件；`references/director_styles/` 收录 20 位导演风格模块及比较示例，按需读取其中一份。
