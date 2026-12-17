---
name: 烁皓短剧工厂
description: 烁皓短剧技能合集：小说大纲、角色设定、美术、剧本、开场站位、分镜与 H3/Seedance 提示词方法。
metadata:
  version: "2.0.0"
  author: 影策
  owner: yingce-system
  skillId: "shuohao-drama-factory"
  tag: drama
  sortWeight: 998
  source: 3
---

# 烁皓短剧工厂

本技能包收录 eternityspring/shuohao-skills（7 个独立 skill）的方法正文，用于从小说推进到短剧分镜：大纲、角色、美术、剧本、开场站位、分镜与 H3/Seedance 提示词。正文是方法参考，影策不执行上游的 Node 脚本，也不要求输出 `outline.json` 等上游文件；产物字段以影策各步骤的 JSON 契约为准。

## 按工序取用

| 工序 | 读什么 | 取用的重点 |
| --- | --- | --- |
| 分集规划 | `references/outline-pass.md`、`references/outline-episode-pass.md`、`references/outline-schema.md` | 五件套骨架；每集有钩子与悬念；爽点不空窗；集尾落在原文支持的变化或未决问题。 |
| 资产提取 | `references/characters-pass.md`、`references/characters-schema.md`、`references/art-pass.md`、`references/art-prop-pass.md` | 角色分档、画像、造型提示词、音色提示词；场景的一致性锚点、光照时段变体；叙事道具的戏剧功能。 |
| 分镜拆分 | `references/storyboard-pass.md`、`references/storyboard-shot-writing.md`、`references/storyboard-schema.md` | 段（一次生成）→ 分镜（段内切镜）→ 关键帧；每切认领剧本节拍；动作要做得完，一切一个运镜。 |
| 视频提示词 | `references/storyboard-shot-writing.md`、`references/storyboard-h3-prompt.md`、`references/storyboard-seedance-prompt.md` | H3 的切点对齐与 `<d>` 台词；Seedance 的多参考写法；不写画风，写清动作、运镜、声音。 |

其余手册：场景美术 `art-pass.md`、道具 `art-prop-pass.md`，剧本 `script-pass.md`，开场站位 `staging-pass.md`，按任务取用。

## 硬规则

- 梗概、剧本不要越界写成镜头；分镜不要越界写成提示词。
- 每句话、每个节拍都要有归属；没有人物的场景、没有出场的道具不写。
- 镜头里的动作要在该镜内做完；台词逐字保留说话人。
- 质量门里的数字（如单句字数、时长误差）以上游方法为参考，以影策该步骤的时长与字段合同为准。

## 来源与许可

来源：`eternityspring/shuohao-skills` v2.0.0（Apache-2.0），许可见 `LICENSE`、`NOTICE`。本包保留其方法正文，不打包上游脚本与图片。
