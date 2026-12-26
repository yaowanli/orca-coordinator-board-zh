// The coordinator-board command an agent runs: reads its input from flags, files and stdin, sends one
// request to the board's worker, and prints the reply. Exit codes: 0 done, 1 the command failed,
// 2 the board is not running, 3 the connection broke after sending (it may have been done), 4 refused.
import { connect } from 'node:net'
import { COMMANDS, EXIT, MAX_LINE, type Command, type ExecFrame, type ExecResult } from '../channel/names'
import type { CallerClaim } from '../channel/protocol'

export const USAGE = [
  '用法：coordinator-board <命令> [选项]',
  '',
  '命令（对应 Paseo 协调者的各个工具）：',
  '  read [--session <id>]                     列出受管会话（你自己的行带 "self": true），或读取某个会话的最近回合与 evidenceId',
  '  classify --session <id> --evidence <id> --kind question|review|idle --text-file <path|->',
  '                                            在会话卡片上记录判断（content 通过 --input-file 传入）',
  '  report --kind question|review|done --text-file <path|->',
  '                                            在你自己的卡片上发布问题或结果',
  '  fact --cycle <cycleId> --session <id> --evidence <id>',
  '                                            在指定 cycle 的摘要期间，为该会话回答看板事实',
  '  review [--input-file <path|->]            不带输入时，关闭仅合并记录并列出待审查检查；',
  '                                            带 {"review":{key,fingerprint,evidenceId,quote}} 时，关闭一条已完成的检查',
  '  plan [--input-file <path|->]               列出受管项目、工作区、会话及各等级的分配路由',
  '                                            （工作需要 Claude Code 或 Codex hooks 时传 {"needsHooks":true}）',
  '  assign --input-file <path|->              为任务启动一个 Worker：{"job":{projectId,workspaceId,grade,title,prompt,',
  '                                            requestKey,expectedRoute,expectedModeId?,doneMeans}}；相同 requestKey 不会启动两次',
  '  verify --item <itemId> --result pass|fail --text-file <path|->',
  '                                            确认已报告的工作项（通过），或附上原因退回',
  '',
  '选项：',
  '  --input-file <path|->   以 JSON 对象提供完整输入；命令行参数会覆盖其中字段',
  '  --text-file <path|->    自由文本（“-” 表示从标准输入读取）；不要把自由文本直接作为参数传入',
  '  --as <sessionId>        聊天会话在自己的卡片上报告（仅 report 可用）',
  '',
  '退出码：0 完成，1 命令错误，2 看板未运行，3 发送后连接断开，4 不允许。'
].join('\n')

const FLAGS: Readonly<Record<string, string>> = { '--session': 'sessionId', '--evidence': 'evidenceId', '--kind': 'kind', '--cycle': 'cycleId', '--item': 'itemId', '--result': 'result' }

export type CliIo = {
  env: Readonly<Record<string, string | undefined>>
  /** A path, or '-' for stdin. */
  readText(path: string): Promise<string>
  stdout(text: string): void
  stderr(text: string): void
  /** Where the worker listens when CB_PIPE is not set. */
  defaultPipe: string
  timeoutMs?: number
  /** Runs orca with these arguments in this shell, for the board (protocol 2). */
  runOrca?(args: readonly string[], timeoutMs: number): Promise<Pick<ExecResult, 'stdout' | 'error'>>
}

type Parsed = { command: Command; input: Record<string, unknown>; as: string | null } | { help: true } | { error: string }

export async function parseArgs(argv: readonly string[], io: Pick<CliIo, 'readText'>): Promise<Parsed> {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === 'help') return { help: true }
  if (!(COMMANDS as readonly string[]).includes(command)) return { error: '未知命令：' + command }
  let input: Record<string, unknown> = {}
  const set: Record<string, unknown> = {}
  let as: string | null = null
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]
    const value = rest[i + 1]
    if (name === '--help') return { help: true }
    if (value === undefined) return { error: '缺少参数值：' + name }
    if (name === '--input-file') {
      const parsed: unknown = JSON.parse(await io.readText(value))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '--input-file 必须是 JSON 对象' }
      input = parsed as Record<string, unknown>
    } else if (name === '--text-file') set.text = await io.readText(value)
    else if (name === '--as') as = value
    else if (FLAGS[name]) set[FLAGS[name]] = value
    else return { error: '未知选项：' + name }
  }
  return { command: command as Command, input: { ...input, ...set }, as }
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  let parsed: Parsed
  try {
    parsed = await parseArgs(argv, io)
  } catch (error) {
    io.stderr('coordinator-board: ' + (error instanceof Error ? error.message : String(error)) + '\n')
    return EXIT.error
  }
  if ('help' in parsed) {
    io.stdout(USAGE + '\n')
    return EXIT.ok
  }
  if ('error' in parsed) {
    io.stderr('coordinator-board: ' + parsed.error + '\n\n' + USAGE + '\n')
    return EXIT.error
  }
  const caller: CallerClaim = {
    terminal: io.env.CB_TERMINAL || null,
    token: io.env.CB_CALLER_TOKEN || null,
    session: parsed.as
  }
  const line = JSON.stringify({ v: 2, command: parsed.command, input: parsed.input, caller }) + '\n'
  if (line.length > MAX_LINE) {
    io.stderr('coordinator-board：输入过长\n')
    return EXIT.error
  }
  const path = io.env.CB_PIPE || io.defaultPipe
  return new Promise<number>((resolve) => {
    let sent = false
    let buffer = ''
    let settled = false
    const finish = (code: number, text: string, toErr: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (text) (toErr ? io.stderr : io.stdout)(text.endsWith('\n') ? text : text + '\n')
      resolve(code)
    }
    const socket = connect(path, () => {
      sent = true
      socket.write(line)
    })
    const timer = setTimeout(() => finish(sent ? EXIT.dropped : EXIT.absent, sent
      ? 'coordinator-board：看板未及时响应，命令可能已经执行。再次执行前请先查看看板。'
      : 'coordinator-board：协调看板插件没有响应。', true), io.timeoutMs ?? 120_000)
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf('\n'); end >= 0 && !settled; end = buffer.indexOf('\n')) {
        const text = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let message: (ExecFrame | { exit: number; text: string }) & { kind?: string }
        try {
          message = JSON.parse(text)
        } catch {
          return finish(EXIT.dropped, 'coordinator-board：看板返回了无法解析的响应，命令可能已经执行。', true)
        }
        if (message.kind === 'exec') {
          const frame = message as ExecFrame
          const run = io.runOrca ? io.runOrca(frame.args, frame.timeoutMs) : Promise.resolve({ stdout: '', error: { code: 'spawn_failed' as const, message: '此命令无法运行 orca' } })
          void run.catch((error: unknown) => ({ stdout: '', error: { code: 'exec_failed' as const, message: error instanceof Error ? error.message : String(error) } }))
            .then(({ stdout, error }) => {
              const result: ExecResult = { kind: 'exec-result', id: frame.id, stdout, error }
              if (!socket.destroyed) socket.write(JSON.stringify(result) + '\n')
            })
          continue
        }
        const reply = message as { exit: number; text: string }
        return finish(reply.exit, reply.text, reply.exit !== EXIT.ok)
      }
    })
    socket.on('error', () => finish(sent ? EXIT.dropped : EXIT.absent, sent
      ? 'coordinator-board：连接中断，命令可能已经执行。再次执行前请先查看看板。'
      : 'coordinator-board：协调看板插件未在 Orca 中运行。', true))
    socket.on('close', () => finish(sent ? EXIT.dropped : EXIT.absent, sent
      ? 'coordinator-board：看板已关闭连接，命令可能已经执行。'
      : 'coordinator-board：协调看板插件未在 Orca 中运行。', true))
  })
}
