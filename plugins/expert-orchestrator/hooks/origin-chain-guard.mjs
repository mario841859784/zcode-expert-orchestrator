#!/usr/bin/env node
// PreToolUse 兜底执法：Agent 派发前解析任务书（prompt）携带的 origin-chain 标记，
// 链上出现重复 (专家名, cwd) 对即拒绝派发（A→B→A 环路）。协议主执法面在编排者
// （SKILL.md §3/§5），本 hook 是兜底——协议层是纪律，hook 层是执法。
//
// 语义（沿上游 dsh-expert-orchestrator origin-chain）：
// - 标记形如 `<!-- origin-chain: [{"n":"<专家名>","c":"<cwd>"},…] -->`，取**最后一个**
//   标记（任务书只应携带一行；异常多行时以末行为准）；
// - 深度由链长推导，不信任任何计数字段；
// - 开关：env ZCODE_EXPERT_ORIGIN_CHAIN='0'/'' 整体关闭（直接放行）；
// - fail-open：stdin 非 JSON、无标记、链解析失败、字段形状异常 → 一律放行
//   （兜底面绝不阻塞正常派发；只对确定性重复对 deny）。
//
// 输出契约：通过=exit 0 无输出；拒绝=stderr 报错（含完整链路）+ exit 2
// （ZCode PreToolUse 约定：exit 2 = deny）。
//
// 另挂 A7 共享工作树写互斥检查（评审 2026-11-14；置于既有 origin-chain deny 之后，
// 独立开关）：任务书无「只读」字样 → 视为写型派发；cwd 下唯一 .expert-taskboards/*.json
// 板存在 running 条目且 owner ≠ 本次专家名（取名口径同 route-telemetry.mjs A8：内置通道
// 取 subagent_type slug、fallback 通道取 origin-chain 标记最后一个 {"n":…}）→ stderr 警告
// 一行。开关：ZCODE_EXPERT_WRITE_MUTEX 缺省 warn（恒 exit 0）；'deny' 升级为 deny
// （exit 2，与既有 origin-chain deny 同语义）；'0'/'' 关闭。fail-open：板缺失/非唯一/
// 损坏、专家名不可得、任何异常 → 静默放行（本检查只提示不执法，绝不阻塞正常派发）。
// 注：本检查位于 disabled() 之后——ZCODE_EXPERT_ORIGIN_CHAIN='0' 整体关 hook 时随旁路；
// 仅关写互斥用 ZCODE_EXPERT_WRITE_MUTEX='0'。
//
// 另挂派发通道提示（2026-12-18；非阻断、fail-open、恒 exit 0）：Agent 工具调用漏传
// subagent_type（或传值不符）时内置 11 位专家会落入 general-purpose 裸跑。本检查在内置名
// 命中且 subagent_type !== 'expert-orchestrator:<name>' 时，先看文件层同名覆盖文件是否在位
// （<cwd>/.zcode/experts/<name>.md 或 ~/.zcode/expert-orchestrator/experts/<name>.md，存在则
// general-purpose fallback 合法、不提示），不存在才 stderr 提示一行。开关
// ZCODE_EXPERT_DISPATCH_HINT='0'/'' 关闭（缺省开启）。位于 disabled() 之后、A7 写互斥之后，
// 不改变既有 origin-chain deny / A7 行为与输出。
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const MARKER_RE = /<!--\s*origin-chain:\s*(\[[\s\S]*?\])\s*-->/g;

/** 从任务书文本提取最后一个 origin-chain 标记并解析链（导出供自测）。
 *  返回 { pairs: [{n, c}], chain: string } | null（无标记/不可解析 = null）。 */
export function parseChain(text) {
  if (typeof text !== 'string' || !text) return null;
  let m = null;
  MARKER_RE.lastIndex = 0;
  while (true) {
    const hit = MARKER_RE.exec(text);
    if (!hit) break;
    m = hit;
  }
  if (!m) return null;
  let arr;
  try {
    arr = JSON.parse(m[1]);
  } catch {
    return null;
  }
  if (!Array.isArray(arr)) return null;
  const pairs = [];
  for (const p of arr) {
    if (!p || typeof p !== 'object') return null;
    if (typeof p.n !== 'string' || typeof p.c !== 'string') return null;
    pairs.push({ n: p.n, c: p.c });
  }
  return { pairs, chain: m[0] };
}

/** 链上首个重复 (n, c) 对（导出供自测）；无重复返回 null。 */
export function findDuplicatePair(pairs) {
  const seen = new Set();
  for (const p of pairs) {
    const key = JSON.stringify([p.n, p.c]);
    if (seen.has(key)) return { n: p.n, c: p.c, key };
    seen.add(key);
  }
  return null;
}

function disabled(env = process.env) {
  const flag = env.ZCODE_EXPERT_ORIGIN_CHAIN;
  if (flag === undefined) return false;
  const s = String(flag).trim();
  return s === '' || s === '0';
}

// —— A7 写互斥检查（导出供自测）——

/** A7 专家名口径（同 route-telemetry.mjs A8）：内置通道（expert-orchestrator:<slug>）
 *  取 slug，否则（general-purpose fallback 通道）取链末 (n)。取名不可得=空串。 */
export function resolveExpertName(ti, chain) {
  const PREFIX = 'expert-orchestrator:';
  const st = ti && typeof ti === 'object' && typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
  if (st.startsWith(PREFIX)) return st.slice(PREFIX.length);
  const last = chain && Array.isArray(chain.pairs) ? chain.pairs[chain.pairs.length - 1] : null;
  return last && typeof last.n === 'string' ? last.n : '';
}

/** A7 模式：'0'/''=off；'deny'=deny（exit 2）；未设置/其他值=warn（缺省，恒 exit 0）。 */
export function writeMutexMode(env = process.env) {
  const flag = env.ZCODE_EXPERT_WRITE_MUTEX;
  if (flag === undefined) return 'warn';
  const s = String(flag).trim();
  if (s === '' || s === '0') return 'off';
  return s === 'deny' ? 'deny' : 'warn';
}

/** cwd 下唯一 .expert-taskboards/*.json 板的 tasks 表；缺失/非唯一/损坏 → null（宁漏勿错）。 */
function readSoleBoardTasks(cwd) {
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

/** A7 写互斥检查：任务书无「只读」=写型派发，板上已有异名 running 任务 → stderr 警告
 *  一行（warn）或 deny（exit 2）。任何分支都不阻塞正常派发（deny 模式除外）。 */
export function checkWriteMutex(ti, prompt, chain, env = process.env) {
  const mode = writeMutexMode(env);
  if (mode === 'off') return;
  if (typeof prompt === 'string' && prompt.includes('只读')) return; // 任务书声明只读=读型派发
  const name = resolveExpertName(ti, chain);
  if (!name) return; // 专家名不可得：宁漏勿错（fail-open）
  const cwd = env.ZCODE_PROJECT_DIR || process.cwd();
  const tasks = readSoleBoardTasks(cwd);
  if (!tasks) return; // 板缺失/非唯一/损坏：fail-open
  const owners = [];
  for (const t of Object.values(tasks)) {
    if (!t || typeof t !== 'object' || t.status !== 'running') continue;
    const owner = typeof t.owner === 'string' ? t.owner : '';
    if (!owner || owner === name || owners.includes(owner)) continue;
    owners.push(owner);
  }
  if (!owners.length) return;
  console.error(`[zcode-expert-orchestrator] 【编排提示】写互斥：板上已有 running 任务 owner=${owners.join('、')}，本派发为写型未声明只读`);
  if (mode === 'deny') process.exit(2);
}

// —— 派发通道提示（导出供自测）——

/** 内置 11 位专家 slug 集合（bundled-core，宿名以 experts/ frontmatter name 为准）。 */
export const BUNDLED_EXPERT_SLUGS = Object.freeze([
  'backend-engineer', 'code-reviewer', 'data-analyst', 'devops-engineer', 'frontend-engineer',
  'generalist', 'product-designer', 'project-manager', 'qa-test-engineer', 'security-auditor', 'tech-writer',
]);

/** 开关：ZCODE_EXPERT_DISPATCH_HINT='0'/'' 关闭；未设置/其他值开启（缺省开启）。 */
export function dispatchHintEnabled(env = process.env) {
  const flag = env.ZCODE_EXPERT_DISPATCH_HINT;
  if (flag === undefined) return true;
  const s = String(flag).trim();
  return !(s === '' || s === '0');
}

/** 文件层同名覆盖文件是否在位（项目层 <cwd>/.zcode/experts/<name>.md 或全局层
 *  ~/.zcode/expert-orchestrator/experts/<name>.md）；存在即 general-purpose fallback 合法。 */
function hasFileLayerExpert(name, env = process.env) {
  const cwd = env.ZCODE_PROJECT_DIR || process.cwd();
  const home = env.HOME || homedir();
  if (existsSync(join(cwd, '.zcode', 'experts', `${name}.md`))) return true;
  if (existsSync(join(home, '.zcode', 'expert-orchestrator', 'experts', `${name}.md`))) return true;
  return false;
}

/** 派发通道提示：内置专家名 + subagent_type 缺失/不符 + 无文件层同名覆盖 → stderr 一行提示。
 *  非阻断（恒 exit 0）、fail-open（任何异常静默返回）。 */
export function checkDispatchChannel(ti, chain, env = process.env) {
  if (!dispatchHintEnabled(env)) return;
  const name = resolveExpertName(ti, chain);
  if (!name || !BUNDLED_EXPERT_SLUGS.includes(name)) return;
  const st = ti && typeof ti === 'object' && typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
  if (st === `expert-orchestrator:${name}`) return;
  if (hasFileLayerExpert(name, env)) return;
  const actual = st ? st : '缺失';
  console.error(`[zcode-expert-orchestrator] 【编排提示】派发通道：专家 ${name} 为内置专家，subagent_type 应为 expert-orchestrator:${name}（当前：${actual}）——将降级 general-purpose 裸跑；非阻断`);
}

async function main() {
  if (disabled()) process.exit(0);
  let raw = '';
  try {
    raw = readFileSync(0, 'utf-8');
  } catch {
    process.exit(0); // 无 stdin：fail-open
  }
  let input = null;
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0); // stdin 非 JSON：fail-open
  }
  // 防御性取 prompt：PreToolUse(Agent) 的任务书在 tool_input.prompt；
  // 形状不符一律 fail-open。
  const ti = input?.tool_input ?? input?.input ?? null;
  const prompt = ti && typeof ti === 'object' && typeof ti.prompt === 'string' ? ti.prompt : null;
  if (prompt == null) process.exit(0);
  const chain = parseChain(prompt); // 顶层派发无标记（chain=null）属正常形态，不提前放行——A7 检查仍适用
  const dup = chain ? findDuplicatePair(chain.pairs) : null;
  if (dup) {
    console.error(`[zcode-expert-orchestrator] origin-chain 环路拒绝派发：链上出现重复对 (n=${JSON.stringify(dup.n)}, c=${JSON.stringify(dup.c)})。完整链路：${chain.chain}`);
    process.exit(2);
  }
  // A7 写互斥检查（既有 origin-chain deny 之后；独立开关、缺省 warn、fail-open）
  try {
    checkWriteMutex(ti, prompt, chain);
  } catch { /* 提示面任何异常静默放行 */ }
  // 派发通道提示（A7 之后；非阻断、fail-open、恒 exit 0；开关 ZCODE_EXPERT_DISPATCH_HINT）
  try {
    checkDispatchChannel(ti, chain);
  } catch { /* 提示面任何异常静默放行 */ }
  process.exit(0);
}

// 自测导入时不执行 main
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) await main();
