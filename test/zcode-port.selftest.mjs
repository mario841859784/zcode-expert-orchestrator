// zcode-port.selftest.mjs — 移植结构与防护面自测（node:test，零依赖）。
// 覆盖：manifest/生成物对齐、origin-chain guard 纯函数与 CLI、遥测库开关与聚合、
// hooks.json 引用完整性、SKILL.md 缝锚点、Python 工具字节契约（上游检出在位时）。
// 本测试只读仓库文件（V7b 的遥测落盘写到 mkdtemp 临时目录），不触碰运行态数据
// （.expert-*）与 git 状态；临时目录一律经 fs.realpathSync 归一（macOS TMPDIR symlink 坑）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(__dirname, '..');
const PLUGIN = join(REPO, 'plugins', 'expert-orchestrator');
const SKILL = join(PLUGIN, 'skills', 'expert-orchestration');
const DSH_REPO = process.env.DSH_REPO ?? resolve(REPO, '..', 'dsh-expert-orchestrator');

test('V1 manifest：JSON 合法、name==目录名、版本 0.1.0、四组件声明', () => {
  const m = JSON.parse(readFileSync(join(PLUGIN, '.zcode-plugin', 'plugin.json'), 'utf8'));
  assert.equal(m.name, 'expert-orchestrator');
  assert.equal(m.version, '0.1.0');
  for (const k of ['skills', 'agents', 'commands', 'hooks']) assert.equal(typeof m[k], 'string', `${k} 应声明`);
  assert.ok(realpathSync(PLUGIN).endsWith('plugins/expert-orchestrator'));
});

test('V2/V3 三面对齐：persona ↔ agents ↔ commands 一一对应', () => {
  const personas = readdirSync(join(SKILL, 'experts')).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')).sort();
  const agents = readdirSync(join(PLUGIN, 'agents')).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')).sort();
  const commands = readdirSync(join(PLUGIN, 'commands'))
    .filter((f) => /^expert-.+\.md$/.test(f))
    .map((f) => f.replace(/^expert-/, '').replace(/\.md$/, ''))
    .sort();
  assert.equal(personas.length, 11);
  assert.deepEqual(agents, personas);
  assert.deepEqual(commands, personas);
});

test('V3b 生成物零漂移：gen --check 幂等退出 0', () => {
  execFileSync(process.execPath, [join(REPO, 'scripts', 'gen-zcode-agents.mjs'), '--check'], { cwd: REPO, stdio: 'pipe' });
});

test('V3c agents frontmatter：tools 白名单不含 Agent；只读评审类无写工具', () => {
  for (const f of readdirSync(join(PLUGIN, 'agents'))) {
    const text = readFileSync(join(PLUGIN, 'agents', f), 'utf8');
    const m = /^tools: \[(.*)\]$/m.exec(text);
    assert.ok(m, `${f} 缺 tools 行`);
    const tools = m[1].split(',').map((s) => s.trim());
    assert.ok(!tools.includes('Agent'), `${f} 白名单不得含 Agent（结构性递归防护）`);
    if (['code-reviewer.md', 'security-auditor.md', 'project-manager.md'].includes(f)) {
      assert.ok(!tools.includes('Edit') && !tools.includes('Write'), `${f} 只读评审/规划类不得含写工具`);
    } else {
      assert.ok(tools.includes('Read') && tools.includes('Bash'), `${f} 至少需要 Read+Bash（任务板/总线经 Bash）`);
    }
  }
});

test('V4 SKILL.md：ZCode 缝锚点在、宿主缝残留词禁现', () => {
  const text = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
  for (const anchor of ['ZCode 移植版', 'Agent 工具', '.zcode/experts', '~/.zcode/expert-orchestrator', 'origin-chain', 'expert-orchestrator:<slug>']) {
    assert.ok(text.includes(anchor), `缺锚点：${anchor}`);
  }
  // 2026-12-18 新增纪律锚点：写型并行例外 + 派发通道参数硬纪律 + 提示开关
  for (const anchor of ['工件集互不重叠', '写型并行例外（≤3）', '串行单代理', 'subagent_type', 'ZCODE_EXPERT_DISPATCH_HINT', 'taskboard.py own <任务id> <路径...>', '派发通道参数硬纪律', '写型条目默认串行']) {
    assert.ok(text.includes(anchor), `缺锚点：${anchor}`);
  }
  // 测试更新点（评审 A5-A8 实施轮）：roster-aliases「ZCode 解析根注记」按设计引用上游
  // 来源包绝对前缀 `~/.dsh/.agent-presets/expert-orchestrator/expert-sources/` 作增员索引
  // 回退说明——豁免该逐字引注（剥离后再查残留），其余任何 .agent-presets 出现仍判残留。
  const SANCTIONED = '~/.dsh/.agent-presets/expert-orchestrator/expert-sources/';
  const probe = text.split(SANCTIONED).join('');
  for (const banned of ['summon_expert', 'startActivation', 'expert-sources/merged/roster.json', 'dsh-agency-agents', '~/.dsh/experts', '~/.dsh/expert-profiles', '.agent-presets', '部署副本']) {
    assert.ok(!probe.includes(banned), `宿主缝残留词：${banned}`);
  }
});

test('V5 hooks.json：事件/类型/脚本引用完整', () => {
  const hj = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
  assert.ok(Array.isArray(hj.hooks.PreToolUse) && hj.hooks.PreToolUse.length);
  assert.ok(Array.isArray(hj.hooks.PostToolUse) && hj.hooks.PostToolUse.length);
  for (const ev of ['PreToolUse', 'PostToolUse']) {
    for (const entry of hj.hooks[ev]) {
      for (const h of entry.hooks) {
        assert.equal(h.type, 'process');
        const script = h.args.find((a) => a.includes('hooks/'));
        assert.ok(script.includes('${ZCODE_PLUGIN_ROOT}'), 'hook 脚本路径须用 ${ZCODE_PLUGIN_ROOT}');
        assert.ok(existsSync(join(PLUGIN, script.replace(/\$\{[^}]+\}/g, ''))), `hook 脚本在位：${script}`);
      }
    }
  }
});

test('V6a origin-chain guard：链解析与重复对判定', async () => {
  const { parseChain, findDuplicatePair } = await import(join(PLUGIN, 'hooks', 'origin-chain-guard.mjs'));
  assert.equal(parseChain('无标记任务书'), null);
  const chain = parseChain('正文 <!-- origin-chain: [{"n":"后端工程师","c":"/w"},{"n":"代码审查专家","c":"/w"}] -->');
  assert.equal(chain.pairs.length, 2);
  assert.equal(findDuplicatePair(chain.pairs), null);
  const loop = parseChain('<!-- origin-chain: [{"n":"A","c":"/w"},{"n":"B","c":"/w"},{"n":"A","c":"/w"}] -->');
  assert.equal(findDuplicatePair(loop.pairs).n, 'A');
  assert.equal(parseChain('<!-- origin-chain: not-json -->'), null);
  // 多标记取最后一个
  const multi = parseChain('<!-- origin-chain: [{"n":"A","c":"/w"}] --> 中段 <!-- origin-chain: [{"n":"B","c":"/w"}] -->');
  assert.equal(multi.pairs.length, 1);
  assert.equal(multi.pairs[0].n, 'B');
});

test('V6b origin-chain guard CLI：正常链 exit 0、环路 exit 2、开关关闭 exit 0', () => {
  const guard = join(PLUGIN, 'hooks', 'origin-chain-guard.mjs');
  const run = (stdin, env = {}) => {
    try {
      execFileSync(process.execPath, [guard], { input: stdin, env: { ...process.env, ...env }, stdio: 'pipe' });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  const okChain = JSON.stringify({ tool_input: { prompt: '正文 <!-- origin-chain: [{"n":"A","c":"/w"},{"n":"B","c":"/w"}] -->' } });
  const loopChain = JSON.stringify({ tool_input: { prompt: '正文 <!-- origin-chain: [{"n":"A","c":"/w"},{"n":"A","c":"/w"}] -->' } });
  assert.equal(run(JSON.stringify({ tool_input: { prompt: '无标记' } })), 0);
  assert.equal(run(okChain), 0);
  assert.equal(run(loopChain), 2);
  assert.equal(run(loopChain, { ZCODE_EXPERT_ORIGIN_CHAIN: '0' }), 0);
  assert.equal(run(loopChain, { ZCODE_EXPERT_ORIGIN_CHAIN: '' }), 0);
});

test('V7 遥测库：开关语义、样本形状、聚合反推比', async () => {
  const lib = await import(join(PLUGIN, 'hooks', 'route-telemetry-lib.mjs'));
  assert.equal(lib.telemetryEnabled({}), true);
  assert.equal(lib.telemetryEnabled({ ZCODE_EXPERT_ROUTE_TELEMETRY: '0' }), false);
  assert.equal(lib.telemetryEnabled({ ZCODE_EXPERT_ROUTE_TELEMETRY: '' }), false);
  assert.equal(lib.telemetryEnabled({ ZCODE_EXPERT_ROUTE_TELEMETRY: '1' }), true);
  const s = lib.buildSample({ expert: 'backend-engineer', ok: true, taskText: 'abcde', answerText: 'abcdef' });
  assert.equal(s.v, 1);
  assert.equal(s.taskChars, 5);
  assert.equal(s.answerChars, 6);
  assert.equal(s.usage, null);
  // estTokens 由调用方按启发式算（hook 内 CJK 0.75/other 0.25）；聚合 tokPerChar = est/(task+answer)
  const agg = lib.aggregate([{ ...s, estTokens: 5 }, { ...s, estTokens: 7 }]);
  assert.equal(agg.samples, 2);
  assert.equal(agg.byExpert[0].count, 2);
  // 两样本合计：estTokens=12，taskChars=10+answerChars=12=22 → tokPerChar=12/22
  assert.equal(agg.byExpert[0].tokPerChar, Math.round((12 / 22) * 1000) / 1000);
});

test('V7b 遥测 hook CLI：落盘到 ZCODE_PROJECT_DIR、开关生效', () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zcode-expert-telemetry-')));
  const hook = join(PLUGIN, 'hooks', 'route-telemetry.mjs');
  const stdin = JSON.stringify({ tool_input: { subagent_type: 'expert-orchestrator:backend-engineer', prompt: '任务' }, tool_response: '回包' });
  execFileSync(process.execPath, [hook], { input: stdin, env: { ...process.env, ZCODE_PROJECT_DIR: tmp }, stdio: 'pipe' });
  const file = join(tmp, '.expert-routing', 'samples.jsonl');
  const row = JSON.parse(readFileSync(file, 'utf8').trim());
  assert.equal(row.expert, 'backend-engineer');
  assert.equal(row.ok, true);
  execFileSync(process.execPath, [hook], {
    input: stdin,
    env: { ...process.env, ZCODE_PROJECT_DIR: tmp, ZCODE_EXPERT_ROUTE_TELEMETRY: '0' },
    stdio: 'pipe',
  });
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1, '开关关闭后不得追加');
});

test('V8 Python 工具：在位且（上游检出在位时）与上游字节一致', () => {
  for (const f of ['taskboard.py', 'bus.py', '_ed25519.py']) {
    const p = join(SKILL, 'tools', f);
    assert.ok(existsSync(p) && statSync(p).size > 0, `缺文件或空文件：tools/${f}`);
  }
  if (!existsSync(DSH_REPO)) return; // 上游不在位则跳过字节核对（异地检出）
  const dshTools = join(DSH_REPO, 'skills', 'expert-orchestration', 'tools');
  // 上游 3.0.3 retire taskboard & message bus：上游 tools/ 目录已空（无 taskboard.py 等），
  // 缺失则跳过字节核对（上游文件在位时保持严格断言）。
  if (!existsSync(join(dshTools, 'taskboard.py'))) return;
  for (const f of ['taskboard.py', 'bus.py', '_ed25519.py']) {
    const a = readFileSync(join(SKILL, 'tools', f));
    const b = readFileSync(join(dshTools, f));
    assert.ok(a.equals(b), `tools/${f} 与上游不一致（字节级契约）`);
  }
});

test('V9 市场清单：条目 name/version 与 manifest 一致', () => {
  const mp = JSON.parse(readFileSync(join(REPO, 'plugins', 'marketplace.json'), 'utf8'));
  const m = JSON.parse(readFileSync(join(PLUGIN, '.zcode-plugin', 'plugin.json'), 'utf8'));
  const entry = mp.plugins.find((p) => p.name === m.name);
  assert.ok(entry, '缺市场条目');
  assert.equal(entry.version, m.version);
  assert.equal(entry.source, './expert-orchestrator');
});

test('V10 校验器占位符规则：全树无裸词 TODO/FIXME 等', () => {
  const PLACEHOLDER = /\bTODO\b|\bFIXME\b|<your[-_ ][^>]+>|YOUR_API_KEY/u;
  const hits = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (e === 'node_modules' || e === '.git') continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(json|md|mjs|js|txt|yaml|yml)$/u.test(e) && PLACEHOLDER.test(readFileSync(p, 'utf8'))) hits.push(p);
    }
  };
  walk(PLUGIN);
  assert.deepEqual(hits, []);
});

test('V11 sync-from-dsh --check：与上游一致（上游检出在位时）', () => {
  if (!existsSync(DSH_REPO)) return;
  // 上游 3.0.3 retire taskboard & message bus：上游 tools/taskboard.py 缺失时 sync-from-dsh
  // 本身会报「上游源缺失」退出 2——此时跳过同步预检（不失败）；上游 tools 在位时保持原有严格断言。
  if (!existsSync(join(DSH_REPO, 'skills', 'expert-orchestration', 'tools', 'taskboard.py'))) return;
  // 测试更新点（评审 A5-A8 实施轮）：routing.md 已按评审 A2-A4 有意分叉（ZCode 形态
  // 注记 + MCP/NAS/Docker/信任面 3 行路由表），--check 有漂移时以 exit 1 报告（脚本
  // 末行 `if (checkOnly && changed) process.exit(1)`）——改用 spawnSync 捕获输出断言：
  // 已知分叉恰 1 项、其余 22 项仍须零漂移，任何额外漂移（计数变化）即失败，守卫面保留。
  const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'sync-from-dsh.mjs'), '--check'], { cwd: REPO, encoding: 'utf8' });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  assert.ok(out.includes('拷贝集 23 项：内容不同 1'), `同步预检有漂移：\n${out}`);
  assert.ok(out.includes('已一致 22'), `拷贝集出现预期外漂移：\n${out}`);
});

// —— 评审 2026-11-14 A5/A6/A7/A8 新增面 ——

/** 进程级运行助手：捕获 exit code/stderr/stdout（spawnSync，env 继承父进程可覆盖）。 */
const runProc = (args, { stdin = '', env = {}, cwd } = {}) => {
  const r = spawnSync(process.execPath, args, { input: stdin, env: { ...process.env, ...env }, encoding: 'utf8', cwd });
  return { code: r.status, stderr: r.stderr ?? '', stdout: r.stdout ?? '' };
};

test('V12 编排提示（A5/A8）：PostToolUse 缝提示行、解析口径与独立开关', async () => {
  const hook = join(PLUGIN, 'hooks', 'route-telemetry.mjs');
  // 纯函数面：任务 id 解析（SKILL.md §3 auto-claim 口径）
  const { parseTaskIds, hintEnabled } = await import(hook);
  assert.deepEqual(parseTaskIds('处理 T2 与 T33 及 T3'), ['T2', 'T33', 'T3']);
  assert.deepEqual(parseTaskIds('xT3 build/T3-report.md 先 claim T3 再 show T3 .T3 -T3'), []);
  assert.equal(parseTaskIds('T1 T2 T3 T4 T5 T6 T7 T8 T9').length, 8, '上限 8：超出取前 8');
  assert.deepEqual(parseTaskIds('无任务引用'), []);
  assert.equal(hintEnabled(undefined), true);
  assert.equal(hintEnabled('0'), false);
  assert.equal(hintEnabled(''), false);
  assert.equal(hintEnabled('1'), true);
  // CLI 面：提示行与开关（板/经验池夹具写入临时目录，不触碰运行态数据）
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zcode-expert-hints-')));
  mkdirSync(join(tmp, '.expert-taskboards'), { recursive: true });
  mkdirSync(join(tmp, '.expert-lessons'), { recursive: true });
  writeFileSync(join(tmp, '.expert-taskboards', 'proj.json'), JSON.stringify({
    tasks: {
      T2: { id: 'T2', title: 'a', owner: '', status: 'ready' },
      T4: { id: 'T4', title: 'c', owner: '李四', status: 'ready' },
      T3: { id: 'T3', title: 'b', owner: '张三', status: 'running' },
    },
  }));
  writeFileSync(join(tmp, '.expert-lessons', 'backend-engineer.md'), '教训');
  writeFileSync(join(tmp, '.expert-lessons', '后端工程师.md'), '教训');
  const run = (prompt, extra = {}, sub = 'expert-orchestrator:backend-engineer') =>
    runProc([hook], { stdin: JSON.stringify({ tool_input: { subagent_type: sub, prompt } }), env: { ZCODE_PROJECT_DIR: tmp, ...extra } });
  // A5：被引用任务 ready 无 owner → 一行提示；running/已有 owner 不提示
  let r = run('请处理 T2（对照 T3 的验收标准，T4 已有主）');
  assert.ok(r.stderr.includes('【编排提示】auto-claim 漏执行：T2 仍 ready 无 owner；非阻断'));
  assert.ok(!r.stderr.includes('T3 仍 ready'), 'running 条目不提示');
  assert.ok(!r.stderr.includes('T4 仍 ready'), '已有 owner 条目不提示');
  // 命令引述与路径形态不解析
  r = run('先 claim T2，见 build/T2-report.md 与 v1.T2');
  assert.ok(!r.stderr.includes('auto-claim 漏执行'));
  // A5 独立开关
  r = run('处理 T2', { ZCODE_EXPERT_AUTOCLAIM_HINT: '0' });
  assert.ok(!r.stderr.includes('auto-claim 漏执行'));
  // A8：lessons 在位 + 任务书无经验提示块 → 提示；已注入/开关关闭 → 不提示
  r = run('任务书正文');
  assert.ok(r.stderr.includes('【编排提示】经验池漏注入：backend-engineer'));
  r = run('【经验提示｜来自 backend-engineer 历次任务沉淀】x');
  assert.ok(!r.stderr.includes('经验池漏注入'));
  r = run('任务书正文', { ZCODE_EXPERT_LESSON_HINT: '0' });
  assert.ok(!r.stderr.includes('经验池漏注入'));
  // A8 fallback 通道：general-purpose → origin-chain 链名（最后一个 {"n":…}）
  r = run('任务书\n<!-- origin-chain: [{"n":"中间人","c":"/w"},{"n":"后端工程师","c":"/w"}] -->', {}, 'general-purpose');
  assert.ok(r.stderr.includes('经验池漏注入：后端工程师'));
  // 恒 exit 0（提示面绝不阻塞）
  assert.equal(run('处理 T2').code, 0);
});

test('V13 写互斥（A7）：PreToolUse 缝 warn/deny/开关，既有 origin-chain deny 不受影响', async () => {
  const guard = join(PLUGIN, 'hooks', 'origin-chain-guard.mjs');
  const { writeMutexMode } = await import(guard);
  assert.equal(writeMutexMode({}), 'warn');
  assert.equal(writeMutexMode({ ZCODE_EXPERT_WRITE_MUTEX: 'deny' }), 'deny');
  assert.equal(writeMutexMode({ ZCODE_EXPERT_WRITE_MUTEX: '0' }), 'off');
  assert.equal(writeMutexMode({ ZCODE_EXPERT_WRITE_MUTEX: '' }), 'off');
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zcode-expert-mutex-')));
  mkdirSync(join(tmp, '.expert-taskboards'), { recursive: true });
  writeFileSync(join(tmp, '.expert-taskboards', 'proj.json'), JSON.stringify({
    tasks: { T3: { id: 'T3', title: 'b', owner: '张三', status: 'running' } },
  }));
  const chain = (n) => `<!-- origin-chain: [{"n":"${n}","c":"/w"}] -->`;
  const run = (prompt, sub = 'general-purpose', extra = {}) =>
    runProc([guard], { stdin: JSON.stringify({ tool_input: { subagent_type: sub, prompt } }), env: { ZCODE_PROJECT_DIR: tmp, ...extra } });
  // 写型（无「只读」）+ 异名 running → warn 一行、exit 0
  let r = run(`写代码\n${chain('李四')}`);
  assert.equal(r.code, 0);
  assert.ok(r.stderr.includes('【编排提示】写互斥：板上已有 running 任务 owner=张三，本派发为写型未声明只读'));
  // deny 升级：exit 2（与既有 origin-chain deny 同语义），警告行不变
  r = run(`写代码\n${chain('李四')}`, 'general-purpose', { ZCODE_EXPERT_WRITE_MUTEX: 'deny' });
  assert.equal(r.code, 2);
  assert.ok(r.stderr.includes('【编排提示】写互斥'));
  // 任务书声明只读 → 放行；owner==自己 → 放行；开关 off → 放行
  assert.ok(!run(`只读评审\n${chain('李四')}`).stderr.includes('写互斥'));
  assert.ok(!run(`写代码\n${chain('张三')}`).stderr.includes('写互斥'));
  assert.ok(!run(`写代码\n${chain('李四')}`, 'general-purpose', { ZCODE_EXPERT_WRITE_MUTEX: '0' }).stderr.includes('写互斥'));
  // 既有 origin-chain deny 优先且逐字保留（环路 exit 2，不走 A7）
  r = run(`正文 <!-- origin-chain: [{"n":"A","c":"/w"},{"n":"A","c":"/w"}] -->`);
  assert.equal(r.code, 2);
  assert.ok(r.stderr.includes('origin-chain 环路拒绝派发'));
  // 板缺失/非唯一 → fail-open 静默放行；板恢复唯一后警告复现（双向验证）
  writeFileSync(join(tmp, '.expert-taskboards', 'second.json'), '{}');
  assert.ok(!run(`写代码\n${chain('李四')}`).stderr.includes('写互斥'), '非唯一板 fail-open');
  rmSync(join(tmp, '.expert-taskboards', 'second.json'));
  assert.ok(run(`写代码\n${chain('李四')}`).stderr.includes('写互斥'), '恢复唯一板后警告复现');
});


test('V14 路由遥测 --since（A6）：时间窗过滤与会话累计汇总行，未传时行为不变', () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zcode-expert-since-')));
  mkdirSync(join(tmp, '.expert-routing'), { recursive: true });
  const now = Date.now();
  const row = (ts, expert, est) => JSON.stringify({ v: 1, ts, expert, model: '', pref: '', ok: true, stopReason: null, taskChars: 0, answerChars: 0, estTokens: est, durationMs: null, usage: null });
  writeFileSync(join(tmp, '.expert-routing', 'samples.jsonl'), [
    row(now, 'backend-engineer', 300000),
    row(now, 'code-reviewer', 300000),
    row(now - 48 * 3.6e6, 'old-expert', 999999), // 窗口外（48h 前）
  ].join('\n') + '\n');
  const script = join(REPO, 'scripts', 'routing-metrics.mjs');
  const run = (args, env = {}) => runProc([script, '--dir', tmp, ...args], { env });
  // 未传 --since：旧行为逐字节不变（无汇总行、全量 3 条）
  let r = run([]);
  assert.ok(!r.stdout.includes('会话累计汇总'));
  assert.ok(r.stdout.includes('样本 3 条'));
  // --since 24h：窗口 2 条、汇总行（超阈 + 数值，预算=千 token 单位）
  r = run(['--since', '24h'], { ZCODE_EXPERT_TOKEN_BUDGET: '500' });
  assert.ok(r.stdout.includes('样本 2 条'), '窗口外样本被过滤');
  assert.ok(r.stdout.includes('会话累计汇总：窗口内累计 estTokens=600000'));
  assert.ok(r.stdout.includes('vs ZCODE_EXPERT_TOKEN_BUDGET=500 千 token（=500000）——超阈'));
  // 未超阈 / 无预算 env（仅展示累计）
  r = run(['--since', '24h'], { ZCODE_EXPERT_TOKEN_BUDGET: '1000' });
  assert.ok(r.stdout.includes('——未超'));
  r = run(['--since', '24h']);
  assert.ok(r.stdout.includes('ZCODE_EXPERT_TOKEN_BUDGET 未设置或非法，仅展示累计不判超阈'));
  // ISO 日期形态
  assert.ok(run(['--since', new Date(now - 3.6e6).toISOString()], { ZCODE_EXPERT_TOKEN_BUDGET: '500' }).stdout.includes('超阈'));
  // 非法 --since：报错 exit 1（不静默吞参数）
  assert.equal(run(['--since', 'nonsense']).code, 1);
  // --json：since 载荷（窗口累计与超阈判定机器可读）
  r = run(['--since', '24h', '--json'], { ZCODE_EXPERT_TOKEN_BUDGET: '500' });
  const payload = JSON.parse(r.stdout);
  assert.equal(payload.samples, 2);
  assert.equal(payload.since.windowEstTokens, 600000);
  assert.equal(payload.since.budgetKTok, 500);
  assert.equal(payload.since.overBudget, true);
});

// —— 2026-12-18 派发通道提示（V15）——

test('V15 派发通道提示：内置专家 subagent_type 缺失/不符提示、文件层覆盖合法、开关与 exit 0', async () => {
  const guard = join(PLUGIN, 'hooks', 'origin-chain-guard.mjs');
  const { BUNDLED_EXPERT_SLUGS, dispatchHintEnabled, checkDispatchChannel } = await import(guard);
  assert.equal(BUNDLED_EXPERT_SLUGS.length, 11);
  for (const s of ['backend-engineer', 'code-reviewer', 'data-analyst', 'devops-engineer', 'frontend-engineer', 'generalist', 'product-designer', 'project-manager', 'qa-test-engineer', 'security-auditor', 'tech-writer']) {
    assert.ok(BUNDLED_EXPERT_SLUGS.includes(s), `缺内置 slug：${s}`);
  }
  assert.equal(dispatchHintEnabled({}), true);
  assert.equal(dispatchHintEnabled({ ZCODE_EXPERT_DISPATCH_HINT: '0' }), false);
  assert.equal(dispatchHintEnabled({ ZCODE_EXPERT_DISPATCH_HINT: '' }), false);
  assert.equal(dispatchHintEnabled({ ZCODE_EXPERT_DISPATCH_HINT: '1' }), true);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zcode-expert-dispatch-')));
  const chainSub = (n) => `<!-- origin-chain: [{"n":"${n}","c":"/w"}] -->`;
  const run = (ti, extra = {}) =>
    runProc([guard], { stdin: JSON.stringify({ tool_input: ti }), env: { ZCODE_PROJECT_DIR: tmp, HOME: join(tmp, 'nohome'), ...extra } });
  // 1) 内置名 + 漏传 subagent_type（走 origin-chain 链名）→ 提示行且 exit 0
  let r = run({ prompt: `任务\n${chainSub('backend-engineer')}` });
  assert.equal(r.code, 0);
  assert.ok(r.stderr.includes('【编排提示】派发通道：专家 backend-engineer 为内置专家，subagent_type 应为 expert-orchestrator:backend-engineer（当前：缺失）'), `实际 stderr：${r.stderr}`);
  // 2) 内置名 + 正确 expert-orchestrator:<slug> → 不提示
  r = run({ subagent_type: 'expert-orchestrator:backend-engineer', prompt: `任务\n${chainSub('backend-engineer')}` });
  assert.equal(r.code, 0);
  assert.ok(!r.stderr.includes('派发通道'), `不应提示：${r.stderr}`);
  // 3) 内置名 + general-purpose 但无文件层覆盖 → 提示（当前：general-purpose）
  r = run({ subagent_type: 'general-purpose', prompt: `任务\n${chainSub('code-reviewer')}` });
  assert.equal(r.code, 0);
  assert.ok(r.stderr.includes('专家 code-reviewer 为内置专家，subagent_type 应为 expert-orchestrator:code-reviewer（当前：general-purpose）'), `实际 stderr：${r.stderr}`);
  // 4) 内置名 + general-purpose 且项目层文件覆盖存在 → 不提示（合法 general-purpose fallback）
  mkdirSync(join(tmp, '.zcode', 'experts'), { recursive: true });
  writeFileSync(join(tmp, '.zcode', 'experts', 'backend-engineer.md'), '自定义覆盖 persona');
  r = run({ subagent_type: 'general-purpose', prompt: `任务\n${chainSub('backend-engineer')}` });
  assert.equal(r.code, 0);
  assert.ok(!r.stderr.includes('派发通道'), `文件层覆盖存在不应提示：${r.stderr}`);
  rmSync(join(tmp, '.zcode', 'experts', 'backend-engineer.md'));
  // 5) 非内置名 → 不提示
  r = run({ prompt: `任务\n${chainSub('李四')}` });
  assert.equal(r.code, 0);
  assert.ok(!r.stderr.includes('派发通道'));
  r = run({ subagent_type: 'general-purpose', prompt: `任务\n${chainSub('custom-expert')}` });
  assert.equal(r.code, 0);
  assert.ok(!r.stderr.includes('派发通道'));
  // 6) 开关 ZCODE_EXPERT_DISPATCH_HINT='0' / '' → 不提示
  r = run({ prompt: `任务\n${chainSub('backend-engineer')}` }, { ZCODE_EXPERT_DISPATCH_HINT: '0' });
  assert.equal(r.code, 0);
  assert.ok(!r.stderr.includes('派发通道'));
  r = run({ prompt: `任务\n${chainSub('backend-engineer')}` }, { ZCODE_EXPERT_DISPATCH_HINT: '' });
  assert.equal(r.code, 0);
  assert.ok(!r.stderr.includes('派发通道'));
  // 纯函数面：直接调用（不触发 process.exit）
  const saved = console.error;
  let captured = '';
  console.error = (...a) => { captured += a.join(' '); };
  try { checkDispatchChannel({}, { pairs: [{ n: 'tech-writer', c: '/w' }] }, { ZCODE_PROJECT_DIR: tmp, HOME: join(tmp, 'nohome') }); } finally { console.error = saved; }
  assert.ok(captured.includes('技术文档') || captured.includes('tech-writer'), '纯函数面应输出提示');
  // 既有 A7 写互斥与 origin-chain deny 行为不变：写互斥提示仍在、回环仍 exit 2
  mkdirSync(join(tmp, '.expert-taskboards'), { recursive: true });
  writeFileSync(join(tmp, '.expert-taskboards', 'proj.json'), JSON.stringify({ tasks: { T3: { id: 'T3', owner: '张三', status: 'running' } } }));
  r = run({ subagent_type: 'general-purpose', prompt: `写代码\n${chainSub('李四')}` });
  assert.equal(r.code, 0);
  assert.ok(r.stderr.includes('【编排提示】写互斥'));
  r = run({ prompt: '正文 <!-- origin-chain: [{"n":"A","c":"/w"},{"n":"A","c":"/w"}] -->' });
  assert.equal(r.code, 2);
  assert.ok(r.stderr.includes('origin-chain 环路拒绝派发'));
});
