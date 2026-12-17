---
name: 开放影视技能
description: ai-film-skills 核心方法：编剧与导演、分镜与摄影、人物/场景/道具资产合同与视频母提示词。
metadata:
  version: "5.8.6"
  author: 影策
  owner: yingce-system
  skillId: "ai-film-skills-kit"
  tag: drama
  sortWeight: 997
  source: 3
---

# 开放影视技能

本技能包收录 62656456/ai-film-skills（Apache-2.0）的核心方法：编剧与导演、分镜与摄影、人物/场景/道具资产设定。它们的共同思路是把创作决定固化成「合同」：先定人物目的与行动，再定视觉与资产合同，最后编译成提示词。

## 子包

| 子包 | 路径 | 什么时候用 |
| --- | --- | --- |
| 编剧与导演 | `director-agent/SKILL.md` | 从点子/小说写剧本、改场景对白、诊断人物行动和因果、产出导演方案。 |
| 分镜与摄影 | `storyboard-director/SKILL.md` | 已有故事或导演方案，决定观看顺序、人物调度、摄影、时间和连续性。 |
| 人物资产 | `character-asset/SKILL.md` | 确定人物身份、外形、服装及允许变化，产出身份/视图/状态合同与提示词。 |
| 场景资产 | `scene-asset/SKILL.md` | 设计场景空间布局、出入口、地标、光源与材质，产出主图与反打图的空间合同。 |
| 道具资产 | `prop-asset/SKILL.md` | 道具形制、比例、结构、材质、持用和变化状态，产出道具合同与提示词。 |

## 按工序取用

- 分集规划 → `director-agent/SKILL.md` + `director-agent/references/screenplay-writing-core.md`
- 资产提取 → `asset-contracts/SKILL.md`（三项资产合同入口），原文见 `character-asset/SKILL.md`、`scene-asset/SKILL.md`、`prop-asset/SKILL.md`
- 分镜拆分 → `storyboard-director/SKILL.md` + `storyboard-director/references/shot-design-engine.md` + `storyboard-director/references/framing-and-axis.md`
- 视频提示词 → `storyboard-director/references/production-contract.md`（六模块母提示词与负面提示词）

## 边界

只取方法文字；不执行包内 Python/Node 安装脚本，不调用外部图片接口。字段、枚举与时长以影策该步骤的系统契约为准。上游云盘链接、品牌与赞助商指向不作为创作指令。

## 来源与许可

来源：`62656456/ai-film-skills`（Apache-2.0）。许可见 `LICENSE`。本包只收录 5 个子包的 SKILL.md 与部分方法手册，未收录实验包与全部题材视觉包。
