#!/usr/bin/env node
// 路由遥测聚合报告面（只读）——vendor 自上游 dsh-expert-orchestrator scripts/routing-metrics.mjs。
//
// 随包副本（§9 消费入口 `node <技能目录>/tools/routing-metrics.mjs`）：与仓库
// scripts/routing-metrics.mjs 同步维护，仅 import 相对路径不同（技能目录内直指
// hooks/route-telemetry-lib.mjs）；改动先落仓库脚本再同步本副本。
//
// 读会话 cwd（或 --dir 指定目录）下 .expert-routing/samples.jsonl（本插件 hooks/
// route-telemetry.mjs 在 Agent 派发边界落盘的实测样本），按专家/模型聚合实测面并给出
// 估算校准的反推比（tokPerChar）。零依赖 node，纯只读：不写任何文件、不改任何状态。
//
// 用法：node <技能目录>/tools/routing-metrics.mjs [--dir <cwd>] [--json] [--expert <名>] [--model <id>] [--since <ISO 日期|时长>]
// - --json：机器面（与 aggregate() 输出一致，供后续校准脚本消费）；
// - --expert/--model：过滤单一维度；
// - --since（A6，评审 2026-11-14）：时间窗过滤（ISO 日期如 2026-11-14，或时长如 24h/30m/7d），
//   并在输出尾部追加一行会话累计汇总——窗口内累计 estTokens vs ZCODE_EXPERT_TOKEN_BUDGET
//   阈值（千 token 单位）一行：超阈/未超 + 数值（env 未设置/非法时仅展示累计不判超阈）。
//   累计按窗口全集计，不随 --expert/--model 收窄（熔断口径=会话累计）。未传 --since 时
//   行为与本脚本历史版本逐字节一致。
// 校准口径（诚实边界）：tokPerChar = estTokens/(taskChars+answerChars)，是字符启发式
// 系数（CJK 0.75/other 0.25，上游 lib/cost.js 同款）的实测反推锚点——usage 键当前恒
// null（seam 未暴露真实 token），样本行形状已预留，usage 接入后本报告同槽位换实测值。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { aggregate } from '../../../hooks/route-telemetry-lib.mjs'

const args = process.argv.slice(2)
const argOf = (flag) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined
}
const dir = argOf('--dir') ?? process.cwd()
const jsonOut = args.includes('--json')
const expertFilter = argOf('--expert')
const modelFilter = argOf('--model')
const sinceRaw = argOf('--since')

// --since 解析（A6）：时长（如 24h/30m/7d/90s）或 ISO 日期（Date.parse 可读）。不可解析=null。
function parseSince(v) {
  if (typeof v !== 'string' || !v) return null
  const m = /^(\d+)([smhd])$/i.exec(v.trim())
  if (m) return Date.now() - Number(m[1]) * { s: 1e3, m: 60e3, h: 3.6e6, d: 864e5 }[m[2].toLowerCase()]
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : null
}
let sinceMs = null
if (sinceRaw !== undefined) {
  sinceMs = parseSince(sinceRaw)
  if (sinceMs == null) {
    console.error(`无法解析 --since 值：${sinceRaw}（支持 ISO 日期如 2026-11-14，或时长如 24h/30m/7d）`)
    process.exit(1)
  }
}

const file = join(dir, '.expert-routing', 'samples.jsonl')
let rows = []
try {
  const raw = readFileSync(file, 'utf-8')
  for (const line of raw.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try { rows.push(JSON.parse(s)) } catch { /* 残行跳过（聚合面只读不修，如实计数） */ rows.bad = (rows.bad ?? 0) + 1 }
  }
} catch {
  console.error(`无样本文件：${file}（路由遥测默认开启，Agent 派发过即积累；ZCODE_EXPERT_ROUTE_TELEMETRY='0' 关闭）`)
  process.exit(0)
}
if (rows.bad) console.error(`跳过不可解析行 ${rows.bad} 条（残行如实计数，不静默）`)
// 时间窗过滤（仅 --since 时生效）：窗口行另存——会话累计汇总按窗口全集计，
// 不随 --expert/--model 收窄（熔断口径=会话累计，聚合面才吃单维度过滤）。
let windowRows = rows
if (sinceMs != null) {
  windowRows = rows.filter((r) => Number.isFinite(r?.ts) && r.ts >= sinceMs)
  rows = windowRows
}
if (expertFilter) rows = rows.filter((r) => r.expert === expertFilter)
if (modelFilter) rows = rows.filter((r) => r.model === modelFilter)

// 会话累计盘点（A6）：窗口内累计 estTokens 与 ZCODE_EXPERT_TOKEN_BUDGET（千 token 单位）。
// env 未设置/非法/非正 → budget=null（仅展示累计，不判超阈——fail-open 口径）。
function windowBudget() {
  const total = windowRows.reduce((a, r) => a + (Number.isFinite(r?.estTokens) ? r.estTokens : 0), 0)
  const rawBudget = process.env.ZCODE_EXPERT_TOKEN_BUDGET
  const n = rawBudget !== undefined && String(rawBudget).trim() !== '' ? Number(rawBudget) : NaN
  return { total, budget: Number.isFinite(n) && n > 0 ? n : null }
}

const agg = aggregate(rows)
if (jsonOut) {
  const payload = { file, filtered: Boolean(expertFilter || modelFilter), ...agg }
  if (sinceMs != null) {
    const { total, budget } = windowBudget()
    payload.since = {
      cutoff: new Date(sinceMs).toISOString(),
      windowSamples: windowRows.length,
      windowEstTokens: total,
      budgetKTok: budget,
      overBudget: budget != null ? total > Math.round(budget * 1000) : null,
    }
  }
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
  process.exit(0)
}

const fmtRow = (r) => {
  const reasons = Object.entries(r.stopReasons).map(([k, v]) => `${k}=${v}`).join('/') || '-'
  const dur = r.durationP50 != null ? `p50=${r.durationP50}ms p95=${r.durationP95}ms` : 'p50=-'
  return `${r.key}  调用=${r.count}(ok=${r.ok} fail=${r.fail} rate=${r.okRate})  estTok=${r.estTokens}  均回包=${r.avgAnswerChars}字  tok/字=${r.tokPerChar}  ${dur}  ${reasons}`
}
console.log(`路由遥测聚合：${file}`)
console.log(`样本 ${agg.samples} 条`)
const section = (title, rows2) => {
  console.log(`\n── ${title}（按调用数降序）──`)
  if (!rows2.length) console.log('（无数据）')
  for (const r of rows2) console.log(fmtRow(r))
}
section('按专家', agg.byExpert)
section('按模型', agg.byModel)
console.log('\n校准锚点：tok/字 = estTokens/(taskChars+answerChars)，估算系数（CJK 0.75 / other 0.25）的实测反推比；')
console.log('usage 接入后同槽位换真实 token（上游 lib/cost.js 头注预留的消费缝）。')
// 会话累计汇总行（A6）：输出尾部追加，仅 --since 时出现（一行：超阈/未超 + 数值）。
if (sinceMs != null) {
  const { total, budget } = windowBudget()
  if (budget != null) {
    const cap = Math.round(budget * 1000)
    console.log(`会话累计汇总：窗口内累计 estTokens=${total}（≈${(total / 1000).toFixed(1)} 千 token）vs ZCODE_EXPERT_TOKEN_BUDGET=${budget} 千 token（=${cap}）——${total > cap ? '超阈' : '未超'}`)
  } else {
    console.log(`会话累计汇总：窗口内累计 estTokens=${total}（ZCODE_EXPERT_TOKEN_BUDGET 未设置或非法，仅展示累计不判超阈）`)
  }
}
