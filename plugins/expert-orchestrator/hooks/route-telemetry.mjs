#!/usr/bin/env node
// PostToolUse 埋点：Agent 派发边界只读落盘路由样本（.expert-routing/samples.jsonl）。
// 汇总面见仓库 scripts/routing-metrics.mjs。库=hooks/route-telemetry-lib.mjs
// （vendor 自上游 lib/route-telemetry.js，env 名改 ZCODE_EXPERT_ROUTE_TELEMETRY）。
//
// 如实边界：PostToolUse 缝拿不到宿主 usage/stopReason/model/时长——相应字段照上游
// 形状占位（usage:null、stopReason:null、model:''、durationMs:null），样本形状稳定；
// ok=true（PostToolUse 仅在工具成功完成后触发；失败走 PostToolUseFailure，本 hook 不挂）。
// 开关与 fail-open：env ZCODE_EXPERT_ROUTE_TELEMETRY='0'/'' 关闭；任何异常 exit 0 静默。
//
// 编排提示面（评审 2026-11-14 A5/A8；同缝复用 stdin JSON 解析与 cwd 定位）：
// 非阻断、fail-open（任何异常静默）、恒 exit 0；两提示各带独立开关，与遥测开关互不联动。
// - A5 auto-claim 漏执行检测：解析任务书显式任务 id（口径照 SKILL.md §3 auto-claim 段：
//   T<数字> 独立 token、cwd 下唯一 .expert-taskboards/*.json 板内真实存在、去重 ≤8 个；
//   命令引述（claim/done/progress/show/deps + T<数字>）与路径形态（前邻 / . -）不解析），
//   被引用任务仍 status=ready 且无 owner → stderr 提示一行。开关 ZCODE_EXPERT_AUTOCLAIM_HINT='0'/''。
// - A8 经验池漏注入检测：专家名=内置通道取 subagent_type slug（剥 expert-orchestrator:
//   前缀）、fallback 通道取任务书 origin-chain 标记最后一个 {"n":…}（与 guard 同口径）；
//   <cwd>/.expert-lessons/<专家名>.md 存在且任务书无「【经验提示｜来自」块 → stderr 提示
//   一行。开关 ZCODE_EXPERT_LESSON_HINT='0'/''。
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildSample, appendSample, telemetryEnabled } from './route-telemetry-lib.mjs';

const AGENT_PREFIX = 'expert-orchestrator:';

// —— A5/A8 提示面共用小工具（与 origin-chain-guard.mjs 口径一致；各自内联保持 hook 文件自足）——

/** env 提示开关：未设置/其他值=开（缺省开启），'0'/''=关（ZCODE_EXPERT_* 家族惯例）。 */
export function hintEnabled(flag) {
  if (flag === undefined) return true;
  const s = String(flag).trim();
  return !(s === '' || s === '0');
}

/** fallback 通道取名：任务书 origin-chain 标记（取最后一个，同 guard parseChain 口径）
 *  中最后一个 {"n":…} 的 n；无标记/不可解析/形状异常=空串。 */
const CHAIN_RE = /<!--\s*origin-chain:\s*(\[[\s\S]*?\])\s*-->/g;
export function expertFromChain(text) {
  if (typeof text !== 'string' || !text) return '';
  let m = null;
  CHAIN_RE.lastIndex = 0;
  while (true) {
    const hit = CHAIN_RE.exec(text);
    if (!hit) break;
    m = hit;
  }
  if (!m) return '';
  try {
    const arr = JSON.parse(m[1]);
    const last = Array.isArray(arr) ? arr[arr.length - 1] : null;
    return last && typeof last === 'object' && typeof last.n === 'string' ? last.n : '';
  } catch {
    return '';
  }
}

/** 专家名口径（A8；guard A7 同款）：内置通道（expert-orchestrator:<slug>）取 slug，
 *  否则（general-purpose fallback 通道）取 origin-chain 链名。 */
export function resolveExpertName(ti, prompt) {
  const st = ti && typeof ti === 'object' && typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
  if (st.startsWith(AGENT_PREFIX)) return st.slice(AGENT_PREFIX.length);
  return expertFromChain(prompt);
}

/** cwd 下唯一 .expert-taskboards/*.json 板的 tasks 表；缺失/非唯一/损坏 → null（宁漏勿错）。 */
export function readSoleBoardTasks(cwd) {
  let files;
  try {
    files = readdirSync(join(cwd, '.expert-taskboards')).filter((f) => f.endsWith('.json'));
  } catch {
    return null;
  }
  if (files.length !== 1) return null;
  try {
    const data = JSON.parse(readFileSync(join(cwd, '.expert-taskboards', files[0]), 'utf-8'));
    const tasks = data && typeof data === 'object' ? data.tasks : null;
    return tasks && typeof tasks === 'object' ? tasks : null;
  } catch {
    return null;
  }
}

// A5 任务 id 解析（SKILL.md §3 auto-claim 口径）：T<数字> 独立 token——前邻字母数字
// 下划线或 / . -（粘连与路径形态）不算；命令引述（claim/done/progress/show/deps 后紧随）
// 不算；右邻数字不拆（T33 只匹配 T33）。去重保序，上限 8（超出取前 8）。
const TASK_ID_RE = /(?<![A-Za-z0-9_\/.\-])T(\d+)(?!\d)/g;
const CMD_QUOTE_RE = /(?:^|\s)(?:claim|done|progress|show|deps)[ \t]*$/;
export function parseTaskIds(text) {
  if (typeof text !== 'string' || !text) return [];
  const seen = new Set();
  TASK_ID_RE.lastIndex = 0;
  let m;
  while ((m = TASK_ID_RE.exec(text)) !== null) {
    if (seen.size >= 8) break; // 上限 8：超出取前 8（宁漏勿错）
    const before = text.slice(Math.max(0, m.index - 32), m.index);
    if (!CMD_QUOTE_RE.test(before)) seen.add(`T${m[1]}`);
  }
  return [...seen];
}

/** A5+A8 提示行（纯产出，导出供自测；main 逐行 stderr，任何异常由 main fail-open 吞掉）。 */
export function orchestrationHints({ cwd, ti, prompt }) {
  const lines = [];
  // A5 auto-claim 漏执行：被引用任务仍 ready 且无 owner
  if (hintEnabled(process.env.ZCODE_EXPERT_AUTOCLAIM_HINT)) {
    const tasks = readSoleBoardTasks(cwd);
    if (tasks) {
      for (const id of parseTaskIds(prompt)) {
        const t = tasks[id];
        if (t && typeof t === 'object' && t.status === 'ready' && !t.owner) {
          lines.push(`【编排提示】auto-claim 漏执行：${id} 仍 ready 无 owner；非阻断`);
        }
      }
    }
  }
  // A8 经验池漏注入：专家经验池文件在位而任务书无经验提示块
  if (hintEnabled(process.env.ZCODE_EXPERT_LESSON_HINT)) {
    const name = resolveExpertName(ti, prompt);
    if (name && !name.includes('/') && !name.includes('\\')
      && !prompt.includes('【经验提示｜来自')
      && existsSync(join(cwd, '.expert-lessons', `${name}.md`))) {
      lines.push(`【编排提示】经验池漏注入：${name}（.expert-lessons/${name}.md 在位而任务书无「经验提示」块）；非阻断`);
    }
  }
  return lines;
}

async function main() {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf-8');
  } catch {
    process.exit(0);
  }
  let input = null;
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0);
  }
  const ti = input?.tool_input ?? input?.input ?? null;
  if (!ti || typeof ti !== 'object') process.exit(0);
  // 专家名：subagent_type 带插件命名空间（expert-orchestrator:<slug>）时剥前缀；
  // general-purpose fallback 派发原样记录（host 语义：编排者经通用通道派文件层专家）。
  let expert = typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
  if (expert.startsWith(AGENT_PREFIX)) expert = expert.slice(AGENT_PREFIX.length);
  const taskText = typeof ti.prompt === 'string' ? ti.prompt : '';
  const cwd = process.env.ZCODE_PROJECT_DIR || process.cwd();
  // 编排提示面（A5/A8）：独立开关（不随遥测开关旁路）；fail-open 静默、恒不阻断。
  try {
    for (const line of orchestrationHints({ cwd, ti, prompt: taskText })) {
      console.error(`[zcode-expert-orchestrator] ${line}`);
    }
  } catch { /* 提示面任何异常静默（绝不阻塞派发主流程） */ }
  // 遥测开关（沿用既有语义：'0'/'' 关闭，仅旁路落盘面）。
  if (!telemetryEnabled()) process.exit(0);
  // 回包：防御性取 tool_response（string 或 {output…}）；取不到=0 字。
  const tr = input?.tool_response ?? input?.toolResponse ?? null;
  let answerText = '';
  if (typeof tr === 'string') answerText = tr;
  else if (tr && typeof tr === 'object' && typeof tr.output === 'string') answerText = tr.output;
  // estTokens：与上游 cost.js 同款字符启发式（CJK 0.75/other 0.25）。
  const estTokens = Math.round([...taskText].length * 0.75 + [...answerText].length * 0.25);
  const sample = buildSample({ expert, ok: true, taskText, answerText, estTokens });
  const r = appendSample(cwd, sample);
  if (!r.ok) console.error(`[zcode-expert-orchestrator] 路由遥测落盘失败（不阻塞）：${r.reason}`);
  process.exit(0);
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) await main();
